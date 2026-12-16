#!/usr/bin/env node
/**
 * Live smoke test: starts wb2claude on an ephemeral port in front of the real
 * WorkBuddy2API from config.json, then exercises the Anthropic Messages API.
 *
 *   node scripts/smoke.mjs [config.json]
 *
 * Costs a few WorkBuddy credits (5 tiny chat calls). Everything else is local.
 */
import path from 'node:path';
import process from 'node:process';

import { loadConfig } from '../src/config.mjs';
import { createGatewayServer, listen } from '../src/server.mjs';

const configPath = path.resolve(process.argv[2] || process.env.WB2CLAUDE_CONFIG || 'config.json');
const config = loadConfig(configPath);
config.log_requests = false;

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ''}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`);
  }
}

function parseSSE(text) {
  const events = [];
  for (const block of text.split(/\n\n+/)) {
    if (!block.trim()) continue;
    let event = '';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    let json = null;
    try {
      json = JSON.parse(data.join('\n'));
    } catch {
      /* leave null */
    }
    events.push({ event, json });
  }
  return events;
}

function textOf(events) {
  return events
    .filter((e) => e.event === 'content_block_delta' && e.json?.delta?.type === 'text_delta')
    .map((e) => e.json.delta.text)
    .join('');
}

function toolBlocksOf(events) {
  const blocks = new Map();
  for (const e of events) {
    if (e.event === 'content_block_start' && e.json?.content_block?.type === 'tool_use') {
      blocks.set(e.json.index, { ...e.json.content_block, partial: '' });
    } else if (e.event === 'content_block_delta' && e.json?.delta?.type === 'input_json_delta') {
      const b = blocks.get(e.json.index);
      if (b) b.partial += e.json.delta.partial_json;
    }
  }
  return [...blocks.values()];
}

const server = createGatewayServer(config);
const addr = await listen(server, '127.0.0.1:0');
const base = `http://127.0.0.1:${addr.port}`;
const key = config.api_key;
const auth = key ? { 'x-api-key': key } : {};
const jh = { ...auth, 'content-type': 'application/json' };

async function post(body, extraHeaders = {}) {
  const r = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { ...jh, ...extraHeaders },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, text, contentType: r.headers.get('content-type') || '' };
}

try {
  // 1. health
  {
    const r = await fetch(`${base}/healthz`);
    const j = await r.json();
    check('healthz: gateway + WorkBuddy2API reachable', r.status === 200 && j.ok === true, `upstream=${JSON.stringify(j.upstream?.status ?? j.upstream?.error)}`);
  }

  // 2. auth
  {
    const r = await fetch(`${base}/v1/models`);
    check('auth: missing credential → 401', r.status === 401);
  }

  // 3. model discovery
  {
    const r = await fetch(`${base}/v1/models?limit=1000`, { headers: auth });
    const j = await r.json();
    const ids = (j.data || []).map((m) => m.id);
    check('models: Claude aliases served for discovery', r.status === 200 && ids.includes('claude-sonnet-4-5') && ids.includes('claude-opus-4-5') && ids.includes('claude-haiku-4-5'), ids.join(', '));
  }

  // 4. count_tokens
  {
    const r = await fetch(`${base}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: jh,
      body: JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hello world' }] }),
    });
    const j = await r.json();
    check('count_tokens: returns {input_tokens}', r.status === 200 && typeof j.input_tokens === 'number' && j.input_tokens > 0, `input_tokens=${j.input_tokens}`);
  }

  // 5. non-streaming message
  {
    const r = await post({
      model: 'claude-sonnet-4-5',
      max_tokens: 256,
      messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
    });
    let j = null;
    try {
      j = JSON.parse(r.text);
    } catch {
      /* handled by check */
    }
    const text = j?.content?.filter((b) => b.type === 'text').map((b) => b.text).join('') || '';
    check(
      'messages non-stream: Anthropic Message shape',
      r.status === 200 && j?.type === 'message' && j?.role === 'assistant' && j?.model === 'claude-sonnet-4-5' && text.toLowerCase().includes('pong') && j?.usage?.input_tokens > 0,
      `text=${JSON.stringify(text.slice(0, 60))} stop=${j?.stop_reason} usage=${JSON.stringify(j?.usage)}`,
    );
    console.log(`INFO  messages non-stream: content block types = ${(j?.content || []).map((b) => b.type).join(', ')} (reasoning is model-dependent)`);
  }

  // 5b. explicit thinking request → reasoning_effort mapping → thinking block
  {
    const r = await post({
      model: 'claude-sonnet-4-5',
      max_tokens: 512,
      stream: false,
      thinking: { type: 'enabled', budget_tokens: 4096 },
      messages: [{ role: 'user', content: 'Think briefly, then answer: what is 2+2? Reply with just the number.' }],
    });
    let j = null;
    try {
      j = JSON.parse(r.text);
    } catch {
      /* */
    }
    check(
      'messages non-stream: explicit thinking yields thinking block',
      r.status === 200 && Array.isArray(j?.content) && j.content.some((b) => b.type === 'thinking'),
      (j?.content || []).map((b) => b.type).join(', '),
    );
  }

  // 6. streaming message
  {
    const r = await post({
      model: 'claude-sonnet-4-5',
      max_tokens: 256,
      stream: true,
      messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
    });
    const events = parseSSE(r.text);
    const names = events.map((e) => e.event);
    const text = textOf(events);
    const md = events.find((e) => e.event === 'message_delta');
    check('messages stream: content-type is text/event-stream', r.contentType.includes('text/event-stream') && r.status === 200);
    check('messages stream: starts message_start and ends message_stop', names[0] === 'message_start' && names[names.length - 1] === 'message_stop', `${events.length} events`);
    check('messages stream: emits text_delta with pong', text.toLowerCase().includes('pong'), JSON.stringify(text.slice(0, 80)));
    check('messages stream: message_delta has stop_reason + usage', !!md?.json?.delta?.stop_reason && md.json.usage?.output_tokens >= 0, `stop=${md?.json?.delta?.stop_reason} usage=${JSON.stringify(md?.json?.usage)}`);
    check('messages stream: every event data.type matches event name', events.every((e) => !e.json || e.json.type === e.event));
  }

  // 7. streaming tool call
  let toolBlock = null;
  {
    const r = await post({
      model: 'claude-sonnet-4-5',
      max_tokens: 512,
      stream: true,
      messages: [{ role: 'user', content: 'What is the weather in Beijing? Use the get_weather tool.' }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get weather for a city',
          input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        },
      ],
      tool_choice: { type: 'auto' },
    });
    const events = parseSSE(r.text);
    const blocks = toolBlocksOf(events);
    const b = blocks[0];
    if (b) {
      try {
        b.input = JSON.parse(b.partial || '{}');
      } catch {
        b.input = null;
      }
      toolBlock = b;
    }
    const md = events.find((e) => e.event === 'message_delta');
    check('messages stream tool: emits tool_use block', r.status === 200 && !!b && b.name === 'get_weather', b ? `id=${b.id}` : 'no tool_use block');
    check('messages stream tool: input_json_delta assembles JSON input', !!b && b.input !== null && typeof b.input.city === 'string', JSON.stringify(b?.input));
    check('messages stream tool: stop_reason is tool_use', md?.json?.delta?.stop_reason === 'tool_use', String(md?.json?.delta?.stop_reason));
  }

  // 8. tool_result round trip (non-streaming)
  if (toolBlock) {
    const r = await post({
      model: 'claude-sonnet-4-5',
      max_tokens: 256,
      messages: [
        { role: 'user', content: 'What is the weather in Beijing? Use the get_weather tool.' },
        { role: 'assistant', content: [{ type: 'tool_use', id: toolBlock.id, name: toolBlock.name, input: toolBlock.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolBlock.id, content: 'Beijing: sunny, 25C' }] },
      ],
    });
    let j = null;
    try {
      j = JSON.parse(r.text);
    } catch {
      /* */
    }
    const text = j?.content?.filter((b) => b.type === 'text').map((b) => b.text).join('') || '';
    check('messages: tool_result round trip accepted', r.status === 200 && text.length > 0, `text=${JSON.stringify(text.slice(0, 80))}`);
  } else {
    check('messages: tool_result round trip accepted', false, 'skipped — no tool block from step 7');
  }

  // 9. Claude Code style extras: thinking adaptive, output_config.effort, context_management,
  //    metadata, anthropic-beta headers, ?beta=true.
  {
    const r = await post(
      {
        model: 'claude-sonnet-4-5',
        max_tokens: 128,
        stream: false,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'low' },
        context_management: { edits: [] },
        metadata: { user_id: JSON.stringify({ session_id: 'smoke-session' }) },
        messages: [{ role: 'user', content: 'Say OK.' }],
      },
      { 'anthropic-beta': 'interleaved-thinking-2025-05-14,context-management-2025-06-27', 'anthropic-version': '2023-06-01', 'x-claude-code-session-id': 'smoke-session' },
    );
    check('messages: Claude Code extra fields tolerated', r.status === 200, `status=${r.status}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

process.exit(failed ? 1 : 0);
