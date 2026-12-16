import fs from 'node:fs';

import { CCSWITCH_FIELDS } from './ccswitch-links.mjs';

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export const DEFAULTS = Object.freeze({
  listen: '127.0.0.1:8787',
  api_key: '',
  upstream: Object.freeze({
    base_url: 'http://127.0.0.1:7863',
    api_key: '',
    timeout_ms: 600000,
  }),
  models: [],
  model_prefixes: [],
  default_upstream_model: '',
  default_effort: 'high',
  max_body_bytes: 64 * 1024 * 1024,
  log_requests: true,
  ccswitch: Object.freeze({}),
});

export class ConfigError extends Error {}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 只保留已知字段的非空字符串；未知字段与空值丢弃（空值表示回到内置默认） */
function normalizeCcSwitch(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const key of CCSWITCH_FIELDS) {
    if (typeof raw[key] === 'string' && raw[key].trim()) out[key] = raw[key].trim();
  }
  return out;
}

export function loadConfig(configPath) {
  let text;
  try {
    text = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read config ${configPath}: ${err.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`config ${configPath} is not valid JSON: ${err.message}`);
  }
  const config = normalizeConfig(raw);
  config._path = configPath;
  return config;
}

export function normalizeConfig(raw) {
  if (!isObject(raw)) throw new ConfigError('config root must be a JSON object');

  const upstream = { ...DEFAULTS.upstream, ...(isObject(raw.upstream) ? raw.upstream : {}) };
  const config = {
    listen: typeof raw.listen === 'string' ? raw.listen : DEFAULTS.listen,
    api_key: typeof raw.api_key === 'string' ? raw.api_key : '',
    upstream: {
      base_url: String(upstream.base_url || '').replace(/\/+$/, ''),
      api_key: typeof upstream.api_key === 'string' ? upstream.api_key : '',
      timeout_ms: Number(upstream.timeout_ms) > 0 ? Number(upstream.timeout_ms) : DEFAULTS.upstream.timeout_ms,
    },
    models: Array.isArray(raw.models) ? raw.models : [],
    model_prefixes: Array.isArray(raw.model_prefixes) ? raw.model_prefixes : [],
    default_upstream_model: typeof raw.default_upstream_model === 'string' ? raw.default_upstream_model : '',
    default_effort: EFFORTS.has(raw.default_effort) ? raw.default_effort : DEFAULTS.default_effort,
    max_body_bytes: Number(raw.max_body_bytes) > 0 ? Number(raw.max_body_bytes) : DEFAULTS.max_body_bytes,
    log_requests: raw.log_requests !== false,
    ccswitch: normalizeCcSwitch(raw.ccswitch),
  };

  if (!/^https?:\/\//i.test(config.upstream.base_url)) {
    throw new ConfigError('upstream.base_url must start with http:// or https://');
  }
  if (!config.models.length) {
    throw new ConfigError('models must contain at least one {id, upstream_model} entry');
  }
  const seen = new Set();
  config.models = config.models.map((m, i) => {
    if (!isObject(m) || typeof m.id !== 'string' || !m.id.trim() || typeof m.upstream_model !== 'string' || !m.upstream_model.trim()) {
      throw new ConfigError(`models[${i}] needs string fields id and upstream_model`);
    }
    if (seen.has(m.id)) throw new ConfigError(`duplicate model id: ${m.id}`);
    seen.add(m.id);
    return {
      id: m.id.trim(),
      upstream_model: m.upstream_model.trim(),
      display_name: typeof m.display_name === 'string' ? m.display_name : m.id,
      description: typeof m.description === 'string' ? m.description : '',
    };
  });
  config.model_prefixes = config.model_prefixes
    .filter((p) => isObject(p) && typeof p.prefix === 'string' && p.prefix && typeof p.upstream_model === 'string' && p.upstream_model)
    .map((p) => ({ prefix: p.prefix, upstream_model: p.upstream_model }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  if (!config.default_upstream_model) config.default_upstream_model = config.models[0].upstream_model;

  // Non-empty environment variables override the file (same spirit as WorkBuddy2API's WB2A_*).
  const env = process.env;
  if (env.WB2CLAUDE_LISTEN) config.listen = env.WB2CLAUDE_LISTEN;
  if (env.WB2CLAUDE_API_KEY) config.api_key = env.WB2CLAUDE_API_KEY;
  if (env.WB2CLAUDE_UPSTREAM_URL) config.upstream.base_url = env.WB2CLAUDE_UPSTREAM_URL.replace(/\/+$/, '');
  if (env.WB2CLAUDE_UPSTREAM_KEY) config.upstream.api_key = env.WB2CLAUDE_UPSTREAM_KEY;
  if (env.WB2CLAUDE_TIMEOUT_MS && Number(env.WB2CLAUDE_TIMEOUT_MS) > 0) config.upstream.timeout_ms = Number(env.WB2CLAUDE_TIMEOUT_MS);

  return config;
}

export function parseListen(listen) {
  const i = String(listen).lastIndexOf(':');
  if (i < 0) throw new ConfigError(`listen must be host:port, got ${JSON.stringify(listen)}`);
  let host = listen.slice(0, i);
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) host = '127.0.0.1';
  const port = Number(listen.slice(i + 1));
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError(`invalid listen port in ${JSON.stringify(listen)}`);
  return { host, port };
}
