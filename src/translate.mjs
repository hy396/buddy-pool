import crypto from 'node:crypto';
import { GatewayError } from './errors.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');

function newToolId() {
  return `toolu_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function makeThinkingSignature(thinking) {
  return 'wbsig_' + crypto.createHash('sha256').update(String(thinking)).digest('hex').slice(0, 24);
}

function imageBlockToPart(block) {
  const source = block && block.source;
  if (!isObj(source)) return null;
  if (source.type === 'base64' && typeof source.data === 'string') {
    const media = str(source.media_type) || 'image/png';
    return { type: 'image_url', image_url: { url: `data:${media};base64,${source.data}` } };
  }
  if (source.type === 'url' && typeof source.url === 'string') {
    return { type: 'image_url', image_url: { url: source.url } };
  }
  return null;
}

function documentBlockToText(block) {
  const source = block && block.source;
  const title = str(block.title);
  if (isObj(source)) {
    if (source.type === 'text' && typeof source.data === 'string') {
      return `[document${title ? `: ${title}` : ''}]\n${source.data}`;
    }
    if (source.type === 'base64' && typeof source.data === 'string') {
      const media = str(source.media_type) || 'application/octet-stream';
      if (media === 'text/plain') {
        try {
          return `[document${title ? `: ${title}` : ''}]\n${Buffer.from(source.data, 'base64').toString('utf8')}`;
        } catch {
          /* fall through to placeholder */
        }
      }
      return `[document${title ? `: ${title}` : ''} (${media}, base64 data omitted)]`;
    }
    if (source.type === 'url' && typeof source.url === 'string') {
      return `[document${title ? `: ${title}` : ''}: ${source.url}]`;
    }
  }
  if (Array.isArray(block.content)) {
    return block.content.map((b) => (b && b.type === 'text' ? str(b.text) : '')).filter(Boolean).join('\n');
  }
  if (typeof block.text === 'string') return block.text;
  return '';
}

/** Convert text-bearing Anthropic content to a plain string. */
export function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const block of content) {
    if (typeof block === 'string') {
      out.push(block);
    } else if (isObj(block)) {
      if (block.type === 'text' && typeof block.text === 'string') out.push(block.text);
      else if (block.type === 'document') out.push(documentBlockToText(block));
    }
  }
  return out.join('\n');
}

function systemToMessages(system) {
  const out = [];
  if (system == null) return out;
  if (typeof system === 'string') {
    if (system) out.push({ role: 'system', content: system });
    return out;
  }
  if (!Array.isArray(system)) {
    throw new GatewayError(400, 'invalid_request_error', 'system: must be a string or an array of text blocks');
  }
  for (const block of system) {
    if (typeof block === 'string') {
      if (block) out.push({ role: 'system', content: block });
    } else if (isObj(block) && block.type === 'text' && typeof block.text === 'string' && block.text) {
      out.push({ role: 'system', content: block.text });
    }
  }
  return out;
}

function blocksToOpenAIParts(blocks) {
  const parts = [];
  for (const block of blocks) {
    if (typeof block === 'string') {
      if (block) parts.push({ type: 'text', text: block });
      continue;
    }
    if (!isObj(block)) continue;
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text) parts.push({ type: 'text', text: block.text });
        break;
      case 'image': {
        const part = imageBlockToPart(block);
        if (part) parts.push(part);
        break;
      }
      case 'document': {
        const text = documentBlockToText(block);
        if (text) parts.push({ type: 'text', text });
        break;
      }
      case 'thinking':
      case 'redacted_thinking':
      case 'tool_use':
      case 'tool_result':
        break; // handled by the message converter
      default:
        if (typeof block.text === 'string' && block.text) parts.push({ type: 'text', text: block.text });
        break;
    }
  }
  return parts;
}

function partsToContent(parts) {
  if (!parts.length) return null;
  if (parts.every((p) => p.type === 'text')) return parts.map((p) => p.text).join('\n');
  return parts;
}

function toolResultContentToString(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const bits = [];
    for (const b of content) {
      if (typeof b === 'string') bits.push(b);
      else if (isObj(b)) {
        if (b.type === 'text' && typeof b.text === 'string') bits.push(b.text);
        else if (b.type === 'image') bits.push('[image]');
        else if (b.type === 'document') bits.push(documentBlockToText(b));
        else if (typeof b.text === 'string') bits.push(b.text);
        else bits.push(JSON.stringify(b));
      }
    }
    return bits.join('\n');
  }
  if (isObj(content)) return JSON.stringify(content);
  return String(content);
}

function convertUserMessage(m, out) {
  if (typeof m.content === 'string') {
    out.push({ role: 'user', content: m.content });
    return;
  }
  if (m.content == null) {
    out.push({ role: 'user', content: '' });
    return;
  }
  if (!Array.isArray(m.content)) {
    throw new GatewayError(400, 'invalid_request_error', 'messages: user content must be a string or an array of content blocks');
  }

  const toolResults = [];
  const rest = [];
  for (const block of m.content) {
    if (isObj(block) && block.type === 'tool_result') toolResults.push(block);
    else rest.push(block);
  }
  for (const tr of toolResults) {
    out.push({
      role: 'tool',
      tool_call_id: str(tr.tool_use_id),
      content: toolResultContentToString(tr.content),
    });
  }
  const content = partsToContent(blocksToOpenAIParts(rest));
  if (content !== null) out.push({ role: 'user', content });
  else if (!toolResults.length) out.push({ role: 'user', content: '' });
}

function convertAssistantMessage(m, out) {
  if (typeof m.content === 'string') {
    out.push({ role: 'assistant', content: m.content });
    return;
  }
  if (m.content == null) {
    out.push({ role: 'assistant', content: '' });
    return;
  }
  if (!Array.isArray(m.content)) {
    throw new GatewayError(400, 'invalid_request_error', 'messages: assistant content must be a string or an array of content blocks');
  }

  const texts = [];
  const thoughts = [];
  const toolCalls = [];
  for (const block of m.content) {
    if (!isObj(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      texts.push(block.text);
    } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
      thoughts.push(block.thinking);
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: str(block.id) || newToolId(),
        type: 'function',
        function: {
          name: str(block.name),
          arguments: JSON.stringify(block.input == null ? {} : block.input),
        },
      });
    }
  }

  const msg = { role: 'assistant' };
  if (texts.length) msg.content = texts.join('\n');
  else if (!toolCalls.length) msg.content = '';
  if (toolCalls.length) msg.tool_calls = toolCalls;
  if (thoughts.length) msg.reasoning_content = thoughts.join('\n');
  out.push(msg);
}

function convertMessage(m, out) {
  if (!isObj(m) || typeof m.role !== 'string') {
    throw new GatewayError(400, 'invalid_request_error', 'messages: each message needs a string role');
  }
  if (m.role === 'system') {
    const text = contentToText(m.content);
    if (text) out.push({ role: 'system', content: text });
    return;
  }
  if (m.role === 'assistant') return convertAssistantMessage(m, out);
  if (m.role === 'user') return convertUserMessage(m, out);
  throw new GatewayError(400, 'invalid_request_error', `messages: unknown role ${JSON.stringify(m.role)}`);
}

function toolsToOpenAI(tools) {
  if (!Array.isArray(tools)) return [];
  const out = [];
  for (const tool of tools) {
    if (!isObj(tool) || typeof tool.name !== 'string' || !tool.name) continue;
    const isServerTool = typeof tool.type === 'string' && tool.type !== 'custom' && !tool.input_schema;
    if (isServerTool) continue; // web_search / code_execution / computer_* 等，本网关不执行
    out.push({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: isObj(tool.input_schema) ? tool.input_schema : { type: 'object', properties: {} },
      },
    });
  }
  return out;
}

function toolChoiceToOpenAI(toolChoice) {
  if (toolChoice == null) return undefined;
  if (typeof toolChoice === 'string') return toolChoice;
  if (!isObj(toolChoice)) return undefined;
  switch (toolChoice.type) {
    case 'auto':
      return 'auto';
    case 'any':
      return 'required';
    case 'none':
      return 'none';
    case 'tool':
      return typeof toolChoice.name === 'string' ? { type: 'function', function: { name: toolChoice.name } } : undefined;
    default:
      return undefined;
  }
}

function normalizeEffort(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  return ['low', 'medium', 'high', 'xhigh', 'max'].includes(s) ? s : null;
}

function budgetToEffort(budget) {
  if (!Number.isFinite(budget)) return null;
  if (budget < 2048) return 'low';
  if (budget < 8192) return 'medium';
  if (budget < 24000) return 'high';
  return 'max';
}

/** Anthropic thinking / output_config.effort → OpenAI reasoning_effort (+ deepseek thinking.type). */
function applyReasoning(target, body, upstreamModel, defaultEffort) {
  const isDeepSeek = upstreamModel.toLowerCase().includes('deepseek');
  const thinking = isObj(body.thinking) ? body.thinking : null;
  const type = thinking ? str(thinking.type) : '';
  const effort = normalizeEffort(body.output_config && body.output_config.effort);

  if (type === 'disabled') {
    if (isDeepSeek) target.thinking = { type: 'disabled' };
    return;
  }

  let chosen = effort;
  if (!chosen && type === 'enabled') chosen = budgetToEffort(thinking.budget_tokens);
  if (!chosen && (type === 'enabled' || type === 'adaptive')) chosen = defaultEffort || 'high';
  if (chosen) target.reasoning_effort = chosen;
  if (isDeepSeek && (chosen || type === 'enabled' || type === 'adaptive')) target.thinking = { type: 'enabled' };
}

export function toOpenAIRequest(body, ctx) {
  if (!isObj(body)) throw new GatewayError(400, 'invalid_request_error', 'request body must be a JSON object');
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new GatewayError(400, 'invalid_request_error', 'messages: must be a non-empty array');
  }

  const messages = [...systemToMessages(body.system)];
  for (const m of body.messages) convertMessage(m, messages);

  const out = { model: ctx.upstreamModel, messages, stream: ctx.stream === true };
  if (ctx.stream === true) out.stream_options = { include_usage: true };

  if (body.max_tokens !== undefined) {
    if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1) {
      throw new GatewayError(400, 'invalid_request_error', 'max_tokens: must be a positive integer');
    }
    out.max_tokens = body.max_tokens;
  }
  if (typeof body.temperature === 'number') out.temperature = body.temperature;
  if (typeof body.top_p === 'number') out.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) {
    out.stop = body.stop_sequences.filter((s) => typeof s === 'string');
  }

  const tools = toolsToOpenAI(body.tools);
  if (tools.length) out.tools = tools;
  const choice = toolChoiceToOpenAI(body.tool_choice);
  if (choice !== undefined) out.tool_choice = choice;
  if (isObj(body.tool_choice) && body.tool_choice.disable_parallel_tool_use === true) {
    out.parallel_tool_calls = false;
  }

  applyReasoning(out, body, ctx.upstreamModel, ctx.defaultEffort);

  // WorkBuddy2API session sticky keys: top-level conversation_id is one of its inputs.
  const sessionId = ctx.sessionId || (body.metadata && typeof body.metadata.user_id === 'string' ? body.metadata.user_id : '');
  if (sessionId) out.conversation_id = String(sessionId).slice(0, 512);

  return out;
}

export function mapUsage(usage) {
  const u = isObj(usage) ? usage : {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const prompt = n(u.prompt_tokens);
  const cacheRead = n(u.cache_read_input_tokens) || n(u.prompt_cache_hit_tokens) || n(u.cached_tokens);
  const cacheWrite = n(u.cache_creation_input_tokens) || n(u.prompt_cache_write_tokens);
  return {
    input_tokens: Math.max(0, prompt - cacheRead - cacheWrite),
    output_tokens: n(u.completion_tokens),
    cache_creation_input_tokens: cacheWrite,
    cache_read_input_tokens: cacheRead,
  };
}

export function mapFinishReason(reason, hasToolCalls) {
  switch (reason) {
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    case 'stop':
      return hasToolCalls ? 'tool_use' : 'end_turn';
    default:
      return hasToolCalls ? 'tool_use' : 'end_turn';
  }
}

function parseToolInput(args) {
  if (isObj(args)) return args;
  if (args == null) return {};
  if (typeof args !== 'string') return { value: args };
  const trimmed = args.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (isObj(parsed)) return parsed;
    return { value: parsed };
  } catch {
    return { _raw_arguments: args };
  }
}

function contentTextOf(message) {
  const c = message && message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => (isObj(p) && typeof p.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('');
  }
  return '';
}

export function toAnthropicMessage(chat, ctx) {
  if (!isObj(chat) || !Array.isArray(chat.choices) || chat.choices.length === 0) {
    throw new GatewayError(502, 'api_error', 'upstream returned no choices');
  }
  const choice = chat.choices[0] || {};
  const message = choice.message || {};
  const content = [];

  const reasoning = typeof message.reasoning_content === 'string'
    ? message.reasoning_content
    : typeof message.reasoning === 'string'
      ? message.reasoning
      : '';
  if (reasoning) {
    content.push({ type: 'thinking', thinking: reasoning, signature: makeThinkingSignature(reasoning) });
  }

  const text = contentTextOf(message);
  if (text) content.push({ type: 'text', text });

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (const tc of toolCalls) {
    const fn = isObj(tc.function) ? tc.function : {};
    content.push({
      type: 'tool_use',
      id: str(tc.id) || newToolId(),
      name: str(fn.name || tc.name),
      input: parseToolInput(fn.arguments ?? tc.arguments),
    });
  }

  return {
    id: ctx.messageId || `msg_${str(chat.id) || crypto.randomUUID().replace(/-/g, '')}`,
    type: 'message',
    role: 'assistant',
    model: ctx.requestedModel,
    content,
    stop_reason: mapFinishReason(choice.finish_reason, toolCalls.length > 0),
    stop_sequence: null,
    usage: mapUsage(chat.usage),
  };
}

function weightOfText(text) {
  let ascii = 0;
  let other = 0;
  for (const ch of String(text)) {
    if (ch.codePointAt(0) < 128) ascii += 1;
    else other += 1;
  }
  return ascii / 4 + other / 1.2;
}

/** Character-based, deliberately approximate: this is only for /context display. */
export function estimateInputTokens(body) {
  let chars = 0;
  const add = (s) => {
    if (typeof s === 'string') chars += weightOfText(s);
  };
  if (typeof body.system === 'string') add(body.system);
  else if (Array.isArray(body.system)) for (const b of body.system) add(contentToText([b]));

  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (!isObj(m)) continue;
      if (typeof m.content === 'string') add(m.content);
      else if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (!isObj(b)) continue;
          if (typeof b.text === 'string') add(b.text);
          if (b.type === 'thinking') add(b.thinking || '');
          if (b.type === 'tool_use') add(JSON.stringify(b.input || {}));
          if (b.type === 'tool_result') add(toolResultContentToString(b.content));
        }
      }
    }
  }
  if (Array.isArray(body.tools)) add(JSON.stringify(body.tools));
  const messageCount = Array.isArray(body.messages) ? body.messages.length : 0;
  // Fixed per-message framing overhead (role markers, separators, ...).
  return Math.max(1, Math.ceil(chars + messageCount * 4 + 16));
}
