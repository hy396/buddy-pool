/**
 * CC Switch 官方 deep link 生成器（ccswitch://v1/import）。
 *
 * 只生成链接，不读写官方 CC Switch 的数据。官方 CC Switch v4.0.10+ 的深链
 * 协议会在用户确认后把供应商加入对应应用的供应商列表。
 */
export const CCSWITCH_PROVIDER_NAME = 'WorkBuddy 号池';

/** 选择项字段（与 config.json 的 ccswitch 字段、页面下拉框、接口参数一致） */
export const CCSWITCH_FIELDS = Object.freeze(['defaultModel', 'sonnet', 'opus', 'haiku', 'fable', 'codex', 'workbuddy']);

/**
 * 内置默认映射：国服 + 国际服各两个免费模型。
 *   sonnet → global:deepseek-v4.1-flash   haiku → global:hy4flash-free
 *   opus   → cn:deepseek-v4.1-flash       fable → cn:hy4flash-free
 * 用户在「导入 CC Switch」页改过之后会保存到 config.json 的 ccswitch 字段，
 * 之后以保存的为准（重启不丢）；页面上的「恢复默认映射」会清掉保存值回到这里。
 */
export const CCSWITCH_DEFAULTS = Object.freeze({
  defaultModel: 'cn:deepseek-v4.1-flash',
  sonnet: 'global:deepseek-v4.1-flash',
  opus: 'cn:deepseek-v4.1-flash',
  haiku: 'global:hy4flash-free',
  fable: 'cn:hy4flash-free',
  codex: 'cn:deepseek-v4.1-flash',
  workbuddy: 'cn:deepseek-v4.1-flash',
});

const firstString = (...values) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

/**
 * CC Switch 导入的模型映射选择。
 * 优先级：本次请求参数 overrides > config.ccswitch（已保存的选择）> 内置默认 CCSWITCH_DEFAULTS。
 */
export function defaultCcSwitchSelection(config = {}, overrides = {}) {
  const saved = config && typeof config.ccswitch === 'object' && config.ccswitch ? config.ccswitch : {};
  const pick = (field) => firstString(overrides[field], saved[field], CCSWITCH_DEFAULTS[field]);
  return {
    defaultModel: pick('defaultModel'),
    sonnet: pick('sonnet'),
    opus: pick('opus'),
    haiku: pick('haiku'),
    fable: pick('fable'),
    codex: pick('codex'),
    workbuddy: pick('workbuddy'),
  };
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
