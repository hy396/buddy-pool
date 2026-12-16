const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const LS_KEY = 'wb2claude.admin.key';

const state = {
  key: localStorage.getItem(LS_KEY) || '',
  tab: 'pool',
  gateway: null,
  overview: null,
  overviewError: '',
  poolModels: null,
  poolModelsError: '',
  modelProbes: null,
  modelProbesError: '',
  modelQuery: '',
  wbConfig: null,
  logs: null,
  requestLogs: null,
  logsError: '',
  login: null,
  usage: null,
  usageRange: 24,
  usageError: '',
  packages: null,
  packagesLoading: false,
  packagesError: '',
  wbView: 'usage',
  importLinks: null,
  importSelection: null,
  importError: '',
};

let loginTimer = null;
let toastTimer = null;

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtNum(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : '—';
}

function fmtDec(n, digits = 2) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function fmtK(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v >= 1000000) return `${(v / 1000000).toFixed(v >= 10000000 ? 0 : 1)}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}K`;
  return String(v);
}

function fmtTime(iso) {
  if (!iso || String(iso).startsWith('0001-')) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('zh-CN', { hour12: false });
}

function fmtDur(ms) {
  if (ms == null) return '—';
  const n = Number(ms);
  return n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`;
}

function toast(message, kind = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

function setConn(ok) {
  const el = $('#conn');
  el.textContent = ok ? '已连接' : '连接异常';
  el.className = `conn ${ok ? 'ok' : 'bad'}`;
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (state.key) headers['x-api-key'] = state.key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (err) {
    throw new Error(`无法连接 WorkBuddy 号池控制台: ${err.message}`);
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (res.status === 401) {
    showLogin('API Key 不正确或未填写');
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    const msg = data && data.error ? (typeof data.error === 'string' ? data.error : data.error.message) : text;
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return data;
}

/** /panel/api/pool/* answers {ok,status,data,error} — unwrap it. */
async function poolCall(path, opts) {
  const r = await api(`/panel/api/pool${path}`, opts);
  if (!r || r.ok !== true) throw new Error((r && r.error) || 'WorkBuddy2API 请求失败');
  return r.data;
}

function showLogin(message = '') {
  $('#loginOverlay').classList.remove('hidden');
  $('#loginError').textContent = message;
  const input = $('#loginKey');
  if (input) input.focus();
}

function hideLogin() {
  $('#loginOverlay').classList.add('hidden');
}

async function loadGateway() {
  state.gateway = await api('/panel/api/gateway/config');
}

async function loadOverview() {
  try {
    state.overview = await poolCall('/overview');
    state.overviewError = '';
  } catch (err) {
    state.overviewError = err.message;
    if (!state.overview) throw err;
  }
}

async function loadPoolModels() {
  if (state.poolModels !== null) return;
  try {
    const d = await poolCall('/models');
    state.poolModels = Array.isArray(d.models) ? d.models : [];
    state.poolModelsError = '';
  } catch (err) {
    state.poolModels = [];
    state.poolModelsError = err.message;
  }
}

async function loadModelProbes() {
  try {
    const d = await poolCall('/model_probes');
    state.modelProbes = d && typeof d === 'object' ? d : { probes: {} };
    state.modelProbesError = '';
  } catch (err) {
    state.modelProbes = { probes: {} };
    state.modelProbesError = err.message;
  }
}

async function loadModelsTab() {
  await loadPoolModels();
  if (state.modelProbes === null) await loadModelProbes();
}

async function loadLogsTab() {
  state.logsError = '';
  try {
    const [reqLogs, logs] = await Promise.all([poolCall('/request_logs?limit=50'), poolCall('/logs')]);
    state.requestLogs = Array.isArray(reqLogs.entries) ? reqLogs.entries : [];
    state.logs = Array.isArray(logs.entries) ? logs.entries : [];
  } catch (err) {
    state.logsError = err.message;
  }
}

async function loadSettingsTab() {
  if (state.wbConfig === null) {
    try {
      const d = await poolCall('/config');
      state.wbConfig = d.config || null;
    } catch {
      state.wbConfig = null;
    }
  }
}

function importQuery() {
  const s = state.importSelection || {};
  const q = new URLSearchParams();
  for (const key of ['defaultModel', 'sonnet', 'opus', 'haiku', 'fable', 'codex', 'workbuddy']) {
    if (s[key]) q.set(key, s[key]);
  }
  return q.toString();
}

async function loadImportTab() {
  state.importError = '';
  await loadPoolModels();
  try {
    const qs = importQuery();
    const d = await api(`/panel/api/ccswitch/links${qs ? `?${qs}` : ''}`);
    state.importLinks = Array.isArray(d.links) ? d.links : [];
    state.importSelection = d.selection || state.importSelection || {};
  } catch (err) {
    state.importError = err.message;
  }
}

async function loadTab(tab) {
  if (tab === 'pool') await loadOverview();
  else if (tab === 'usage' || tab === 'packages' || tab === 'models') state.wbView = tab === 'models' ? 'models' : tab;
  else if (tab === 'logs') await loadLogsTab();
  else if (tab === 'settings') await loadSettingsTab();
  else if (tab === 'import') await loadImportTab();
}

async function reloadAll() {
  try {
    await loadGateway();
    await loadOverview();
    await loadTab(state.tab);
    setConn(true);
    render();
  } catch (err) {
    if (err.message === 'unauthorized') return;
    setConn(false);
    toast(err.message, 'error');
    render();
  }
}

async function switchTab(tab) {
  state.tab = tab;
  render();
  try {
    await loadTab(tab);
    render();
  } catch (err) {
    toast(err.message, 'error');
    render();
  }
}

function accountStatus(a) {
  if (a.disabled) return ['已禁用', 'bad'];
  if (a.paused) return ['已暂停', 'warn'];
  if (a.cooling) return ['冷却中', 'warn'];
  const now = Date.now();
  if (a.breaker_until && new Date(a.breaker_until).getTime() > now) return ['熔断中', 'warn'];
  if (a.degrade_until && new Date(a.degrade_until).getTime() > now) return ['降级', 'warn'];
  return ['可用', 'ok'];
}

function renderPool() {
  const o = state.overview;
  const stats = o
    ? `<div class="stats">
        <div class="stat"><span class="stat-label">账号总数</span><span class="stat-num">${fmtNum(o.total)}</span></div>
        <div class="stat"><span class="stat-label">可用</span><span class="stat-num">${fmtNum(o.healthy)}</span></div>
        <div class="stat"><span class="stat-label">冷却</span><span class="stat-num">${fmtNum(o.cooling)}</span></div>
        <div class="stat"><span class="stat-label">暂停选号</span><span class="stat-num">${fmtNum(o.paused)}</span></div>
        <div class="stat"><span class="stat-label">已禁用</span><span class="stat-num">${fmtNum(o.disabled)}</span></div>
        <div class="stat"><span class="stat-label">在途占满</span><span class="stat-num">${fmtNum(o.in_flight_full)}</span></div>
        <div class="stat"><span class="stat-label">粘性会话</span><span class="stat-num">${fmtNum(o.sticky_sessions)}</span></div>
      </div>`
    : '';

  const loginBanner = state.login
    ? `<div class="banner info">
        <span>登录授权：</span>
        <a href="${esc(state.login.url)}" target="_blank" rel="noreferrer">在浏览器打开授权链接 ↗</a>
        <span class="muted">${esc(state.login.message || '等待浏览器中完成授权…')}</span>
        <span class="spacer"></span>
        <button type="button" class="btn small" data-action="login-cancel">取消</button>
      </div>`
    : '';

  const errorBanner = state.overviewError ? `<div class="banner warn">WorkBuddy2API 状态获取失败：${esc(state.overviewError)}</div>` : '';

  if (!o) {
    return `<div class="page-head"><div><h2>号池</h2><p class="muted">WorkBuddy2API 账号池</p></div></div>${errorBanner}${loginBanner}<div class="empty">加载中…</div>`;
  }

  const rows = (o.accounts || [])
    .map((a) => {
      const [label, cls] = accountStatus(a);
      const pct = a.credits_total > 0 ? Math.max(0, Math.min(100, (a.credits / a.credits_total) * 100)) : 0;
      const badge = `<span class="tag ${cls}" title="${esc(a.until || '')}">${label}</span>`;
      const checkin = a.checkin_done === true ? '<span class="tag ok" title="今日已签到">今日已签到</span>' : '';
      const pauseBtn = a.paused
        ? `<button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="resume">恢复选号</button>`
        : `<button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="pause">暂停选号</button>`;
      const disBtn = a.disabled
        ? `<button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="revive">复活</button>`
        : `<button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="disable">禁用</button>`;
      const checkinBtn = a.checkin_done === true
        ? '<button type="button" class="btn small" disabled title="今日已签到">已签到</button>'
        : `<button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="checkin">签到</button>`;
      return `<tr>
        <td><span class="acct-name">${esc(a.nickname || '（无昵称）')}</span><span class="acct-uid">${esc(a.uid)}</span></td>
        <td>${badge} ${checkin}<div class="small muted">${a.realm === 'global' ? 'global' : 'cn'}</div></td>
        <td class="num">${fmtNum(a.credits)}<span class="muted"> / ${fmtNum(a.credits_total)}</span><div class="credit-bar"><i style="width:${pct}%"></i></div></td>
        <td class="num">${fmtNum(a.success_count)}<span class="muted"> / </span>${fmtNum(a.err_total)}</td>
        <td class="small">${esc(a.token_usage && a.token_usage.last_model ? a.token_usage.last_model : '—')}<br /><span class="muted">${fmtTime(a.token_usage && a.token_usage.last_used_at)}</span></td>
        <td>
          <div class="row">
            ${checkinBtn}
            <button type="button" class="btn small" data-action="acct" data-uid="${esc(a.uid)}" data-op="balance">查余额</button>
            ${pauseBtn}${disBtn}
            <button type="button" class="btn small danger" data-action="acct" data-uid="${esc(a.uid)}" data-op="remove">移除</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  const locks = Array.isArray(o.model_locks) && o.model_locks.length
    ? `<div class="card"><h3>模型锁池</h3><p class="card-sub">上游按模型限流（code 6004）的账号</p><div class="lock-list">${o.model_locks
        .map((l) => `<span class="lock-chip">${esc(l.realm || 'cn')}:${esc(l.model)} · 锁 ${fmtNum(l.locked)}/${fmtNum(l.total)} · ${esc(l.reason || '')} · 最早解锁 ${fmtTime(l.unlock_at)}</span>`)
        .join('')}</div></div>`
    : '';

  return `
    <div class="page-head">
      <div><h2>号池</h2><p class="muted">WorkBuddy2API 账号池实时状态（号池、冷却、积分均来自它）</p></div>
      <div class="row"><button type="button" class="btn primary" data-action="login-start">＋ 添加账号</button></div>
    </div>
    ${errorBanner}${loginBanner}${stats}
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <div><h3>账号</h3><p class="card-sub">共 ${fmtNum((o.accounts || []).length)} 个账号</p></div>
        <div class="toolbar">
          <button type="button" class="btn small" data-action="batch" data-op="checkin_all">全部签到</button>
          <button type="button" class="btn small" data-action="batch" data-op="balance_all">刷新全部余额</button>
          <button type="button" class="btn small" data-action="batch" data-op="travel_all">猫猫旅行</button>
          <button type="button" class="btn small" data-action="batch" data-op="activity_all">活跃上报</button>
          <button type="button" class="btn small" data-action="batch" data-op="keepalive_all">全部保活</button>
        </div>
      </div>
      <div class="table-wrap" style="margin-top:12px">
        <table class="data">
          <thead><tr><th>账号</th><th>状态</th><th>积分</th><th>成功 / 失败</th><th>最近使用</th><th>操作</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">暂无账号</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    ${locks}`;
}

function renderOriginalPanel() {
  // 直接镜像 WorkBuddy2API 原版面板：显示与官方面板 100% 一致，
  // 静态文件由 /wbpanel/ 提供，API 经 /wbapi/ 白名单代理，key 从本地 localStorage 注入。
  const upstreamKey = (state.gateway && state.gateway.config && state.gateway.config.upstream && state.gateway.config.upstream.api_key) || '';
  const query = upstreamKey ? `?key=${encodeURIComponent(upstreamKey)}` : '';
  return `<iframe class="wb-frame" src="/wbpanel/${query}#${state.wbView}" title="WorkBuddy2API 原版面板"></iframe>`;
}

function renderSettings() {
  const c = state.gateway.config;
  const promptMode = state.wbConfig && state.wbConfig.prompt ? state.wbConfig.prompt.mode || 'custom' : null;
  const promptCard = promptMode
    ? `<div class="card">
        <h3>WorkBuddy2API 提示词模式</h3>
        <p class="card-sub">客户端发来的 system prompt 可能触发上游内容审核误报；推荐 <code>custom</code>（网关自带提示词替换客户端 system）。</p>
        <div class="row">
          <select id="promptMode" class="in" style="width:220px">
            ${['custom', 'append', 'passthrough'].map((m) => `<option value="${m}" ${m === promptMode ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          <button type="button" class="btn" data-action="prompt-save">保存提示词模式</button>
        </div>
      </div>`
    : '';
  return `
    <div class="page-head"><div><h2>设置</h2><p class="muted">WorkBuddy 号池控制台配置（config.json）与 WorkBuddy2API 提示词模式</p></div></div>
    <div class="card">
      <h3>网关</h3>
      <p class="card-sub">配置文件：<span class="mono">${esc(state.gateway.path || '（内存配置）')}</span> · 保存后除 listen 外立即生效</p>
      <div class="form-grid">
        <div class="field"><label>监听地址 listen</label><input id="setListen" type="text" value="${esc(c.listen)}" /></div>
        <div class="field"><label>入站 API Key（ANTHROPIC_AUTH_TOKEN / x-api-key）</label><input id="setApiKey" type="text" value="${esc(c.api_key)}" /></div>
        <div class="field wide"><label>WorkBuddy2API 地址 upstream.base_url</label><input id="setUpBase" type="text" value="${esc(c.upstream.base_url)}" /></div>
        <div class="field"><label>WorkBuddy2API api_key</label><input id="setUpKey" type="text" value="${esc(c.upstream.api_key)}" /></div>
        <div class="field"><label>上游超时 upstream.timeout_ms</label><input id="setTimeout" type="number" value="${esc(c.upstream.timeout_ms)}" /></div>
        <div class="field"><label>最大请求体 max_body_bytes</label><input id="setMaxBody" type="number" value="${esc(c.max_body_bytes)}" /></div>
        <div class="field"><label>请求日志</label><label class="check"><input id="setLog" type="checkbox" ${c.log_requests ? 'checked' : ''} /> stdout 打一行 / 请求</label></div>
      </div>
      <div class="row"><button type="button" class="btn primary" data-action="settings-save">保存设置</button><span class="muted small">listen 改动保存后需重启 wb2claude 生效</span></div>
    </div>
    ${promptCard}
    <div class="card">
      <h3>导入官方 CC Switch</h3>
      <p class="card-sub">不再使用修改版 cc-switch。到「导入 CC Switch」页生成 ccswitch:// 深链，用官方 CC Switch 接收供应商。</p>
      <div class="row"><button type="button" class="btn primary" data-action="go-import">去导入 CC Switch</button></div>
    </div>
    <div class="card"><h3>关联</h3><p class="card-sub">号池的签到、冷却、积分、登录等仍由 WorkBuddy2API 管理，本客户端通过它的 /panel/api 代理操作。</p>
      <div class="row"><a href="${esc(state.gateway.config.upstream.base_url)}/panel/" target="_blank" rel="noreferrer">打开 WorkBuddy2API 原面板 ↗</a></div>
    </div>`;
}

function renderLogs() {
  if (state.logsError) {
    return `<div class="page-head"><div><h2>日志</h2></div></div><div class="banner warn">${esc(state.logsError)}</div>`;
  }
  if (!state.requestLogs || !state.logs) return '<div class="empty">加载中…</div>';
  const reqRows = state.requestLogs
    .slice(0, 100)
    .map(
      (e) => `<tr>
        <td class="small">${fmtTime(e.time)}</td>
        <td>${e.ok ? `<span class="tag ok">${esc(e.outcome || 'success')}</span>` : `<span class="tag bad">${esc(e.outcome || e.status || 'error')}</span>`}</td>
        <td class="mono small">${esc(e.model || '')}</td>
        <td class="small">${esc(e.account || '')}</td>
        <td class="num">${fmtDur(e.duration_ms)}</td>
        <td class="num">${fmtNum(e.total_tokens)}</td>
        <td class="num">${e.credit == null ? '—' : e.credit}</td>
      </tr>`,
    )
    .join('');
  const logLines = state.logs
    .slice(-300)
    .map((e) => `<div class="logline ${esc(e.ch || '')}"><span class="ch">[${esc(e.ch || '')}]</span> ${esc(fmtTime(e.ts))} ${esc(e.text || '')}</div>`)
    .join('');
  return `
    <div class="page-head"><div><h2>日志</h2><p class="muted">WorkBuddy2API 的最近请求与运行日志</p></div></div>
    <div class="card"><h3>最近请求</h3><div class="table-wrap"><table class="data"><thead><tr><th>时间</th><th>结果</th><th>模型</th><th>账号</th><th>耗时</th><th>Tokens</th><th>积分</th></tr></thead><tbody>${reqRows || '<tr><td colspan="7" class="empty">暂无请求记录</td></tr>'}</tbody></table></div></div>
    <div class="card"><h3>运行日志（最近 300 条）</h3><div class="log-box">${logLines || '<span class="muted">暂无日志</span>'}</div></div>`;
}

function importOptions(field, selected) {
  const ids = (state.poolModels || []).map((m) => m.id).filter(Boolean);
  const options = new Set(ids);
  if (selected) options.add(selected);
  return [...options]
    .map((id) => `<option value="${esc(id)}" ${id === selected ? 'selected' : ''}>${esc(id)}</option>`)
    .join('');
}

function importSingle(id) {
  const links = state.importLinks || [];
  return links.find((l) => l.id === id);
}

function renderImport() {
  if (state.importError) {
    return `<div class="page-head"><div><h2>导入 CC Switch</h2></div></div><div class="banner warn">生成导入链接失败：${esc(state.importError)}</div>`;
  }
  if (!state.importLinks) return '<div class="empty">加载中…</div>';
  const sel = state.importSelection || {};
  const claude = importSingle('claude');
  const codex = importSingle('codex');
  const workbuddy = importSingle('workbuddy');
  const linkBtn = (link) => link
    ? `<a class="btn primary" href="${esc(link.href)}">打开 CC Switch 导入</a><button type="button" class="btn" data-action="copy-import" data-id="${esc(link.id)}">复制链接</button>`
    : '<span class="muted">未生成</span>';
  return `
    <div class="page-head"><div><h2>导入 CC Switch</h2><p class="muted">一键把 WorkBuddy 号池导入官方 CC Switch · 需要官方 CC Switch v4.0.10+（推荐最新版）</p></div></div>
    <div class="banner info">
      <span>点「打开 CC Switch 导入」后，官方 CC Switch 会弹出确认框，确认即可。链接包含 WorkBuddy2API 的 API Key，只在本机使用。</span>
      <span class="spacer"></span>
      <a href="https://github.com/farion1231/cc-switch/releases" target="_blank" rel="noreferrer">下载官方 CC Switch ↗</a>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div><h3>Claude Code</h3><p class="card-sub">通过 CC Switch 本地路由把 claude 请求转成 WorkBuddy2API 的 OpenAI Chat Completions。<strong>导入后要在 CC Switch 设置 → 路由里开启路由总开关和 Claude Code 路由</strong>（卡片会显示「需要路由」）。</p></div>
        <div class="row">${linkBtn(claude)}</div>
      </div>
      <div class="form-grid import-grid">
        <div class="field"><label>默认模型（model）</label><select data-import-select="defaultModel">${importOptions('defaultModel', sel.defaultModel)}</select></div>
        <div class="field"><label>Sonnet 模型</label><select data-import-select="sonnet">${importOptions('sonnet', sel.sonnet)}</select></div>
        <div class="field"><label>Opus 模型</label><select data-import-select="opus">${importOptions('opus', sel.opus)}</select></div>
        <div class="field"><label>Haiku 模型</label><select data-import-select="haiku">${importOptions('haiku', sel.haiku)}</select></div>
      </div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div><h3>Codex</h3><p class="card-sub">Codex 使用 Responses API，这里会标成 <code>openai_chat</code> 上游格式；<strong>同样需要开启 CC Switch 的 Codex 路由</strong>，否则卡片会显示「需要路由」无法直连。</p></div>
        <div class="row">${linkBtn(codex)}</div>
      </div>
      <div class="form-grid import-grid">
        <div class="field"><label>默认模型</label><select data-import-select="codex">${importOptions('codex', sel.codex)}</select></div>
      </div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div><h3>WorkBuddy</h3><p class="card-sub">官方 CC Switch 的 WorkBuddy 深链只带一个模型；需要多个模型时导入后再去 CC Switch 的 WorkBuddy 页补。此应用不需要路由。</p></div>
        <div class="row">${linkBtn(workbuddy)}</div>
      </div>
      <div class="form-grid import-grid">
        <div class="field"><label>默认模型</label><select data-import-select="workbuddy">${importOptions('workbuddy', sel.workbuddy)}</select></div>
      </div>
    </div>

    <div class="card">
      <h3>导入后：CC Switch 里还要做什么</h3>
      <ol class="steps">
        <li>安装并打开官方 CC Switch（v4.0.10+）。</li>
        <li>在本页点「打开 CC Switch 导入」，在弹出的确认框里确认。</li>
        <li>在 CC Switch：<strong>设置 → 路由</strong> → 打开「路由总开关」，并打开 <strong>Claude Code</strong> / <strong>Codex</strong> 的「路由启用」。</li>
        <li>回到 CC Switch 的 Claude Code / Codex 页，启用「${esc((state.importLinks[0] && state.importLinks[0].name) || 'WorkBuddy 号池')}」供应商。</li>
        <li>Claude Code / Codex 的终端窗口需重启后才会读到新配置。</li>
      </ol>
      <p class="muted small">如浏览器拦截了 ccswitch://，用「复制链接」在浏览器地址栏粘贴，或在 CC Switch 里手动新建供应商：「请求地址」填 <span class="mono">${esc((state.gateway && state.gateway.config.upstream.base_url) || '')}</span>，API Key 填 WorkBuddy2API 的 api_key，格式选 OpenAI Chat Completions（需要路由）。</p>
    </div>`;
}

function render() {
  $$('#nav .tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === state.tab));
  const main = $('#main');
  if (!state.gateway) return;
  if (state.tab === 'pool') main.innerHTML = renderPool();
  else if (state.tab === 'usage' || state.tab === 'packages' || state.tab === 'models') main.innerHTML = renderOriginalPanel();
  else if (state.tab === 'logs') main.innerHTML = renderLogs();
  else if (state.tab === 'settings') main.innerHTML = renderSettings();
  else if (state.tab === 'import') main.innerHTML = renderImport();

  const wbLink = $('#wbPanelLink');
  if (wbLink && state.gateway) wbLink.href = `${state.gateway.config.upstream.base_url}/panel/`;
}

async function doAccountAction(uid, op) {
  if (op === 'remove' && !window.confirm(`确认移除账号 ${uid}？这会删除其凭证文件并退出号池。`)) return;
  try {
    const result = await poolCall(`/accounts/${encodeURIComponent(uid)}/${op}`, { method: 'POST' });
    if (op === 'checkin') {
      toast(result && result.checkin_done === false ? result.message || '签到请求已发送' : '今日已签到', 'ok');
    } else {
      toast('操作已执行');
    }
    await loadOverview();
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function doBatch(op) {
  try {
    toast('批量任务已触发…');
    await poolCall(`/batch/${op}`, { method: 'POST' });
    await loadOverview();
    render();
    toast('批量任务已触发');
    if (op === 'checkin_all') {
      setTimeout(async () => {
        await loadOverview();
        render();
      }, 1500);
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

function scheduleLoginPoll() {
  clearTimeout(loginTimer);
  loginTimer = setTimeout(async () => {
    if (!state.login) return;
    try {
      const d = await poolCall(`/login/poll?state=${encodeURIComponent(state.login.state)}`);
      if (d.done) {
        toast(`账号已添加：${d.nickname || d.uid || ''}`, 'ok');
        state.login = null;
        await loadOverview();
        render();
        return;
      }
      state.login.message = d.message || '等待浏览器中完成授权…';
      if (state.tab === 'pool') render();
      scheduleLoginPoll();
    } catch (err) {
      state.login.message = `轮询失败：${err.message}`;
      if (state.tab === 'pool') render();
      scheduleLoginPoll();
    }
  }, 3000);
}

async function startLogin() {
  state.login = { url: '', state: '', message: '正在获取授权链接…' };
  render();
  try {
    const d = await poolCall('/login/start', { method: 'POST', body: { realm: 'cn' } });
    state.login = { url: d.url, state: d.state, message: '请在浏览器打开授权链接并完成登录…' };
    render();
    try {
      window.open(d.url, '_blank', 'noopener');
    } catch {
      /* user can click the link */
    }
    scheduleLoginPoll();
  } catch (err) {
    state.login = null;
    toast(err.message, 'error');
    render();
  }
}

async function savePromptMode() {
  try {
    const cfg = JSON.parse(JSON.stringify(state.wbConfig));
    cfg.prompt = { ...(cfg.prompt || {}), mode: $('#promptMode').value };
    await poolCall('/config', { method: 'POST', body: cfg });
    state.wbConfig = cfg;
    toast('提示词模式已保存');
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function saveSettings() {
  const patch = {
    listen: $('#setListen').value.trim(),
    api_key: $('#setApiKey').value,
    upstream: {
      base_url: $('#setUpBase').value.trim(),
      api_key: $('#setUpKey').value,
      timeout_ms: Number($('#setTimeout').value),
    },
    max_body_bytes: Number($('#setMaxBody').value),
    log_requests: $('#setLog').checked,
  };
  try {
    const r = await api('/panel/api/gateway/config', { method: 'POST', body: patch });
    state.gateway = { ...state.gateway, config: r.config };
    state.key = r.config.api_key || state.key;
    localStorage.setItem(LS_KEY, state.key);
    toast(`设置已保存${r.restart_required && r.restart_required.length ? `；需重启：${r.restart_required.join('、')}` : ''}`);
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function copyImportLink(id) {
  const link = importSingle(id);
  if (!link) return;
  try {
    await navigator.clipboard.writeText(link.href);
    toast('已复制 CC Switch 导入链接', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = link.href;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('已复制', 'ok');
  }
}

async function onMainClick(ev) {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  try {
    if (action === 'acct') return await doAccountAction(el.dataset.uid, el.dataset.op);
    if (action === 'batch') return await doBatch(el.dataset.op);
    if (action === 'login-start') return await startLogin();
    if (action === 'login-cancel') {
      clearTimeout(loginTimer);
      state.login = null;
      return render();
    }
    if (action === 'prompt-save') return await savePromptMode();
    if (action === 'settings-save') return await saveSettings();
    if (action === 'copy-import') return await copyImportLink(el.dataset.id);
    if (action === 'packages-reload') return await loadPackages().then(render);
    if (action === 'go-import') return await switchTab('import');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onMainChange(ev) {
  const el = ev.target;
  try {
    if (el && el.id === 'usageRange') {
      state.usageRange = Number(el.value);
      state.usage = null;
      render();
      await loadUsage();
      render();
      return;
    }
    if (el && el.matches && el.matches('[data-import-select]')) {
      state.importSelection = { ...(state.importSelection || {}), [el.dataset.importSelect]: el.value };
      await loadImportTab();
      render();
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

function onMainInput(ev) {
  const el = ev.target;
  if (el && el.id === 'modelSearch') {
    state.modelQuery = el.value;
    const cursor = el.selectionStart;
    render();
    const input = $('#modelSearch');
    if (input) {
      input.focus();
      try {
        input.setSelectionRange(cursor, cursor);
      } catch {
        /* ignore */
      }
    }
  }
}

async function init() {
  if (new URLSearchParams(location.search).get('embed') === '1') {
    document.documentElement.classList.add('is-embedded');
  }
  const m = location.hash.match(/^#key=(.*)$/);
  if (m) {
    state.key = decodeURIComponent(m[1]);
    localStorage.setItem(LS_KEY, state.key);
    history.replaceState(null, '', location.pathname + location.search);
  }
  $('#nav').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-tab]');
    if (btn && btn.dataset.tab !== state.tab) switchTab(btn.dataset.tab);
  });
  $('#refreshBtn').addEventListener('click', async () => {
    await reloadAll();
    toast('已刷新');
  });
  $('#main').addEventListener('click', onMainClick);
  $('#main').addEventListener('change', onMainChange);
  $('#main').addEventListener('input', onMainInput);
  $('#loginForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const v = $('#loginKey').value.trim();
    if (!v) return;
    state.key = v;
    localStorage.setItem(LS_KEY, v);
    location.reload();
  });

  try {
    const r = await fetch('/panel/api/bootstrap');
    const b = await r.json();
    if (b.auth_required && !state.key) {
      showLogin();
      return;
    }
  } catch {
    /* server will answer anyway */
  }

  try {
    await loadGateway();
    await loadOverview();
    setConn(true);
    render();
    await loadTab(state.tab);
    render();
  } catch (err) {
    if (err.message !== 'unauthorized') {
      setConn(false);
      toast(err.message, 'error');
      render();
    }
  }
}

init();
