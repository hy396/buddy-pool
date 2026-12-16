import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { loadConfig } from '../src/config.mjs';
import { createGatewayServer, listen } from '../src/server.mjs';

async function startMockWb() {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: raw });
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const pathname = new URL(req.url, 'http://x').pathname;
    if (pathname === '/panel/api/overview') {
      return json(200, { total: 1, healthy: 1, cooling: 0, disabled: 0, paused: 0, sticky_sessions: 2, accounts: [{ uid: 'u1', nickname: '测试号' }], model_locks: null });
    }
    if (pathname === '/panel/api/models') return json(200, { ok: true, models: [{ id: 'cn:model-a', name: 'Model A', credits: 'x0.1' }] });
    if (pathname === '/panel/api/model_probes') return json(200, { exists: true, probes: { 'cn:model-a': { claimed: 1000, measured: 500 } } });
    if (pathname === '/panel/api/usage') return json(200, { totals: { requests: 2, total_tokens: 20 }, by_model: [], by_account: [], series: [] });
    if (pathname === '/panel/api/packages') return json(200, { accounts: [{ uid: 'u1', nickname: '测试号', remain: 10, size: 20, packages: [] }] });
    if (pathname === '/panel/api/config' && req.method === 'GET') return json(200, { ok: true, config: { prompt: { mode: 'passthrough' }, other: 1 } });
    if (pathname === '/panel/api/config' && req.method === 'POST') return json(200, { ok: true, restart_required: [] });
    if (pathname === '/panel/api/login/start') return json(200, { ok: true, url: 'https://example.test/auth', state: 'st1', realm: 'cn' });
    if (pathname === '/panel/api/login/poll') return json(200, { done: true, uid: 'u1', nickname: '新号' });
    if (pathname === '/panel/api/logs') return json(200, { entries: [] });
    if (pathname === '/panel/api/request_logs') return json(200, { entries: [], limit: 5 });
    if (pathname === '/panel/api/checkin_all') return json(200, { ok: true, started: true });
    if (/^\/panel\/api\/accounts\/[^/]+\/[a-z_]+$/.test(pathname)) return json(200, { ok: true });
    if (pathname === '/healthz') return json(200, { healthy: 1, service: 'workbuddy2api' });
    json(404, { error: 'nope' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, url: `http://127.0.0.1:${server.address().port}` };
}

test('management client: static files, gateway config hot reload, pool proxy', async (t) => {
  const mock = await startMockWb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb2claude-admin-'));
  const configPath = path.join(dir, 'config.json');
  const initial = {
    listen: '127.0.0.1:8787',
    api_key: 'test-key',
    upstream: { base_url: mock.url, api_key: 'up-key', timeout_ms: 5000 },
    models: [{ id: 'claude-a', upstream_model: 'cn:model-a', display_name: 'A', description: 'd' }],
    model_prefixes: [{ prefix: 'claude-', upstream_model: 'cn:model-a' }],
    default_upstream_model: 'cn:model-a',
    default_effort: 'high',
    max_body_bytes: 1024 * 1024,
    log_requests: false,
  };
  fs.writeFileSync(configPath, JSON.stringify(initial, null, 2));
  const config = loadConfig(configPath);
  const gateway = createGatewayServer(config);
  await listen(gateway, '127.0.0.1:0');
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const auth = { 'x-api-key': 'test-key' };
  t.after(async () => {
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => mock.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await t.test('serves the management SPA and header', async () => {
    const r = await fetch(`${base}/panel/`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /WorkBuddy 号池控制台/);
    assert.match(html, /\/panel\/app\.js/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors \*/);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    const preflight = await fetch(`${base}/panel/api/gateway/config`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers'), /x-api-key/);
    const js = await fetch(`${base}/panel/app.js`);
    assert.equal(js.status, 200);
    const css = await fetch(`${base}/panel/style.css`);
    assert.equal(css.status, 200);
    const redir = await fetch(`${base}/panel`, { redirect: 'manual' });
    assert.equal(redir.status, 302);
  });

  await t.test('bootstrap is public; admin config needs the gateway api key', async () => {
    const boot = await fetch(`${base}/panel/api/bootstrap`);
    assert.deepEqual(await boot.json(), {
      ok: true,
      service: 'wb2claude',
      auth_required: true,
      listen: '127.0.0.1:8787',
      upstream: mock.url,
    });
    assert.equal((await fetch(`${base}/panel/api/gateway/config`)).status, 401);
    const ok = await fetch(`${base}/panel/api/gateway/config`, { headers: auth });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.config.models[0].id, 'claude-a');
    assert.equal(body.path, configPath);
  });

  await t.test('pool proxy forwards overview/models/config/login/actions with upstream auth', async () => {
    const ov = await (await fetch(`${base}/panel/api/pool/overview`, { headers: auth })).json();
    assert.equal(ov.ok, true);
    assert.equal(ov.data.total, 1);
    assert.ok(mock.seen.some((s) => s.url === '/panel/api/overview' && s.auth === 'Bearer up-key'));

    const ml = await (await fetch(`${base}/panel/api/pool/models`, { headers: auth })).json();
    assert.equal(ml.ok, true);
    assert.equal(ml.data.models[0].id, 'cn:model-a');

    const usage = await (await fetch(`${base}/panel/api/pool/usage?hours=24`, { headers: auth })).json();
    assert.equal(usage.ok, true);
    assert.equal(usage.data.totals.requests, 2);
    assert.ok(mock.seen.some((s) => s.url === '/panel/api/usage?hours=24'));

    const pkgs = await (await fetch(`${base}/panel/api/pool/packages`, { headers: auth })).json();
    assert.equal(pkgs.ok, true);
    assert.equal(pkgs.data.accounts[0].remain, 10);

    const probes = await (await fetch(`${base}/panel/api/pool/model_probes`, { headers: auth })).json();
    assert.equal(probes.ok, true);
    assert.equal(probes.data.probes['cn:model-a'].measured, 500);

    const badHours = await fetch(`${base}/panel/api/pool/usage?hours=99999`, { headers: auth });
    assert.equal(badHours.status, 400);

    const cfg = await (await fetch(`${base}/panel/api/pool/config`, { headers: auth })).json();
    assert.equal(cfg.data.config.prompt.mode, 'passthrough');

    const act = await (await fetch(`${base}/panel/api/pool/accounts/u1/checkin`, { method: 'POST', headers: auth })).json();
    assert.equal(act.ok, true);
    assert.ok(mock.seen.some((s) => s.method === 'POST' && s.url === '/panel/api/accounts/u1/checkin'));

    const batch = await (await fetch(`${base}/panel/api/pool/batch/checkin_all`, { method: 'POST', headers: auth })).json();
    assert.equal(batch.ok, true);

    const login = await (
      await fetch(`${base}/panel/api/pool/login/start`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{"realm":"cn"}' })
    ).json();
    assert.equal(login.ok, true);
    assert.equal(login.data.state, 'st1');
    const poll = await (await fetch(`${base}/panel/api/pool/login/poll?state=st1`, { headers: auth })).json();
    assert.equal(poll.data.done, true);

    const bad = await fetch(`${base}/panel/api/pool/accounts/..%2Fevil/checkin`, { method: 'POST', headers: auth });
    assert.equal(bad.status, 400);
    const badAction = await fetch(`${base}/panel/api/pool/accounts/u1/nope`, { method: 'POST', headers: auth });
    assert.equal(badAction.status, 400);
  });

  await t.test('cc Switch import links use official deep link and official apiFormat', async () => {
    const r = await fetch(`${base}/panel/api/ccswitch/links`, { headers: auth });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.links.length, 2);
    const claude = new URL(body.links.find((l) => l.id === 'claude').href);
    assert.equal(claude.protocol, 'ccswitch:');
    assert.equal(claude.searchParams.get('app'), 'claude');
    assert.equal(claude.searchParams.get('apiFormat'), 'openai_chat');
    assert.equal(claude.searchParams.get('endpoint'), mock.url);
    assert.equal(claude.searchParams.get('apiKey'), 'up-key');
    // 默认映射：国服 + 国际服各两个免费模型
    assert.equal(claude.searchParams.get('sonnetModel'), 'global:deepseek-v4.1-flash');
    assert.equal(claude.searchParams.get('haikuModel'), 'global:hy4flash-free');
    assert.equal(claude.searchParams.get('opusModel'), 'cn:deepseek-v4.1-flash');
    assert.equal(claude.searchParams.get('fableModel'), 'cn:hy4flash-free');
    assert.equal(body.links.some((l) => l.id === 'workbuddy'), false);
    const filtered = await (await fetch(`${base}/panel/api/ccswitch/links?codex=cn:override`, { headers: auth })).json();
    assert.equal(filtered.selection.codex, 'cn:override');
    assert.match(new URL(filtered.links.find((l) => l.id === 'codex').href).searchParams.get('model'), /cn:override/);
  });

  await t.test('cc Switch selection is persisted to config.json and survives reload', async () => {
    const post = (pathname, payload) =>
      fetch(`${base}${pathname}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    // 页面下拉框改动 → 保存到 config.json 的 ccswitch 字段
    const saved = await (await post('/panel/api/ccswitch/selection', { sonnet: 'cn:custom-sonnet', haiku: 'cn:custom-haiku' })).json();
    assert.equal(saved.ok, true);
    assert.equal(saved.selection.sonnet, 'cn:custom-sonnet');
    assert.equal(saved.selection.haiku, 'cn:custom-haiku');
    assert.equal(saved.selection.opus, 'cn:deepseek-v4.1-flash'); // 未保存字段仍用内置默认
    const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(onDisk.ccswitch.sonnet, 'cn:custom-sonnet');
    // 重启后重新读配置，保存值仍在
    assert.equal(loadConfig(configPath).ccswitch.haiku, 'cn:custom-haiku');
    // 再次取链接（模拟重新进入页面）拿到的是保存后的映射
    const again = await (await fetch(`${base}/panel/api/ccswitch/links`, { headers: auth })).json();
    assert.equal(again.selection.sonnet, 'cn:custom-sonnet');
    assert.equal(again.selection.haiku, 'cn:custom-haiku');
    // /wbapi 路径（原版面板页面实际调用的路径）同样能保存并返回模型目录
    const wbSaved = await (await post('/wbapi/ccswitch/selection', { codex: 'cn:wb-codex' })).json();
    assert.equal(wbSaved.ok, true);
    assert.equal(wbSaved.selection.codex, 'cn:wb-codex');
    assert.ok(Array.isArray(wbSaved.models));
    // reset 清空保存值，回到内置默认
    const reset = await (await post('/panel/api/ccswitch/selection', { reset: true })).json();
    assert.equal(reset.selection.sonnet, 'global:deepseek-v4.1-flash');
    assert.equal(reset.selection.codex, 'cn:deepseek-v4.1-flash');
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).ccswitch, undefined);
  });

  await t.test('original panel mirror: static files and unwrapped /wbapi proxy', async () => {
    const wb = await fetch(`${base}/wbpanel/`);
    assert.equal(wb.status, 200);
    const html = await wb.text();
    assert.match(html, /BuddyPool/);
    assert.match(html, /app\.js/);
    const js = await fetch(`${base}/wbpanel/app.js`);
    assert.equal(js.status, 200);
    const jsText = await js.text();
    assert.match(jsText, /\/wbapi\//);

    // 原版面板期望上游原始响应体（没有 {ok,data} 外壳）
    const usage = await (await fetch(`${base}/wbapi/usage?hours=24`, { headers: auth })).json();
    assert.equal(usage.totals.requests, 2);
    assert.equal(usage.ok, undefined);
    const unauth = await fetch(`${base}/wbapi/usage?hours=24`);
    assert.equal(unauth.status, 401);
  });

  await t.test('saving gateway config rewrites config.json and hot-reloads the model registry', async () => {
    const patch = {
      models: [
        { id: 'claude-b', upstream_model: 'cn:model-a', display_name: 'B', description: 'new' },
        { id: 'claude-c', upstream_model: 'cn:model-b' },
      ],
      model_prefixes: [{ prefix: 'claude-new-', upstream_model: 'cn:model-b' }],
      default_upstream_model: 'cn:model-a',
      default_effort: 'max',
    };
    const r = await fetch(`${base}/panel/api/gateway/config`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.deepEqual(body.config.models.map((m) => m.id), ['claude-b', 'claude-c']);

    const disk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(disk.models.map((m) => m.id), ['claude-b', 'claude-c']);
    assert.equal(disk.default_effort, 'max');

    const models = await (await fetch(`${base}/v1/models`, { headers: auth })).json();
    assert.deepEqual(models.data.map((m) => m.id), ['claude-b', 'claude-c']);

    const bad = await fetch(`${base}/panel/api/gateway/config`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ models: [{ id: 'dup', upstream_model: 'a' }, { id: 'dup', upstream_model: 'b' }] }),
    });
    assert.equal(bad.status, 400);
  });
});
