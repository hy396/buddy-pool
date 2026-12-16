import test from 'node:test';
import assert from 'node:assert/strict';

import {
  toOpenAIRequest,
  toAnthropicMessage,
  mapUsage,
  mapFinishReason,
  estimateInputTokens,
  makeThinkingSignature,
} from '../src/translate.mjs';
import { GatewayError } from '../src/errors.mjs';

const ctx = { upstreamModel: 'cn:deepseek-v4.1-flash', stream: false, defaultEffort: 'high' };

test('toOpenAIRequest: basic system + user message', () => {
  const out = toOpenAIRequest(
    { model: 'claude-sonnet-4-5', max_tokens: 100, system: 'You are helpful.', messages: [{ role: 'user', content: 'Hello' }] },
    ctx,
  );
  assert.equal(out.model, 'cn:deepseek-v4.1-flash');
  assert.equal(out.stream, false);
  assert.equal(out.max_tokens, 100);
  assert.deepEqual(out.messages, [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'Hello' },
  ]);
  assert.equal(out.stream_options, undefined);
});

test('toOpenAIRequest: system array is kept as separate blocks; streaming adds stream_options', () => {
  const out = toOpenAIRequest(
    {
      model: 'x',
      messages: [{ role: 'user', content: 'hi' }],
      system: [
        { type: 'text', text: 'A' },
        { type: 'text', text: 'B' },
      ],
    },
    { ...ctx, stream: true },
  );
  assert.deepEqual(out.messages[0], { role: 'system', content: 'A' });
  assert.deepEqual(out.messages[1], { role: 'system', content: 'B' });
  assert.deepEqual(out.stream_options, { include_usage: true });
});

test('toOpenAIRequest: text + base64 image becomes OpenAI content parts', () => {
  const out = toOpenAIRequest(
    {
      model: 'x',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
          ],
        },
      ],
    },
    ctx,
  );
  assert.deepEqual(out.messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: 'look' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    ],
  });
});

test('toOpenAIRequest: tools + tool_choice mapping', () => {
  const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
  const out = toOpenAIRequest(
    {
      model: 'x',
      messages: [{ role: 'user', content: 'q' }],
      tools: [{ name: 'get_weather', description: 'weather', input_schema: schema }],
      tool_choice: { type: 'tool', name: 'get_weather', disable_parallel_tool_use: true },
    },
    ctx,
  );
  assert.deepEqual(out.tools[0], {
    type: 'function',
    function: { name: 'get_weather', description: 'weather', parameters: schema },
  });
  assert.deepEqual(out.tool_choice, { type: 'function', function: { name: 'get_weather' } });
  assert.equal(out.parallel_tool_calls, false);
  assert.equal(toOpenAIRequest({ model: 'x', messages: [{ role: 'user', content: 'q' }], tool_choice: { type: 'any' } }, ctx).tool_choice, 'required');
  assert.equal(toOpenAIRequest({ model: 'x', messages: [{ role: 'user', content: 'q' }], tool_choice: { type: 'none' } }, ctx).tool_choice, 'none');
});

test('toOpenAIRequest: thinking + tool_use round trip', () => {
  const out = toOpenAIRequest(
    {
      model: 'x',
      messages: [
        { role: 'user', content: 'weather?' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'need the tool', signature: 'sig' },
            { type: 'text', text: 'Checking' },
            { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Beijing' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Sunny' }] }],
        },
      ],
    },
    ctx,
  );
  assert.deepEqual(out.messages[1], {
    role: 'assistant',
    content: 'Checking',
    tool_calls: [
      { id: 'toolu_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Beijing"}' } },
    ],
    reasoning_content: 'need the tool',
  });
  assert.deepEqual(out.messages[2], { role: 'tool', tool_call_id: 'toolu_1', content: 'Sunny' });
});

test('toOpenAIRequest: thinking disabled and effort mapping', () => {
  const base = { model: 'x', messages: [{ role: 'user', content: 'q' }] };
  const disabled = toOpenAIRequest({ ...base, thinking: { type: 'disabled' } }, ctx);
  assert.deepEqual(disabled.thinking, { type: 'disabled' });
  assert.equal(disabled.reasoning_effort, undefined);

  const adaptive = toOpenAIRequest({ ...base, thinking: { type: 'adaptive' }, output_config: { effort: 'max' } }, ctx);
  assert.equal(adaptive.reasoning_effort, 'max');
  assert.deepEqual(adaptive.thinking, { type: 'enabled' });

  const budget = toOpenAIRequest({ ...base, thinking: { type: 'enabled', budget_tokens: 2048 } }, ctx);
  assert.equal(budget.reasoning_effort, 'medium');
});

test('toOpenAIRequest: stop_sequences, conversation id, validation', () => {
  const out = toOpenAIRequest(
    { model: 'x', messages: [{ role: 'user', content: 'q' }], stop_sequences: ['END'], metadata: { user_id: 'u1' } },
    ctx,
  );
  assert.deepEqual(out.stop, ['END']);
  assert.equal(out.conversation_id, 'u1');
  assert.equal(toOpenAIRequest({ model: 'x', messages: [{ role: 'user', content: 'q' }] }, { ...ctx, sessionId: 's1' }).conversation_id, 's1');
  assert.throws(() => toOpenAIRequest({ model: 'x', messages: [] }, ctx), GatewayError);
  assert.throws(() => toOpenAIRequest({ model: 'x', messages: [{ role: 'user', content: 'q' }], max_tokens: 0 }, ctx), GatewayError);
});

test('mapUsage: subtracts cache tokens from prompt_tokens', () => {
  assert.deepEqual(
    mapUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 30, prompt_cache_write_tokens: 10 }),
    { input_tokens: 60, output_tokens: 20, cache_creation_input_tokens: 10, cache_read_input_tokens: 30 },
  );
  assert.deepEqual(mapUsage(undefined), { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
});

test('toAnthropicMessage: thinking, text, usage, stop reason', () => {
  const msg = toAnthropicMessage(
    {
      id: 'abc',
      choices: [{ message: { role: 'assistant', content: 'pong', reasoning_content: 'think' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
    { requestedModel: 'claude-sonnet-4-5' },
  );
  assert.equal(msg.id, 'msg_abc');
  assert.equal(msg.type, 'message');
  assert.equal(msg.model, 'claude-sonnet-4-5');
  assert.equal(msg.stop_reason, 'end_turn');
  assert.equal(msg.content[0].type, 'thinking');
  assert.equal(msg.content[0].thinking, 'think');
  assert.equal(msg.content[0].signature, makeThinkingSignature('think'));
  assert.deepEqual(msg.content[1], { type: 'text', text: 'pong' });
  assert.deepEqual(msg.usage, { input_tokens: 12, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
});

test('toAnthropicMessage: tool calls and stop reasons', () => {
  const msg = toAnthropicMessage(
    {
      id: 't1',
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"BJ"}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: {},
    },
    { requestedModel: 'm' },
  );
  assert.equal(msg.stop_reason, 'tool_use');
  assert.deepEqual(msg.content, [{ type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'BJ' } }]);
  assert.equal(mapFinishReason('length'), 'max_tokens');
  assert.equal(mapFinishReason('content_filter'), 'refusal');
  assert.equal(mapFinishReason('stop'), 'end_turn');
  assert.equal(mapFinishReason(null, true), 'tool_use');
});

test('estimateInputTokens grows with content', () => {
  const small = estimateInputTokens({ messages: [{ role: 'user', content: 'hi' }] });
  const large = estimateInputTokens({ messages: [{ role: 'user', content: 'hi '.repeat(1000) }] });
  assert.ok(small > 0 && large > small);
});
