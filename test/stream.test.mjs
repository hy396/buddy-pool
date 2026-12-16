import test from 'node:test';
import assert from 'node:assert/strict';

import { AnthropicStreamEncoder } from '../src/anthropic-stream.mjs';
import { formatSSE, readSSE } from '../src/sse.mjs';

function collect() {
  const events = [];
  const writeEvent = (event, data) => events.push({ event, data });
  return { events, writeEvent };
}

test('stream: thinking → text → message_delta → message_stop', () => {
  const { events, writeEvent } = collect();
  const enc = new AnthropicStreamEncoder(writeEvent, { model: 'claude-sonnet-4-5', messageId: 'msg_x', inputTokens: 9 });
  enc.start();
  enc.push({ choices: [{ delta: { role: 'assistant' } }] });
  enc.push({ choices: [{ delta: { reasoning_content: 'think ' } }] });
  enc.push({ choices: [{ delta: { reasoning_content: 'more' } }] });
  enc.push({ choices: [{ delta: { content: 'Hello' } }] });
  enc.push({ choices: [{ delta: { content: ' world' } }] });
  enc.push({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  enc.finish();

  assert.deepEqual(events.map((e) => e.event), [
    'message_start',
    'content_block_start',
    'content_block_delta',
    'content_block_delta',
    'content_block_delta',
    'content_block_stop',
    'content_block_start',
    'content_block_delta',
    'content_block_delta',
    'content_block_stop',
    'message_delta',
    'message_stop',
  ]);
  assert.equal(events[0].data.message.model, 'claude-sonnet-4-5');
  assert.equal(events[0].data.message.usage.input_tokens, 9);
  assert.equal(events[1].data.content_block.type, 'thinking');
  assert.equal(events[2].data.delta.thinking, 'think ');
  assert.equal(events[4].data.delta.type, 'signature_delta');
  assert.equal(events[6].data.content_block.type, 'text');
  assert.equal(events[7].data.delta.text + events[8].data.delta.text, 'Hello world');
  assert.equal(events[10].data.delta.stop_reason, 'end_turn');
  assert.equal(events[10].data.usage.output_tokens, 5);
  assert.equal(events[11].data.type, 'message_stop');
  assert.equal(enc.done, true);
});

test('stream: tool_calls become a tool_use block with input_json_delta', () => {
  const { events, writeEvent } = collect();
  const enc = new AnthropicStreamEncoder(writeEvent, { model: 'm', messageId: 'msg_t', inputTokens: 1 });
  enc.start();
  enc.push({
    choices: [
      { delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }] } },
    ],
  });
  enc.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"ci' } }] } }] });
  enc.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"BJ"}' } }] } }] });
  enc.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
  enc.finish();

  const start = events.find((e) => e.event === 'content_block_start' && e.data.content_block.type === 'tool_use');
  assert.deepEqual(start.data.content_block, { type: 'tool_use', id: 'call_1', name: 'get_weather', input: {} });
  const partial = events
    .filter((e) => e.event === 'content_block_delta' && e.data.delta.type === 'input_json_delta')
    .map((e) => e.data.delta.partial_json)
    .join('');
  assert.equal(partial, '{"city":"BJ"}');
  const delta = events.find((e) => e.event === 'message_delta');
  assert.equal(delta.data.delta.stop_reason, 'tool_use');
});

test('stream: parallel tool calls get distinct block indexes', () => {
  const { events, writeEvent } = collect();
  const enc = new AnthropicStreamEncoder(writeEvent, { model: 'm', messageId: 'msg_p', inputTokens: 1 });
  enc.start();
  enc.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'one', arguments: '{}' } }] } }] });
  enc.push({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'two', arguments: '{}' } }] } }] });
  enc.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
  enc.finish();
  const starts = events.filter((e) => e.event === 'content_block_start');
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map((e) => e.data.index), [0, 1]);
  assert.deepEqual(starts.map((e) => e.data.content_block.name), ['one', 'two']);
});

test('stream: ping and error events', () => {
  const { events, writeEvent } = collect();
  const enc = new AnthropicStreamEncoder(writeEvent, { model: 'm', messageId: 'msg_e', inputTokens: 1 });
  enc.start();
  enc.ping();
  assert.equal(events[1].event, 'ping');
  enc.error('api_error', 'boom');
  assert.deepEqual(events[2].data, { type: 'error', error: { type: 'api_error', message: 'boom' } });
  enc.finish();
  assert.equal(events.length, 3);
});

test('sse: formatSSE and readSSE parse blocks, comments, CRLF', async () => {
  assert.equal(formatSSE('ping', { type: 'ping' }), 'event: ping\ndata: {"type":"ping"}\n\n');
  const body = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      controller.enqueue(enc.encode(': heartbeat\n\nevent: message_start\r\ndata: {"a":1}\r\n\r\n'));
      controller.enqueue(enc.encode('data: {"b":\ndata: 2}\n\ndata: [DONE]\n\n'));
      controller.close();
    },
  });
  const got = [];
  for await (const rec of readSSE(body)) got.push(rec);
  assert.deepEqual(got[0], { comment: 'heartbeat' });
  assert.deepEqual(got[1], { data: '{"a":1}', event: 'message_start' });
  assert.deepEqual(got[2], { data: '{"b":\n2}' });
  assert.deepEqual(got[3], { data: '[DONE]' });
});
