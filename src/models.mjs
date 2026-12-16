import { GatewayError } from './errors.mjs';

const CREATED_AT = '2026-01-01T00:00:00Z';

/**
 * Claude 别名 → WorkBuddy 模型 id 的映射注册表。
 * resolve() 的 matched 取值：alias（精确命中 models[]）、prefix（最长前缀）、
 * passthrough（cn:/global:/raw: 原样交给 WorkBuddy2API）、default（兜底）。
 */
export function createModelRegistry(config) {
  const byId = new Map(config.models.map((m) => [m.id, m]));
  const prefixes = [...config.model_prefixes].sort((a, b) => b.prefix.length - a.prefix.length);

  function resolve(requested) {
    const req = typeof requested === 'string' ? requested.trim() : '';
    if (!req) throw new GatewayError(400, 'invalid_request_error', 'model: field required');

    const alias = byId.get(req);
    if (alias) {
      return { requested: req, upstreamModel: alias.upstream_model, matched: 'alias' };
    }
    for (const p of prefixes) {
      if (req.startsWith(p.prefix)) {
        return { requested: req, upstreamModel: p.upstream_model, matched: 'prefix' };
      }
    }
    if (req.startsWith('raw:')) {
      return { requested: req.slice(4), upstreamModel: req.slice(4), matched: 'passthrough' };
    }
    if (/^(cn|global):/.test(req)) {
      return { requested: req, upstreamModel: req, matched: 'passthrough' };
    }
    return { requested: req, upstreamModel: config.default_upstream_model, matched: 'default' };
  }

  function list() {
    return config.models.map((m) => ({
      type: 'model',
      id: m.id,
      display_name: m.display_name || m.id,
      description: m.description || '',
      created_at: CREATED_AT,
    }));
  }

  function get(id) {
    const m = byId.get(id);
    if (!m) return null;
    return { type: 'model', id: m.id, display_name: m.display_name || m.id, description: m.description || '', created_at: CREATED_AT };
  }

  return { resolve, list, get };
}
