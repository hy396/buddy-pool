import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isAuthorized } from './auth.mjs';
import { normalizeConfig, parseListen } from './config.mjs';
import { buildCcSwitchLinks, CCSWITCH_FIELDS, defaultCcSwitchSelection } from './ccswitch-links.mjs';
import { hideClientWindow } from './window-control.mjs';

const PANEL_DIR = fileURLToPath(new URL('./panel/', import.meta.url));
const WB_PANEL_DIR = fileURLToPath(new URL('./panel/wb/', import.meta.url));

const STATIC_FILES = {
  '/panel/': ['index.html', 'text/html; charset=utf-8'],
  '/panel/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/panel/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const WB_STATIC_FILES = {
  '/wbpanel/': ['index.html', 'text/html; charset=utf-8'],
  '/wbpanel/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/wbpanel/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const ACCOUNT_ACTIONS = new Set(['checkin', 'balance', 'revive', 'disable', 'pause', 'resume', 'remove']);
const BATCH_ACTIONS = new Set(['checkin_all', 'balance_all', 'travel_all', 'activity_all', 'keepalive_all']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function json(res, status, body, headers = {}) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(raw);
}

function fail(res, status, message) {
  json(res, status, { ok: false, error: message });
}

async function readAll(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error(`request body exceeds ${limit} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req) {
  const text = await readAll(req);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON: ${err.message}`);
  }
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function publicConfig(config) {
  const copy = JSON.parse(JSON.stringify(config));
  delete copy._path;
  return copy;
}

/**
 * Management client backend.
 *
 * Serves the static /panel/ SPA and a JSON API:
 *   gateway config (read/save, hot-applied), and a whitelisted proxy to
 *   WorkBuddy2API's own /panel/api/* endpoints for account pool operations.
 */
export function createAdminService({ config, configPath, onConfigChanged }) {
  async function wbFetch(route, { method = 'GET', body, timeoutMs = 300000 } = {}) {
    const base = config.upstream.base_url.replace(/\/+$/, '');
    const headers = {};
    if (config.upstream.api_key) headers.authorization = `Bearer ${config.upstream.api_key}`;
    if (body != null) headers['content-type'] = 'application/json';
    try {
      const r = await fetch(`${base}${route}`, {
        method,
        headers,
        body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      let data = text;
      try {
        data = JSON.parse(text);
      } catch {
        /* keep text */
      }
      if (r.ok) return { ok: true, status: r.status, data };
      let message = typeof data === 'string' ? data : data && (data.error || data.message || JSON.stringify(data));
      if (typeof message !== 'string') message = JSON.stringify(message);
      return { ok: false, status: r.status, data, error: (message || `WorkBuddy2API HTTP ${r.status}`).slice(0, 1000) };
    } catch (err) {
      return { ok: false, status: 0, error: err && err.message ? err.message : String(err) };
    }
  }

  function validateModels(value) {
    if (!Array.isArray(value) || value.length === 0) throw new Error('models 至少要有一项');
    const seen = new Set();
    return value.map((m, i) => {
      if (!isObject(m)) throw new Error(`models[${i}] 必须是对象`);
      const id = typeof m.id === 'string' ? m.id.trim() : '';
      const upstream = typeof m.upstream_model === 'string' ? m.upstream_model.trim() : '';
      if (!id) throw new Error(`models[${i}].id 不能为空`);
      if (!upstream) throw new Error(`models[${i}].upstream_model 不能为空`);
      if (seen.has(id)) throw new Error(`模型别名重复: ${id}`);
      seen.add(id);
      return {
        id,
        upstream_model: upstream,
        display_name: typeof m.display_name === 'string' ? m.display_name : id,
        description: typeof m.description === 'string' ? m.description : '',
      };
    });
  }

  function validatePrefixes(value) {
    if (!Array.isArray(value)) throw new Error('model_prefixes 必须是数组');
    return value.map((p, i) => {
      if (!isObject(p) || typeof p.prefix !== 'string' || !p.prefix.trim() || typeof p.upstream_model !== 'string' || !p.upstream_model.trim()) {
        throw new Error(`model_prefixes[${i}] 需要非空 prefix 和 upstream_model`);
      }
      return { prefix: p.prefix.trim(), upstream_model: p.upstream_model.trim() };
    });
  }

  function saveGatewayConfig(patch) {
    if (!configPath) throw new Error('当前网关不是从配置文件启动的，无法保存');
    if (!isObject(patch)) throw new Error('请求体必须是 JSON 对象');
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const prevListen = config.listen;
    let listenChanged = false;

    if (patch.models !== undefined) raw.models = validateModels(patch.models);
    if (patch.model_prefixes !== undefined) raw.model_prefixes = validatePrefixes(patch.model_prefixes);
    if (patch.default_upstream_model !== undefined) {
      if (typeof patch.default_upstream_model !== 'string' || !patch.default_upstream_model.trim()) throw new Error('default_upstream_model 不能为空');
      raw.default_upstream_model = patch.default_upstream_model.trim();
    }
    if (patch.default_effort !== undefined) {
      if (!EFFORTS.has(patch.default_effort)) throw new Error('default_effort 必须是 low/medium/high/xhigh/max');
      raw.default_effort = patch.default_effort;
    }
    if (patch.api_key !== undefined) {
      if (typeof patch.api_key !== 'string') throw new Error('api_key 必须是字符串');
      raw.api_key = patch.api_key;
    }
    if (patch.upstream !== undefined) {
      if (!isObject(patch.upstream)) throw new Error('upstream 必须是对象');
      raw.upstream = isObject(raw.upstream) ? raw.upstream : {};
      if (patch.upstream.base_url !== undefined) {
        if (typeof patch.upstream.base_url !== 'string' || !/^https?:\/\//i.test(patch.upstream.base_url.trim())) {
          throw new Error('upstream.base_url 必须是 http(s) 地址');
        }
        raw.upstream.base_url = patch.upstream.base_url.trim().replace(/\/+$/, '');
      }
      if (patch.upstream.api_key !== undefined) {
        if (typeof patch.upstream.api_key !== 'string') throw new Error('upstream.api_key 必须是字符串');
        raw.upstream.api_key = patch.upstream.api_key;
      }
      if (patch.upstream.timeout_ms !== undefined) {
        const t = Number(patch.upstream.timeout_ms);
        if (!Number.isInteger(t) || t <= 0) throw new Error('upstream.timeout_ms 必须是正整数');
        raw.upstream.timeout_ms = t;
      }
    }
    if (patch.max_body_bytes !== undefined) {
      const n = Number(patch.max_body_bytes);
      if (!Number.isInteger(n) || n <= 0) throw new Error('max_body_bytes 必须是正整数');
      raw.max_body_bytes = n;
    }
    if (patch.log_requests !== undefined) {
      if (typeof patch.log_requests !== 'boolean') throw new Error('log_requests 必须是布尔值');
      raw.log_requests = patch.log_requests;
    }
    if (patch.listen !== undefined) {
      if (typeof patch.listen !== 'string') throw new Error('listen 必须是 host:port');
      parseListen(patch.listen); // validating throws ConfigError
      if (patch.listen !== prevListen) listenChanged = true;
      raw.listen = patch.listen;
    }

    const next = normalizeConfig(raw);
    next._path = configPath;
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, configPath);
    onConfigChanged(next);
    return { restart_required: listenChanged ? ['listen（重启 wb2claude 后生效）'] : [] };
  }

  function parseCcSwitchOverrides(url) {
    const overrides = {};
    for (const key of CCSWITCH_FIELDS) {
      const value = url.searchParams.get(key);
      if (value) overrides[key] = value;
    }
    return overrides;
  }

  function buildCcSwitchPayload(overrides) {
    const selection = defaultCcSwitchSelection(config, overrides || {});
    return buildCcSwitchLinks({
      baseUrl: config.upstream.base_url,
      apiKey: config.upstream.api_key,
      selection,
    });
  }

  async function ccSwitchModels() {
    try {
      const md = await wbFetch('/panel/api/models', { timeoutMs: 15000 });
      if (md.ok && Array.isArray(md.data?.models)) return md.data.models;
    } catch {
      /* model list is optional enrichment */
    }
    return [];
  }

  /**
   * 保存「导入 CC Switch」页的模型映射选择到 config.json 的 ccswitch 字段（重启不丢）。
   * 只覆盖请求里出现的字段；空字符串 = 删除该字段（回落到内置默认）；reset:true = 清空全部保存值。
   */
  function saveCcSwitchSelection(patch) {
    if (!configPath) throw new Error('当前网关不是从配置文件启动的，无法保存');
    if (!isObject(patch)) throw new Error('请求体必须是 JSON 对象');
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (patch.reset === true) {
      delete raw.ccswitch;
    } else {
      const current = isObject(raw.ccswitch) ? { ...raw.ccswitch } : {};
      for (const key of CCSWITCH_FIELDS) {
        if (!(key in patch)) continue;
        const value = patch[key];
        if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`);
        const trimmed = value.trim();
        if (trimmed.length > 200) throw new Error(`${key} 过长`);
        if (trimmed) current[key] = trimmed;
        else delete current[key];
      }
      raw.ccswitch = current;
    }
    const next = normalizeConfig(raw);
    next._path = configPath;
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, configPath);
    onConfigChanged(next);
  }

  function serveStatic(req, res, pathname) {
    if (pathname === '/panel') {
      res.writeHead(302, { location: '/panel/' });
      res.end();
      return true;
    }
    const entry = STATIC_FILES[pathname];
    if (!entry) return false;
    try {
      const data = fs.readFileSync(path.join(PANEL_DIR, entry[0]));
      res.writeHead(200, {
        'content-type': entry[1],
        'content-length': data.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy':
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors *",
      });
      res.end(data);
    } catch (err) {
      fail(res, 500, `读取客户端页面失败: ${err.message}`);
    }
    return true;
  }

  function serveWbPanel(res, pathname) {
    if (pathname === '/wbpanel') {
      res.writeHead(302, { location: '/wbpanel/' });
      res.end();
      return true;
    }
    const entry = WB_STATIC_FILES[pathname];
    if (!entry) return false;
    try {
      const data = fs.readFileSync(path.join(WB_PANEL_DIR, entry[0]));
      res.writeHead(200, {
        'content-type': entry[1],
        'content-length': data.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      res.end(data);
    } catch (err) {
      fail(res, 500, `读取原版面板镜像失败: ${err.message}`);
    }
    return true;
  }

  async function handle(req, res, url) {
    const { pathname } = url;
    const method = req.method || 'GET';

    if (serveStatic(req, res, pathname)) return;
    if (serveWbPanel(res, pathname)) return;

    if (pathname === '/panel/api/bootstrap' && method === 'GET') {
      json(res, 200, {
        ok: true,
        service: 'wb2claude',
        auth_required: Boolean(config.api_key),
        listen: config.listen,
        upstream: config.upstream.base_url,
      });
      return;
    }

    // 原版WorkBuddy2API面板的静态镜像调用 /wbapi/*，这里全量白名单代理到7863。
    if (pathname.startsWith('/wbapi/')) {
      // 这个前缀代理的是 WorkBuddy2API 自己的 /panel/api/*，镜像面板用的是它的 api_key；
      // 同时兼容本控制台的 key（本机客户端）。
      const wbKey = config.upstream.api_key;
      const hdrKey = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || '';
      if (hdrKey !== wbKey && !isAuthorized(req, config.api_key)) {
        fail(res, 401, '未授权：请输入网关 api_key（x-api-key 或 Authorization: Bearer）');
        return;
      }
      try {
        // 导入链接是我们自己的功能，上游 7863 没有这个路由。
        if (pathname === '/wbapi/ccswitch/links' && (method === 'GET' || method === 'HEAD')) {
          const built = buildCcSwitchPayload(parseCcSwitchOverrides(url));
          const models = await ccSwitchModels();
          json(res, 200, { ok: true, ...built, models });
          return;
        }
        // 保存模型映射（页面下拉框改动时调用），返回最新链接与模型目录
        if (pathname === '/wbapi/ccswitch/selection' && method === 'POST') {
          try {
            const text = await readAll(req, 1024 * 1024);
            const patch = text.trim() ? JSON.parse(text) : {};
            saveCcSwitchSelection(patch);
          } catch (err) {
            fail(res, 400, err && err.message ? err.message : String(err));
            return;
          }
          const built = buildCcSwitchPayload({});
          const models = await ccSwitchModels();
          json(res, 200, { ok: true, ...built, models });
          return;
        }
        const route = `/panel/api/${pathname.slice('/wbapi/'.length)}${url.search || ''}`;
        const options = { method, timeoutMs: 300000 };
        if (method !== 'GET' && method !== 'HEAD') options.body = await readAll(req, 16 * 1024 * 1024);
        // 原版面板期望上游的原始响应体（如 {totals,series,...}），不能套 {ok,data} 外壳。
        const result = await wbFetch(route, options);
        const status = result.ok ? 200 : (result.status || 502);
        const body = result.ok ? result.data : { error: result.error || '上游请求失败' };
        const raw = typeof body === 'string' ? body : JSON.stringify(body);
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(raw),
          'cache-control': 'no-store',
        });
        res.end(raw);
      } catch (err) {
        fail(res, 500, err && err.message ? err.message : String(err));
      }
      return;
    }

    if (!pathname.startsWith('/panel/api/')) {
      fail(res, 404, `not found: ${method} ${pathname}`);
      return;
    }

    if (!isAuthorized(req, config.api_key)) {
      fail(res, 401, '未授权：请输入网关 api_key（x-api-key 或 Authorization: Bearer）');
      return;
    }

    try {
      if (pathname === '/panel/api/gateway/config' && method === 'GET') {
        json(res, 200, { ok: true, path: configPath, config: publicConfig(config) });
        return;
      }
      if (pathname === '/panel/api/gateway/config' && method === 'POST') {
        const patch = await readJson(req);
        try {
          const result = saveGatewayConfig(patch);
          json(res, 200, { ok: true, config: publicConfig(config), ...result });
        } catch (err) {
          fail(res, 400, err.message || String(err));
        }
        return;
      }
      if (pathname === '/panel/api/pool/overview' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/overview', { timeoutMs: 15000 }));
        return;
      }
      if (pathname === '/panel/api/pool/models' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/models', { timeoutMs: 120000 }));
        return;
      }
      if (pathname === '/panel/api/pool/config' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/config', { timeoutMs: 15000 }));
        return;
      }
      if (pathname === '/panel/api/pool/config' && method === 'POST') {
        const body = await readAll(req, 2 * 1024 * 1024);
        json(res, 200, await wbFetch('/panel/api/config', { method: 'POST', body, timeoutMs: 30000 }));
        return;
      }
      if (pathname === '/panel/api/pool/logs' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/logs', { timeoutMs: 15000 }));
        return;
      }
      if (pathname === '/panel/api/pool/request_logs' && method === 'GET') {
        const query = url.search || '?limit=50';
        json(res, 200, await wbFetch(`/panel/api/request_logs${query}`, { timeoutMs: 30000 }));
        return;
      }
      if (pathname === '/panel/api/pool/usage' && method === 'GET') {
        const rawHours = url.searchParams.get('hours');
        const hours = rawHours == null ? 24 : Number(rawHours);
        if (!Number.isFinite(hours) || hours < 0 || hours > 1440) {
          fail(res, 400, 'hours 必须是 0-1440 的数字');
          return;
        }
        json(res, 200, await wbFetch(`/panel/api/usage?hours=${Math.trunc(hours)}`, { timeoutMs: 60000 }));
        return;
      }
      if (pathname === '/panel/api/pool/packages' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/packages', { timeoutMs: 300000 }));
        return;
      }
      if (pathname === '/panel/api/pool/model_probes' && method === 'GET') {
        json(res, 200, await wbFetch('/panel/api/model_probes', { timeoutMs: 30000 }));
        return;
      }
      if (pathname === '/panel/api/ccswitch/links' && method === 'GET') {
        json(res, 200, { ok: true, ...buildCcSwitchPayload(parseCcSwitchOverrides(url)) });
        return;
      }
      if (pathname === '/panel/api/ccswitch/selection' && method === 'POST') {
        try {
          const patch = await readJson(req);
          saveCcSwitchSelection(patch);
        } catch (err) {
          fail(res, 400, err && err.message ? err.message : String(err));
          return;
        }
        json(res, 200, { ok: true, ...buildCcSwitchPayload({}) });
        return;
      }
      if (pathname === '/panel/api/window/minimize' && method === 'POST') {
        const result = await hideClientWindow();
        if (!result.ok) {
          fail(res, 409, result.error || '未找到客户端窗口');
          return;
        }
        json(res, 200, { ok: true, hidden: true });
        return;
      }
      if (pathname === '/panel/api/pool/login/start' && method === 'POST') {
        const body = (await readAll(req)) || '{}';
        json(res, 200, await wbFetch('/panel/api/login/start', { method: 'POST', body, timeoutMs: 30000 }));
        return;
      }
      if (pathname === '/panel/api/pool/login/poll' && method === 'GET') {
        const state = url.searchParams.get('state') || '';
        json(res, 200, await wbFetch(`/panel/api/login/poll?state=${encodeURIComponent(state)}`, { timeoutMs: 30000 }));
        return;
      }
      const batch = pathname.match(/^\/panel\/api\/pool\/batch\/([a-z_]+)$/);
      if (batch && method === 'POST') {
        if (!BATCH_ACTIONS.has(batch[1])) return fail(res, 400, `不允许的批量操作: ${batch[1]}`);
        json(res, 200, await wbFetch(`/panel/api/${batch[1]}`, { method: 'POST', body: '{}', timeoutMs: 300000 }));
        return;
      }
      const account = pathname.match(/^\/panel\/api\/pool\/accounts\/([^/]+)\/([a-z_]+)$/);
      if (account && method === 'POST') {
        const uid = decodeURIComponent(account[1]);
        const action = account[2];
        if (!ACCOUNT_ACTIONS.has(action)) return fail(res, 400, `不允许的账号操作: ${action}`);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(uid)) return fail(res, 400, '非法 uid');
        json(res, 200, await wbFetch(`/panel/api/accounts/${encodeURIComponent(uid)}/${action}`, { method: 'POST', body: '{}', timeoutMs: 300000 }));
        return;
      }

      fail(res, 404, `not found: ${method} ${pathname}`);
    } catch (err) {
      fail(res, 500, err && err.message ? err.message : String(err));
    }
  }

  return { handle };
}
