import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { normalizeConfig } from '../src/config.mjs';
import { createGatewayServer, listen } from '../src/server.mjs';

function parseEventStream(text) {
  return text
    .split(/\n\n+/)
    .filter(Boolean)
    .map((block) => {
      let event = '';
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      let data = null;
      try {
        data = JSON.parse(dataLines.join('\n'));
      } catch {
        data = dataLines.join('\n');
      }
      return { event, data };
    });
}

async function startMockUpstream() {
  const state = { lastRequest: null };
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ healthy: 1, total: 1, service: 'workbuddy2api' }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404);
      res.end();
      return;
    }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    state.lastRequest = body;
    if (JSON.stringify(body).includes('TRIGGER_ERROR')) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' });
      res.end(JSON.stringify({ error: { message: 'Too many requests', type: 'api_error', code: 'rate_limit' } }));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': heartbeat\n\n');
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'think' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'pong' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'pong', reasoning_content: 'think' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, state, url: `http://127.0.0.1:${server.address().port}` };
}

test('gateway server end-to-end over HTTP with a mock WorkBuddy upstream', async (t) => {
  const upstream = await startMockUpstream();
  const config = normalizeConfig({
    listen: '127.0.0.1:8787',
    api_key: 'test-key',
    upstream: { base_url: upstream.url, api_key: 'up-key', timeout_ms: 5000 },
    models: [
      { id: 'claude-sonnet-4-5', upstream_model: 'cn:deepseek-v4.1-flash', display_name: 'Sonnet' },
      { id: 'claude-opus-4-5', upstream_model: 'cn:deepseek-v4-pro' },
    ],
    model_prefixes: [{ prefix: 'claude', upstream_model: 'cn:deepseek-v4.1-flash' }],
    default_upstream_model: 'cn:deepseek-v4.1-flash',
    log_requests: false,
  });
  const gateway = createGatewayServer(config);
  await listen(gateway, '127.0.0.1:0');
  const base = `http://127.0.0.1:${gateway.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => upstream.server.close(resolve));
  });

  await t.test('401 without credentials, auth via x-api-key accepted', async () => {
    const noAuth = await fetch(`${base}/v1/models`);
    assert.equal(noAuth.status, 401);
    const body = await noAuth.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'authentication_error');

    const withKey = await fetch(`${base}/v1/models`, { headers: { 'x-api-key': 'test-key' } });
    assert.equal(withKey.status, 200);
    const bearer = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer test-key' } });
    assert.equal(bearer.status, 200);
  });

  await t.test('GET /v1/models lists Claude aliases for gateway model discovery', async () => {
    const r = await fetch(`${base}/v1/models?limit=1000`, { headers: { 'x-api-key': 'test-key' } });
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.deepEqual(body.data.map((m) => m.id), ['claude-sonnet-4-5', 'claude-opus-4-5']);
    assert.equal(body.data[0].type, 'model');
    assert.ok(body.data[0].display_name);
    assert.equal(body.has_more, false);
    const one = await fetch(`${base}/v1/models/claude-sonnet-4-5`, { headers: { 'x-api-key': 'test-key' } });
    assert.equal((await one.json()).id, 'claude-sonnet-4-5');
  });

  await t.test('POST /v1/messages non-streaming is translated both ways', async () => {
    const r = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'test-key', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 64,
        system: [{ type: 'text', text: 'be brief' }],
        messages: [{ role: 'user', content: 'say pong' }],
      }),
    });
    assert.equal(r.status, 200);
    const msg = await r.json();
    assert.equal(msg.type, 'message');
    assert.equal(msg.role, 'assistant');
    assert.equal(msg.model, 'claude-sonnet-4-5');
    assert.equal(msg.stop_reason, 'end_turn');
    assert.equal(msg.content.find((b) => b.type === 'text').text, 'pong');
    assert.equal(msg.content[0].type, 'thinking');
    assert.equal(msg.usage.input_tokens, 12);
    assert.equal(msg.usage.output_tokens, 3);

    assert.equal(upstream.state.lastRequest.model, 'cn:deepseek-v4.1-flash');
    assert.equal(upstream.state.lastRequest.stream, false);
    assert.deepEqual(upstream.state.lastRequest.messages[0], { role: 'system', content: 'be brief' });
    assert.deepEqual(upstream.state.lastRequest.messages[1], { role: 'user', content: 'say pong' });
  });

  await t.test('POST /v1/messages?beta=true streaming emits a complete Anthropic event sequence', async () => {
    const r = await fetch(`${base}/v1/messages?beta=true`, {
      method: 'POST',
      headers: { 'x-api-key': 'test-key', 'content-type': 'application/json', 'x-claude-code-session-id': 'sess-123' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const events = parseEventStream(await r.text());
    assert.equal(events[0].event, 'message_start');
    assert.equal(events[events.length - 1].event, 'message_stop');
    assert.ok(events.some((e) => e.event === 'content_block_delta' && e.data.delta.type === 'thinking_delta'));
    assert.ok(events.some((e) => e.event === 'content_block_delta' && e.data.delta.type === 'text_delta' && e.data.delta.text === 'pong'));
    const md = events.find((e) => e.event === 'message_delta');
    assert.equal(md.data.delta.stop_reason, 'end_turn');
    assert.equal(md.data.usage.output_tokens, 2);
    assert.equal(upstream.state.lastRequest.conversation_id, 'sess-123');
    assert.equal(upstream.state.lastRequest.stream, true);
  });

  await t.test('POST /v1/messages/count_tokens', async () => {
    const r = await fetch(`${base}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'x-api-key': 'test-key', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hello world' }] }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(typeof body.input_tokens, 'number');
    assert.ok(body.input_tokens > 0);
  });

  await t.test('upstream 429 becomes an Anthropic rate_limit_error with retry-after passthrough', async () => {
    const r = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'test-key', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', max_tokens: 16, messages: [{ role: 'user', content: 'TRIGGER_ERROR' }] }),
    });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('retry-after'), '7');
    const body = await r.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'rate_limit_error');
    assert.match(body.error.message, /Too many requests/);
  });

  await t.test('invalid JSON → 400 invalid_request_error, unknown route → 404', async () => {
    const bad = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'test-key', 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.type, 'invalid_request_error');

    const nf = await fetch(`${base}/v1/nope`, { headers: { 'x-api-key': 'test-key' } });
    assert.equal(nf.status, 404);
  });

  await t.test('GET /healthz proxies WorkBuddy2API health', async () => {
    const r = await fetch(`${base}/healthz`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'wb2claude');
    assert.equal(body.upstream.ok, true);
  });
});
