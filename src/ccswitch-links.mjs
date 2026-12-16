/**
 * CC Switch 官方 deep link 生成器（ccswitch://v1/import）。
 *
 * 只生成链接，不读写官方 CC Switch 的数据。官方 CC Switch v4.0.10+ 的深链
 * 协议会在用户确认后把供应商加入对应应用的供应商列表。
 */
export const CCSWITCH_PROVIDER_NAME = 'WorkBuddy 号池';

const firstString = (...values) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

function fromAlias(models, prefix) {
  const hit = (Array.isArray(models) ? models : []).find(
    (m) => typeof m?.id === 'string' && m.id.toLowerCase().startsWith(prefix),
  );
  return hit && typeof hit.upstream_model === 'string' ? hit.upstream_model.trim() : '';
}

/**
 * 默认 Claude Code 模型映射：优先沿用 wb2claude 旧 config 的别名映射，
 * 没填则落到 default_upstream_model / 首个模型。
 */
export function defaultCcSwitchSelection(config = {}, overrides = {}) {
  const models = Array.isArray(config.models) ? config.models : [];
  const fallback = firstString(
    overrides.defaultModel,
    config.default_upstream_model,
    fromAlias(models, 'claude-sonnet'),
    models[0]?.upstream_model,
    overrides.sonnet,
    overrides.opus,
    overrides.haiku,
  );
  const pick = (value) => firstString(value, fallback);
  const selection = {
    defaultModel: pick(overrides.defaultModel),
    sonnet: pick(overrides.sonnet || fromAlias(models, 'claude-sonnet')),
    opus: pick(overrides.opus || fromAlias(models, 'claude-opus')),
    haiku: pick(overrides.haiku || fromAlias(models, 'claude-haiku')),
    fable: pick(overrides.fable || overrides.opus || fromAlias(models, 'claude-fable') || fromAlias(models, 'claude-opus')),
    codex: pick(overrides.codex),
    workbuddy: pick(overrides.workbuddy),
  };
  return selection;
}

function importUrl(params) {
  const search = new URLSearchParams();
  search.set('resource', 'provider');
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      search.set(key, key === 'config' ? Buffer.from(String(value), 'utf8').toString('base64') : String(value));
    }
  }
  return `ccswitch://v1/import?${search.toString()}`;
}

/**
 * @param {object} args
 * @param {string} args.baseUrl WorkBuddy2API 根地址（不带 /v1）
 * @param {string} args.apiKey WorkBuddy2API api_key
 * @param {object} args.selection defaultCcSwitchSelection 的返回值
 */
export function buildCcSwitchLinks({ baseUrl, apiKey, selection }) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  const key = String(apiKey || '');
  const s = selection || {};
  const defaultModel = firstString(s.defaultModel, s.sonnet, s.codex, s.workbuddy);
  const sonnet = firstString(s.sonnet, defaultModel);
  const opus = firstString(s.opus, defaultModel);
  const haiku = firstString(s.haiku, defaultModel);
  const fable = firstString(s.fable, opus);

  const claude = importUrl({
    app: 'claude',
    name: CCSWITCH_PROVIDER_NAME,
    endpoint: base,
    apiKey: key,
    apiFormat: 'openai_chat',
    model: defaultModel,
    sonnetModel: sonnet,
    opusModel: opus,
    haikuModel: haiku,
    fableModel: fable,
  });
  // Codex: 带 model_catalog_url（同源 /v1/models），让 Codex 的 /model 菜单列出全部模型。
  const catalogUrl = `${base}/v1/models`;
  const codexConfig = [
    'model_provider = "custom"',
    `model = ${JSON.stringify(firstString(s.codex, defaultModel))}`,
    '',
    '[model_providers.custom]',
    'name = "WorkBuddy 号池"',
    `base_url = ${JSON.stringify(base)}`,
    'wire_api = "responses"',
    `model_catalog_url = ${JSON.stringify(catalogUrl)}`,
  ].join('\n');
  const codex = importUrl({
    app: 'codex',
    name: CCSWITCH_PROVIDER_NAME,
    endpoint: base,
    apiKey: key,
    apiFormat: 'openai_chat',
    model: firstString(s.codex, defaultModel),
    configFormat: 'toml',
    config: codexConfig,
  });
  return {
    providerName: CCSWITCH_PROVIDER_NAME,
    selection: {
      defaultModel,
      sonnet,
      opus,
      haiku,
      fable,
      codex: firstString(s.codex, defaultModel),
    },
    links: [
      {
        id: 'claude',
        app: 'claude',
        label: 'Claude Code',
        href: claude,
        needsRoute: true,
        model: defaultModel,
        mapping: { model: defaultModel, sonnetModel: sonnet, opusModel: opus, haikuModel: haiku, fableModel: fable },
      },
      {
        id: 'codex',
        app: 'codex',
        label: 'Codex',
        href: codex,
        needsRoute: true,
        model: firstString(s.codex, defaultModel),
      },
    ],
  };
}
