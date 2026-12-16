#!/usr/bin/env node
/**
 * BuddyPool 启动器（隐藏终端，无黑框）：
 *   1. 确保 Go 号池后端 backend/wb2api.exe 在 :7863（未运行则启动并纳入生命周期）
 *   2. 确保 Node 网关 src/cli.mjs 在 :8787（未运行则启动）
 *   3. 启动原生壳 tools/wbclient-shell.exe（真窗口，X→托盘，单实例）
 *   4. 壳真正退出（托盘「退出应用」）后，按 壳→网关→Go后端 顺序关闭我们启动的进程。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadConfig, parseListen } from '../src/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_DIR = path.join(ROOT, 'backend');

// Fresh-clone convenience: create local config files from templates if missing.
// Files are gitignored, so this never affects the committed repository.
function ensureLocalConfig() {
  let rootCreated = false;
  const pairs = [
    [path.join(ROOT, 'config.json'), path.join(ROOT, 'config.example.json')],
    [path.join(BACKEND_DIR, 'config.json'), path.join(BACKEND_DIR, 'config.example.json')],
  ];
  for (const [target, example] of pairs) {
    if (!fs.existsSync(target) && fs.existsSync(example)) {
      fs.copyFileSync(example, target);
      if (target === path.join(ROOT, 'config.json')) rootCreated = true;
      console.log(`[BuddyPool] 已从 ${path.basename(example)} 创建 ${path.basename(target)}（请按需要修改其中的 api_key）`);
    }
  }
  // Keep the gateway's upstream key in sync with the Go backend key on a fresh clone.
  try {
    const rootCfgPath = path.join(ROOT, 'config.json');
    const beCfgPath = path.join(BACKEND_DIR, 'config.json');
    if (rootCreated && fs.existsSync(rootCfgPath) && fs.existsSync(beCfgPath)) {
      const rootCfg = JSON.parse(fs.readFileSync(rootCfgPath, 'utf8'));
      const beCfg = JSON.parse(fs.readFileSync(beCfgPath, 'utf8'));
      if (beCfg.api_key && rootCfg.upstream && rootCfg.upstream.api_key !== beCfg.api_key) {
        rootCfg.upstream.api_key = beCfg.api_key;
        fs.writeFileSync(rootCfgPath, `${JSON.stringify(rootCfg, null, 2)}\n`, 'utf8');
      }
    }
  } catch {
    /* leave user-edited configs untouched on parse errors */
  }
}
ensureLocalConfig();

// Keep a portable launcher log even when started with a hidden console.
const launcherLog = path.join(ROOT, 'data', 'launcher.log');
fs.mkdirSync(path.dirname(launcherLog), { recursive: true });
const logFd = fs.openSync(launcherLog, 'a');
process.stdout.write = ((orig) => (chunk, ...args) => {
  try { fs.writeSync(logFd, chunk); } catch { /* ignore */ }
  return orig.call(process.stdout, chunk, ...args);
})(process.stdout.write);
process.stderr.write = ((orig) => (chunk, ...args) => {
  try { fs.writeSync(logFd, chunk); } catch { /* ignore */ }
  return orig.call(process.stderr, chunk, ...args);
})(process.stderr.write);
const configPath = path.resolve(process.argv[2] || process.env.WB2CLAUDE_CONFIG || path.join(ROOT, 'config.json'));
const config = loadConfig(configPath);
const { host, port } = parseListen(config.listen);
const probeHost = host === '0.0.0.0' || host === '::' || host === '::1' ? '127.0.0.1' : host;
const base = `http://${probeHost}:${port}`;
const upstreamBase = String(config.upstream?.base_url || 'http://127.0.0.1:7863');
const upstreamPort = new URL(upstreamBase).port || '7863';

async function httpUp(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
    return r.ok;
  } catch {
    return false;
  }
}

const gatewayUp = () => httpUp(`${base}/healthz`);
const backendUp = () => httpUp(`http://127.0.0.1:${upstreamPort}/healthz`);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let gatewayChild = null;
let backendChild = null;

function ensureBackend() {
  if (fs.existsSync(path.join(BACKEND_DIR, 'wb2api.exe'))) return true;
  console.error(`[BuddyPool] 缺少 Go 号池后端：${BACKEND_DIR}\\wb2api.exe`);
  return false;
}

async function startBackend() {
  if (await backendUp()) {
    console.log('[BuddyPool] Go 号池后端已在运行，复用');
    return true;
  }
  if (!ensureBackend()) return false;
  fs.mkdirSync(path.join(BACKEND_DIR, 'data'), { recursive: true });
  fs.mkdirSync(path.join(BACKEND_DIR, 'auths'), { recursive: true });
  const cfg = path.join(BACKEND_DIR, 'config.json');
  const example = path.join(BACKEND_DIR, 'config.example.json');
  if (!fs.existsSync(cfg)) {
    if (!fs.existsSync(example)) {
      console.error('[BuddyPool] backend/config.json 和 config.example.json 都不存在');
      return false;
    }
    console.log('[BuddyPool] 未找到 backend/config.json，请从 config.example.json 复制并填入 api_key');
    return false;
  }
  const logPath = path.join(BACKEND_DIR, 'data', 'wb2api-live.log');
  const errPath = path.join(BACKEND_DIR, 'data', 'wb2api-live.err.log');
  const outFd = fs.openSync(logPath, 'a');
  const errFd = fs.openSync(errPath, 'a');
  backendChild = spawn(path.join(BACKEND_DIR, 'wb2api.exe'), ['-config', 'config.json'], {
    cwd: BACKEND_DIR,
    detached: false,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
    env: process.env,
  });
  console.log(`[BuddyPool] Go 号池后端已启动（pid=${backendChild.pid}，日志 ${logPath}）`);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    if (await backendUp()) return true;
  }
  return false;
}

async function startGateway() {
  if (await gatewayUp()) {
    console.log('[BuddyPool] Node 网关已在运行，复用');
    return true;
  }
  const dataDir = path.join(ROOT, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, 'wb2claude-client.log');
  const logFd = fs.openSync(logPath, 'a');
  gatewayChild = spawn(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), '--config', configPath], {
    cwd: ROOT,
    detached: false,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  });
  console.log(`[BuddyPool] Node 网关已启动（pid=${gatewayChild.pid}，日志 ${logPath}）`);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    if (await gatewayUp()) return true;
  }
  return false;
}

function launchShell(url) {
  const exe = path.join(ROOT, 'tools', 'wbclient-shell.exe');
  if (!fs.existsSync(exe)) {
    console.error(`[BuddyPool] 原生壳不存在：${exe}\n请运行 tools/build-shell.cmd 生成。`);
    return null;
  }
  const dlls = ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'];
  if (!dlls.every((d) => fs.existsSync(path.join(ROOT, 'tools', d)))) {
    console.error('[BuddyPool] WebView2 运行库缺失（tools/ 下应有 Microsoft.Web.WebView2.*.dll）。');
    return null;
  }
  try {
    const child = spawn(exe, ['--url', url], {
      cwd: path.join(ROOT, 'tools'),
      detached: false,
      stdio: 'ignore',
      windowsHide: false,
    });
    console.log(`[BuddyPool] 窗口已启动（pid=${child.pid}）：${url}`);
    return child;
  } catch (err) {
    console.error(`[BuddyPool] 启动窗口失败：${err.message}`);
    return null;
  }
}

function killChild(child, name) {
  if (!child || child.exitCode !== null) return;
  console.log(`[BuddyPool] 关闭${name}（pid=${child.pid}）…`);
  try { child.kill(); } catch { /* ignore */ }
}

function shutdown(shell) {
  killChild(shell, '窗口');
  killChild(gatewayChild, 'Node 网关');
  killChild(backendChild, 'Go 号池后端');
  setTimeout(() => process.exit(0), 400);
}

if (!(await startBackend())) {
  killChild(backendChild, 'Go 号池后端');
  process.exit(1);
}
if (!(await startGateway())) {
  shutdown(null);
  process.exit(1);
}

const wbKey = config.upstream?.api_key || '';
const url = `${base}/wbpanel/${wbKey ? `?key=${encodeURIComponent(wbKey)}` : ''}#accounts`;
const shell = launchShell(url);
if (!shell) {
  shutdown(null);
  process.exit(1);
}

shell.on('exit', (code) => {
  console.log(`[BuddyPool] 窗口退出（code=${code}），关闭后台服务…`);
  shutdown(null);
});

process.on('SIGINT', () => shutdown(shell));
process.on('SIGTERM', () => shutdown(shell));
