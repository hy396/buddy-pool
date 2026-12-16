import { makeThinkingSignature, mapFinishReason, mapUsage } from './translate.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * One OpenAI chat.completion.chunk stream → the Anthropic SSE event sequence.
 *
 * Event order is fixed: message_start → (content_block_start → *_delta* →
 * content_block_stop)* → message_delta → message_stop. Every content block owns
 * its own index; `writeEvent(name, data)` receives the JSON object (without the
 * `event:` line) and is responsible for putting it on the wire.
 */
export class AnthropicStreamEncoder {
  constructor(writeEvent, ctx) {
    this.writeEvent = writeEvent;
    this.ctx = ctx;
    this.started = false;
    this.done = false;
    this.nextIndex = 0;
    this.active = null; // {index, type, thinking?}
    this.toolStates = new Map(); // OpenAI tool_call index -> state
    this.toolOrder = [];
    this.usage = null;
    this.finishReason = null;
    this.sawTool = false;
  }

  start() {
    if (this.started || this.done) return;
    this.started = true;
    this.writeEvent('message_start', {
      type: 'message_start',
      message: {
        id: this.ctx.messageId,
        type: 'message',
        role: 'assistant',
        model: this.ctx.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: this.ctx.inputTokens || 0,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
  }

  _closeActive() {
    if (!this.active) return;
    const block = this.active;
    if (block.type === 'thinking') {
      this.writeEvent('content_block_delta', {
        type: 'content_block_delta',
        index: block.index,
        delta: { type: 'signature_delta', signature: makeThinkingSignature(block.thinking || '') },
      });
    }
    this.writeEvent('content_block_stop', { type: 'content_block_stop', index: block.index });
    this.active = null;
  }

  _startBlock(type, contentBlock) {
    this._closeActive();
    const index = this.nextIndex++;
    this.active = { index, type, thinking: '' };
    this.writeEvent('content_block_start', { type: 'content_block_start', index, content_block: contentBlock });
    return this.active;
  }

  _onReasoning(text) {
    if (!text) return;
    if (!this.active || this.active.type !== 'thinking') {
      this._closeToolBlocks();
      this._startBlock('thinking', { type: 'thinking', thinking: '' });
    }
    this.active.thinking += text;
    this.writeEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.active.index,
      delta: { type: 'thinking_delta', thinking: text },
    });
  }

  _onText(text) {
    if (!text) return;
    if (!this.active || this.active.type !== 'text') {
      this._closeToolBlocks();
      this._startBlock('text', { type: 'text', text: '' });
    }
    this.writeEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.active.index,
      delta: { type: 'text_delta', text },
    });
  }

  _startToolState(state) {
    this._closeActive();
    state.blockIndex = this.nextIndex++;
    state.started = true;
    this.writeEvent('content_block_start', {
      type: 'content_block_start',
      index: state.blockIndex,
      content_block: { type: 'tool_use', id: state.id, name: state.name || 'unknown_tool', input: {} },
    });
    if (state.args) {
      this.writeEvent('content_block_delta', {
        type: 'content_block_delta',
        index: state.blockIndex,
        delta: { type: 'input_json_delta', partial_json: state.args },
      });
      state.sentLen = state.args.length;
    }
  }

  _onToolCallDelta(tc) {
    if (!isObj(tc)) return;
    const key = Number.isInteger(tc.index) ? tc.index : 0;
    let state = this.toolStates.get(key);
    if (!state) {
      state = { key, blockIndex: null, id: '', name: '', args: '', sentLen: 0, started: false, closed: false };
      this.toolStates.set(key, state);
      this.toolOrder.push(state);
      this.sawTool = true;
    }
    if (state.closed) return;
    if (typeof tc.id === 'string' && tc.id) state.id = tc.id;
    if (!state.id) state.id = `toolu_${key}_${Date.now().toString(36)}`;
    const fn = isObj(tc.function) ? tc.function : {};
    if (typeof fn.name === 'string' && fn.name) {
      if (!state.name) state.name = fn.name;
      else if (!state.name.endsWith(fn.name)) state.name += fn.name;
    }
    if (typeof fn.arguments === 'string' && fn.arguments) {
      state.args += fn.arguments;
      if (state.started) {
        this.writeEvent('content_block_delta', {
          type: 'content_block_delta',
          index: state.blockIndex,
          delta: { type: 'input_json_delta', partial_json: fn.arguments },
        });
        state.sentLen = state.args.length;
      }
    }
    if (!state.started && state.name) this._startToolState(state);
  }

  _closeToolBlocks() {
    for (const state of this.toolOrder) {
      if (state.started && !state.closed) {
        this.writeEvent('content_block_stop', { type: 'content_block_stop', index: state.blockIndex });
        state.closed = true;
      }
    }
  }

  _finalizeToolStates() {
    for (const state of this.toolOrder) {
      if (!state.started) this._startToolState(state);
      if (!state.closed) {
        this.writeEvent('content_block_stop', { type: 'content_block_stop', index: state.blockIndex });
        state.closed = true;
      }
    }
  }

  push(chunk) {
    if (this.done || !isObj(chunk)) return;
    if (chunk.usage) this.usage = chunk.usage;
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    for (const choice of choices) {
      if (!isObj(choice)) continue;
      const delta = isObj(choice.delta) ? choice.delta : {};
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) this._onReasoning(reasoning);
      if (typeof delta.content === 'string' && delta.content) this._onText(delta.content);
      else if (Array.isArray(delta.content)) {
        for (const part of delta.content) {
          if (isObj(part) && part.type === 'text' && typeof part.text === 'string') this._onText(part.text);
        }
      }
      if (Array.isArray(delta.tool_calls)) for (const tc of delta.tool_calls) this._onToolCallDelta(tc);
      if (choice.finish_reason) this.finishReason = choice.finish_reason;
    }
  }

  ping() {
    if (!this.done) this.writeEvent('ping', { type: 'ping' });
  }

  finish() {
    if (this.done) return;
    this._closeActive();
    this._finalizeToolStates();
    const usage = mapUsage(this.usage);
    if (!usage.input_tokens && this.ctx.inputTokens) usage.input_tokens = this.ctx.inputTokens;
    this.writeEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: mapFinishReason(this.finishReason, this.sawTool), stop_sequence: null },
      usage,
    });
    this.writeEvent('message_stop', { type: 'message_stop' });
    this.done = true;
  }

  error(type, message) {
    if (this.done) return;
    this.writeEvent('error', { type: 'error', error: { type, message } });
    this.done = true;
  }
}
