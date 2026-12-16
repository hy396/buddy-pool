import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

import { isAuthorized } from './auth.mjs';
import { createAdminService } from './admin.mjs';
import { GatewayError, anthropicErrorBody, anthropicErrorTypeForStatus } from './errors.mjs';
import { createModelRegistry } from './models.mjs';
import { toOpenAIRequest, toAnthropicMessage, estimateInputTokens } from './translate.mjs';
import { readSSE, formatSSE } from './sse.mjs';
import { AnthropicStreamEncoder } from './anthropic-stream.mjs';
import { parseListen } from './config.mjs';

const SERVICE = 'wb2claude';
const PING_INTERVAL_MS = 15000;

function writeJson(res, status, body, headers = {}) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    ...headers,
  });
  res.end(raw);
}

function writeError(res, status, type, message) {
  writeJson(res, status, anthropicErrorBody(type, message));
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new GatewayError(413, 'request_too_large', `request body exceeds ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  let buf = Buffer.concat(chunks);
  const enc = String(req.headers['content-encoding'] || '').toLowerCase();
  try {
    if (enc === 'gzip') buf = zlib.gunzipSync(buf);
    else if (enc === 'deflate') buf = zlib.inflateSync(buf);
    else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
  } catch (err) {
    throw new GatewayError(400, 'invalid_request_error', `cannot decode request body: ${err.message}`);
  }
  return buf.toString('utf8');
}

async function readJsonBody(req, maxBytes) {
  const text = await readBody(req, maxBytes);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new GatewayError(400, 'invalid_request_error', `invalid JSON request body: ${err.message}`);
  }
}

function upstreamErrorMessage(text) {
  try {
    const obj = JSON.parse(text);
    if (obj && obj.error) {
      if (typeof obj.error === 'string') return obj.error;
      const msg = obj.error.message || obj.error.code || obj.error.type;
      if (typeof msg === 'string' && msg) return msg;
    }
    if (typeof obj?.message === 'string') return obj.message;
    if (typeof obj?.msg === 'string') return obj.msg;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 4000) || 'upstream error';
}

function logLine(config, parts) {
  if (!config.log_requests) return;
  console.log(`[${new Date().toISOString()}] ${parts}`);
}

export function createGatewayServer(config) {
  const configPath = config._path || '';
  let registry = createModelRegistry(config);
  const upstreamBase = () => config.upstream.base_url.replace(/\/+$/, '');
  const admin = createAdminService({
    config,
    configPath,
    onConfigChanged(next) {
      for (const key of Object.keys(config)) delete config[key];
      Object.assign(config, next);
      config._path = configPath;
      registry = createModelRegistry(config);
    },
  });
  let seq = 0;

  async function proxyMessages(req, res, url) {
    const started = Date.now();
    const requestId = `req_${crypto.randomUUID().replace(/-/g, '')}`;
    res.setHeader('request-id', requestId);
    res.setHeader('x-request-id', requestId);

    const body = await readJsonBody(req, config.max_body_bytes);
    const streaming = body && body.stream === true;
    const info = registry.resolve(body && body.model);
    const sessionId =
      (typeof req.headers['x-claude-code-session-id'] === 'string' ? req.headers['x-claude-code-session-id'] : '') ||
      (body.metadata && typeof body.metadata.user_id === 'string' ? body.metadata.user_id : '');
    const openaiBody = toOpenAIRequest(body, {
      upstreamModel: info.upstreamModel,
      stream: streaming,
      sessionId,
      defaultEffort: config.default_effort,
    });
    const messageId = `msg_${crypto.randomUUID().replace(/-/g, '')}`;
    const inputEstimate = estimateInputTokens(body);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('upstream timeout')), config.upstream.timeout_ms);
    let up;
    try {
      up = await fetch(`${upstreamBase()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.upstream.api_key ? { authorization: `Bearer ${config.upstream.api_key}` } : {}),
          accept: streaming ? 'text/event-stream' : 'application/json',
          'user-agent': 'wb2claude/0.1.0',
        },
        body: JSON.stringify(openaiBody),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const aborted = err && (err.name === 'AbortError' || String(err.message).includes('aborted'));
      const status = aborted ? 504 : 502;
      const message = aborted
        ? `WorkBuddy2API did not respond within ${config.upstream.timeout_ms}ms`
        : `cannot reach WorkBuddy2API at ${upstreamBase()}: ${err && err.message ? err.message : err}`;
      writeError(res, status, 'api_error', message);
      logLine(config, `${req.method} ${url.pathname} 0 ${status} model=${info.requested}->${info.upstreamModel} dur=${Date.now() - started}ms error="${message}"`);
      return;
    }

    if (!up.ok) {
      clearTimeout(timer);
      const text = await up.text().catch(() => '');
      const message = upstreamErrorMessage(text);
      const status = up.status;
      const headers = {};
      const retryAfter = up.headers.get('retry-after');
      if (retryAfter) headers['retry-after'] = retryAfter;
      headers['x-should-retry'] = status === 429 || status >= 500 ? 'true' : 'false';
      writeJson(res, status, anthropicErrorBody(anthropicErrorTypeForStatus(status), message), headers);
      logLine(config, `${req.method} ${url.pathname} 0 ${status} model=${info.requested}->${info.upstreamModel} dur=${Date.now() - started}ms upstream_error="${message.slice(0, 200).replace(/\s+/g, ' ')}"`);
      return;
    }

    if (!streaming) {
      let chat;
      try {
        chat = await up.json();
      } catch (err) {
        clearTimeout(timer);
        writeError(res, 502, 'api_error', `WorkBuddy2API returned invalid JSON: ${err.message}`);
        return;
      }
      clearTimeout(timer);
      const anthropic = toAnthropicMessage(chat, { requestedModel: info.requested, messageId });
      writeJson(res, 200, anthropic);
      logLine(config, `${req.method} ${url.pathname} 200 sync model=${info.requested}->${info.upstreamModel} in=${anthropic.usage.input_tokens} out=${anthropic.usage.output_tokens} dur=${Date.now() - started}ms`);
      return;
    }

    // ----- streaming -----
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort(new Error('client closed connection'));
    });

    const writeEvent = (event, data) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(formatSSE(event, data));
    };
    const encoder = new AnthropicStreamEncoder(writeEvent, {
      model: info.requested,
      messageId,
      inputTokens: inputEstimate,
    });
    encoder.start();
    const pingTimer = setInterval(() => encoder.ping(), PING_INTERVAL_MS);
    if (typeof pingTimer.unref === 'function') pingTimer.unref();

    let streamError = null;
    try {
      for await (const rec of readSSE(up.body, { idleTimeoutMs: config.upstream.timeout_ms })) {
        if (rec.comment) {
          encoder.ping();
          continue;
        }
        if (rec.data === '[DONE]') break;
        let chunk;
        try {
          chunk = JSON.parse(rec.data);
        } catch {
          continue; // tolerate non-JSON keepalive payloads
        }
        if (chunk && chunk.error) {
          const m = chunk.error.message || JSON.stringify(chunk.error);
          encoder.error('api_error', String(m));
          break;
        }
        encoder.push(chunk);
      }
    } catch (err) {
      streamError = err;
      if (!encoder.done) encoder.error('api_error', `upstream stream error: ${err && err.message ? err.message : err}`);
    } finally {
      clearInterval(pingTimer);
      clearTimeout(timer);
    }

    if (!encoder.done) encoder.finish();
    if (!res.writableEnded) res.end();
    logLine(
      config,
      `${req.method} ${url.pathname} 200 stream model=${info.requested}->${info.upstreamModel} in=${encoder.usage?.prompt_tokens ?? encoder.ctx.inputTokens ?? 0} out=${encoder.usage?.completion_tokens ?? 0} dur=${Date.now() - started}ms${streamError ? ` error="${streamError.message}"` : ''}`,
    );
  }

  async function handleCountTokens(req, res, url) {
    const body = await readJsonBody(req, config.max_body_bytes);
    if (!body || !Array.isArray(body.messages)) {
      throw new GatewayError(400, 'invalid_request_error', 'messages: must be a non-empty array');
    }
    const input_tokens = estimateInputTokens(body);
    writeJson(res, 200, { input_tokens });
    logLine(config, `${req.method} ${url.pathname} 200 count_tokens messages=${body.messages.length} input_tokens=${input_tokens}`);
  }

  function handleModels(req, res, url) {
    const pathname = url.pathname;
    if (pathname === '/v1/models') {
      const all = registry.list();
      const limitRaw = Number(url.searchParams.get('limit'));
      const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1000) : all.length;
      const data = all.slice(0, limit);
      writeJson(res, 200, {
        data,
        has_more: data.length < all.length,
        first_id: data.length ? data[0].id : null,
        last_id: data.length ? data[data.length - 1].id : null,
      });
      return;
    }
    const id = decodeURIComponent(pathname.slice('/v1/models/'.length));
    const model = registry.get(id);
    if (!model) throw new GatewayError(404, 'not_found_error', `model: ${id} not found`);
    writeJson(res, 200, model);
  }

  async function handleHealthz(req, res) {
    let upstream = { ok: false };
    try {
      const r = await fetch(`${upstreamBase()}/healthz`, { signal: AbortSignal.timeout(2500) });
      let body = null;
      try {
        body = await r.json();
      } catch {
        /* ignore */
      }
      upstream = { ok: r.ok, status: r.status, body };
    } catch (err) {
      upstream = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    writeJson(res, upstream.ok ? 200 : 503, { ok: upstream.ok, service: SERVICE, upstream });
  }

  async function route(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (
      pathname === '/panel' || pathname.startsWith('/panel/') ||
      pathname === '/wbpanel' || pathname.startsWith('/wbpanel/') ||
      pathname.startsWith('/wbapi/')
    ) return admin.handle(req, res, url);

    if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) return handleHealthz(req, res);
    if (pathname === '/api/hello' && (method === 'HEAD' || method === 'GET')) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end();
      return;
    }
    if (pathname === '/' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('WorkBuddy 号池控制台 — wb2claude\n\n控制台: /panel/\n\nPOST /v1/messages（旧兼容网关）\nPOST /v1/messages/count_tokens\nGET  /v1/models\nGET  /healthz\n');
      return;
    }

    const needsAuth = pathname.startsWith('/v1/');
    if (needsAuth && !isAuthorized(req, config.api_key)) {
      writeError(res, 401, 'authentication_error', 'invalid x-api-key');
      return;
    }

    if (pathname === '/v1/messages' && method === 'POST') return proxyMessages(req, res, url);
    if (pathname === '/v1/messages/count_tokens' && method === 'POST') return handleCountTokens(req, res, url);
    if (pathname === '/v1/models' && method === 'GET') return handleModels(req, res, url);
    if (pathname.startsWith('/v1/models/') && method === 'GET') return handleModels(req, res, url);

    throw new GatewayError(404, 'not_found_error', `not found: ${method} ${pathname}`);
  }

  const server = http.createServer((req, res) => {
    const thisSeq = ++seq;
    // CC Switch's embedded WebView and wb2claude's own /panel call these endpoints cross-origin.
    // Authentication is still enforced by api_key (bearer / x-api-key).
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader(
      'access-control-allow-headers',
      'content-type, x-api-key, authorization, anthropic-version, anthropic-beta',
    );
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-max-age', '600');
    Promise.resolve()
      .then(() => route(req, res))
      .catch((err) => {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        if (err instanceof GatewayError) {
          writeError(res, err.status, err.type, err.message);
        } else {
          console.error(`[wb2claude] #${thisSeq} unexpected error:`, err);
          writeError(res, 500, 'api_error', `internal error: ${err && err.message ? err.message : err}`);
        }
      });
  });

  server.on('clientError', (err, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch {
      /* ignore */
    }
  });

  server.gateway = { config, get registry() { return registry; } };
  return server;
}

export function listen(server, listenAddr) {
  const { host, port } = parseListen(listenAddr);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address());
    });
  });
}
