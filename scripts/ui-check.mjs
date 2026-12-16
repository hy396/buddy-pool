#!/usr/bin/env node
/**
 * UI smoke test for the WorkBuddy pool console (mirrored WorkBuddy2API panel
 * plus the "导入 CC Switch" page). Drives the real page via CDP.
 *
 *   node scripts/ui-check.mjs [baseUrl] [upstreamApiKey]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const base = process.argv[2] || 'http://127.0.0.1:8787';
const key = process.argv[3] || process.env.WB2API_API_KEY || '';
const dbgPort = 9333;
const ud = path.join(os.tmpdir(), `wb2claude-cdp-${Date.now()}`);
const edgeCandidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];
const edge = edgeCandidates.find((p) => fs.existsSync(p));
if (!edge) {
  console.error('no Edge/Chrome found');
  process.exit(2);
}

const url = `${base}/wbpanel/${key ? `?key=${encodeURIComponent(key)}` : ''}#accounts`;
const browser = spawn(
  edge,
  ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${ud}`, '--window-size=1400,1000', url],
  { stdio: 'ignore' },
);

let ws;
let nextId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function waitFor(fn, tries = 100, ms = 150) {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    await sleep(ms);
  }
  throw new Error('timeout');
}

let ok = true;
try {
  const pages = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
    const list = await r.json();
    return list.find((p) => p.type === 'page' && p.url.includes('/wbpanel/')) ? list : null;
  });
  const page = pages.find((p) => p.type === 'page' && p.url.includes('/wbpanel/'));
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(1800);

  async function text() {
    const r = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
    return r.result.value || '';
  }
  async function click(sel) {
    await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})?.click(); true`, returnByValue: true });
  }
  async function view(v) {
    await click(`.nav a[data-view="${v}"]`);
    await sleep(v === 'packages' ? 3000 : 1800);
    return text();
  }
  async function snap(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const p = path.join(os.tmpdir(), name);
    fs.writeFileSync(p, Buffer.from(shot.data, 'base64'));
    return p;
  }

  const nav = await (await send('Runtime.evaluate', { expression: `[...document.querySelectorAll('.nav a')].map(a=>a.dataset.view).join(',')`, returnByValue: true })).result.value;
  console.log('nav items:', nav);
  if (!nav.includes('ccswitch')) ok = false;

  let body = await view('accounts');
  console.log('accounts tab:', body.includes('账号池') && /可用|冷却|已签/.test(body), body.length);
  if (!(body.includes('账号池') && /可用|冷却|已签/.test(body))) ok = false;
  await snap('wb2claude-ui-pool.png');

  body = await view('usage');
  console.log('usage tab:', /用量总览|Token 时序|请求数|按账号/.test(body), body.length);
  if (!/用量总览|Token 时序|请求数|按账号/.test(body)) ok = false;
  await snap('wb2claude-ui-usage.png');

  body = await view('packages');
  console.log('packages tab:', /积分到期分布|账号对比|积分构成/.test(body), body.length);
  if (!/积分到期分布|账号对比|积分构成/.test(body)) ok = false;
  await snap('wb2claude-ui-packages.png');

  body = await view('models');
  console.log('models tab:', /模型|档位|上下文/.test(body) && !body.includes('Claude 别名映射'), body.length);
  if (!(/模型|档位|上下文/.test(body) && !body.includes('Claude 别名映射'))) ok = false;
  await snap('wb2claude-ui-models.png');

  body = await view('logs');
  console.log('logs tab:', body.includes('请求记录') && body.includes('运行日志'), body.length);
  if (!(body.includes('请求记录') && body.includes('运行日志'))) ok = false;
  await snap('wb2claude-ui-logs.png');

  body = await view('ccswitch');
  const links = await (await send('Runtime.evaluate', { expression: `document.querySelectorAll('#ccswitchInfo a[href^="ccswitch://"]').length`, returnByValue: true })).result.value;
  console.log('ccswitch tab:', body.includes('导入 CC Switch') && body.includes('Claude Code') && body.includes('Codex') && links >= 2, body.length, 'links=', links);
  if (!(body.includes('导入 CC Switch') && body.includes('Claude Code') && body.includes('Codex') && links >= 2)) ok = false;
  await snap('wb2claude-ui-ccswitch.png');
} catch (err) {
  console.error('ui-check failed:', err.message);
  ok = false;
} finally {
  try {
    await send('Browser.close');
  } catch {
    /* ignore */
  }
  try {
    browser.kill();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(ud, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
process.exit(ok ? 0 : 1);
