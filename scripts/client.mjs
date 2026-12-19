#!/usr/bin/env node
/**
 * BuddyPool 启动器（隐藏终端，无黑框）：
 *   1. 确保 Go 号池后端 backend/wb2api.exe 在 :7863（未运行则启动并纳入生命周期）
 *   2. 确保 Node 网关 src/cli.mjs 在 :8787（未运行则启动）
 *   3. 启动原生壳 tools/wbclient-shell.exe（真窗口，X→托盘，单实例）
 *   4. 壳真正退出（托盘「退出应用」）后，按 壳→网关→Go后端 顺序关闭我们启动的进程。
 *
 * 自愈：原生壳内置监督定时器，每 5 秒探测 8787 / 7863 的 /healthz；
 * 连续失败时调用本脚本的 --repair 模式把挂掉的服务重新拉起，恢复后自动刷新页面。
 * 服务以 detached 方式启动：启动器/修复进程退出后服务仍然存活（旧窗口还能用）。
 * 重复启动时若已有窗口在运行，本次补起的服务不会被误杀，直接交接退出。
 *
 * 命令行模式：
 *   （无参数）      正常启动：拉起服务 + 窗口
 *   --repair        只确保后端与网关在跑（不启动窗口、不弹窗）
 *   --stop          停止 data/services.json 记录的服务（窗口退出时兜底清理）
 *   --config <路径> 指定 config.json
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn, spawnSync } from 'node:child_process';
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
      const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
      console.log(`[BuddyPool] 已从 ${rel(example)} 创建 ${rel(target)}（请按需要修改其中的 api_key）`);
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

// 退出码约定：10 = 失败且已经弹过错误框（launch-hidden.ps1 见到 10 就不再重复弹窗）
const EXIT_ALREADY_REPORTED = 10;

/** 解析命令行参数：--repair / --stop / --config <路径>，兼容旧的位置参数写法 */
function parseArgs(argv) {
  const out = { mode: 'run', configPath: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repair') out.mode = 'repair';
    else if (a === '--stop') out.mode = 'stop';
    else if (a === '--config' && argv[i + 1]) out.configPath = argv[++i];
    else if (!a.startsWith('--') && !out.configPath) out.configPath = a;
  }
  return out;
}
const cliArgs = parseArgs(process.argv.slice(2));
const MODE = cliArgs.mode; // 'run' | 'repair' | 'stop'
const quietMode = MODE !== 'run';

// Node 版本门槛（package.json 声明 >= 20）。版本不够时直接弹窗说清楚，
// 而不是让后续新语法/新 API 以莫名其妙的方式失败。
const nodeMajor = Number(String(process.versions.node).split('.')[0]);
if (nodeMajor < 20) {
  const msg = `当前 Node.js 版本为 v${process.versions.node}，需要 v20 或更高版本。\r\n请从 https://nodejs.org/ 安装 LTS 版后重试。\r\n\r\n完整日志：${launcherLog}`;
  console.error(`[BuddyPool] ${msg}`);
  if (!quietMode) showErrorBox('BuddyPool 启动失败', msg);
  process.exit(quietMode ? 1 : EXIT_ALREADY_REPORTED);
}

// 服务 pid 记录：由拉起服务的进程写入，--stop / 退出清理据此停服。
// 只记录「我们自己拉起的」服务；复用的外部服务不写入（保持「只关闭我们启动的进程」语义）。
const servicesFile = path.join(ROOT, 'data', 'services.json');
function readServices() {
  try {
    const v = JSON.parse(fs.readFileSync(servicesFile, 'utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function recordService(kind, pid) {
  try {
    const cur = readServices();
    if (pid) cur[kind] = pid;
    else delete cur[kind];
    cur.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(servicesFile), { recursive: true });
    fs.writeFileSync(servicesFile, `${JSON.stringify(cur, null, 2)}\n`, 'utf8');
  } catch {
    /* 记录失败不影响主流程 */
  }
}
function clearServicesFile() {
  try { fs.unlinkSync(servicesFile); } catch { /* ignore */ }
}

/**
 * 停掉 data/services.json 里记录的服务。用 tasklist 校验 pid 仍是预期进程，
 * 避免 pid 被系统复用后误杀无关进程。
 */
function stopServices() {
  const info = readServices();
  const killIfMatches = (pid, expectImage) => {
    if (!Number.isInteger(pid) || pid <= 0) return;
    try {
      const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      const out = String(r.stdout || '').toLowerCase();
      if (!out.includes(expectImage.toLowerCase())) return;
      process.kill(pid);
      console.log(`[BuddyPool] 已停止 ${expectImage}（pid=${pid}）`);
    } catch {
      /* ignore */
    }
  };
  killIfMatches(info.gateway, 'node.exe');
  killIfMatches(info.backend, 'wb2api.exe');
  clearServicesFile();
}

// --stop：不读配置、不弹窗，停完服务立刻退出（窗口托盘退出时兜底清理）
if (MODE === 'stop') {
  stopServices();
  process.exit(0);
}

const configPath = path.resolve(cliArgs.configPath || process.env.WB2CLAUDE_CONFIG || path.join(ROOT, 'config.json'));
const config = loadConfig(configPath);
const { host, port } = parseListen(config.listen);
const probeHost = host === '0.0.0.0' || host === '::' || host === '::1' ? '127.0.0.1' : host;
const base = `http://${probeHost}:${port}`;
const upstreamBase = String(config.upstream?.base_url || 'http://127.0.0.1:7863');
const upstreamPort = new URL(upstreamBase).port || '7863';

/**
 * 探测 /healthz 端点，区分「进程没起来」和「进程在监听但号池暂不可服务」：
 *   up=true,  healthy=true  → HTTP 200，一切正常
 *   up=true,  healthy=false → HTTP 503，进程已监听，但号池里没有可服务账号
 *                              （典型场景：backend/auths 目录为空，或账号全部冷却/停用）
 *   up=false                → 连不上或非预期响应，视为未启动
 * 注意：不能把 503 当成「没启动」。后端 /healthz 的语义是「能否受理请求」，
 * 空号池必然返回 503；旧实现只认 200，导致启动器空等 20 秒后静默退出，
 * 表现就是双击 start.cmd 毫无反应。
 */
async function probeHealth(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
    if (r.ok) return { up: true, healthy: true, status: r.status };
    if (r.status === 503) return { up: true, healthy: false, status: r.status };
    return { up: false, healthy: false, status: r.status };
  } catch {
    return { up: false, healthy: false, status: 0 };
  }
}

const gatewayProbe = () => probeHealth(`${base}/healthz`);
const backendProbe = () => probeHealth(`http://127.0.0.1:${upstreamPort}/healthz`);

let emptyPoolWarned = false;
function warnEmptyPool() {
  if (emptyPoolWarned) return;
  emptyPoolWarned = true;
  console.log('[BuddyPool] 号池暂无可用账号（backend/auths 为空或账号均不可用），窗口照常打开，请在控制台里登录添加账号。');
}

/** 读取文件末尾若干行，用于把失败原因直接展示给用户 */
function tailFile(file, lines = 12) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-lines).join('\r\n');
  } catch {
    return '';
  }
}

/**
 * 弹原生错误框。隐藏启动没有控制台，弹窗是用户唯一能看到失败原因的途径。
 * 通过环境变量传文本，避免 PowerShell 引号/中文转义问题。
 */
function showErrorBox(title, message) {
  if (process.platform !== 'win32' || process.env.WB2CLAUDE_NO_DIALOG) return;
  try {
    const ps = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:BP_MSG, $env:BP_TITLE, 'OK', 'Error') | Out-Null";
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      env: { ...process.env, BP_TITLE: title, BP_MSG: message },
    });
  } catch {
    /* 弹窗失败不影响退出码 */
  }
}

/** 致命失败：写日志 + 弹窗 + 以约定退出码退出（避免启动器重复弹窗） */
function fatal(summary, detailFile) {
  const tail = detailFile ? tailFile(detailFile) : '';
  console.error(`[BuddyPool] ${summary}`);
  const msg = `${summary}\r\n\r\n完整日志：${launcherLog}` + (tail ? `\r\n\r\n最近输出：\r\n${tail}` : '');
  showErrorBox('BuddyPool 启动失败', msg);
  process.exit(EXIT_ALREADY_REPORTED);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let gatewayChild = null;
let backendChild = null;
// 主动退出（托盘「退出应用」/ SIGINT）时为 true：此时子进程退出属于预期，不再打印「异常退出」日志
let shuttingDown = false;

function ensureBackend() {
  if (fs.existsSync(path.join(BACKEND_DIR, 'wb2api.exe'))) return true;
  console.error(`[BuddyPool] 缺少 Go 号池后端：${BACKEND_DIR}\\wb2api.exe`);
  return false;
}

async function startBackend() {
  const existing = await backendProbe();
  if (existing.up) {
    console.log(`[BuddyPool] Go 号池后端已在运行，复用${existing.healthy ? '' : '（号池暂无可用账号）'}`);
    if (!existing.healthy) warnEmptyPool();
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
  // detached: 服务脱离启动器生命周期——启动器退出（含 --repair 修复进程退出、
  // 交接退出）后服务仍存活；托盘「退出应用」时由 killChild / --stop 显式停止。
  backendChild = spawn(path.join(BACKEND_DIR, 'wb2api.exe'), ['-config', 'config.json'], {
    cwd: BACKEND_DIR,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
    env: process.env,
  });
  backendChild.on('error', (err) => console.error(`[BuddyPool] Go 号池后端进程错误：${err.message}`));
  backendChild.on('exit', (code) => {
    if (shuttingDown) return;
    console.log(`[BuddyPool] Go 号池后端进程退出（pid=${backendChild.pid}，code=${code}），由窗口监督自动拉起`);
  });
  backendChild.unref();
  recordService('backend', backendChild.pid);
  console.log(`[BuddyPool] Go 号池后端已启动（pid=${backendChild.pid}，日志 ${logPath}）`);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    // 子进程提前退出就不用傻等满 20 秒了
    if (backendChild.exitCode !== null) {
      console.error(`[BuddyPool] Go 号池后端启动后立即退出（code=${backendChild.exitCode}），详见 ${errPath}`);
      return false;
    }
    const p = await backendProbe();
    if (p.up) {
      if (!p.healthy) warnEmptyPool();
      return true;
    }
  }
  console.error('[BuddyPool] Go 号池后端 20 秒内未监听端口');
  return false;
}

async function startGateway() {
  const existing = await gatewayProbe();
  if (existing.up) {
    console.log('[BuddyPool] Node 网关已在运行，复用');
    return true;
  }
  const dataDir = path.join(ROOT, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, 'wb2claude-client.log');
  const logFd = fs.openSync(logPath, 'a');
  gatewayChild = spawn(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), '--config', configPath], {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  });
  gatewayChild.on('error', (err) => console.error(`[BuddyPool] Node 网关进程错误：${err.message}`));
  gatewayChild.on('exit', (code) => {
    if (shuttingDown) return;
    console.log(`[BuddyPool] Node 网关进程退出（pid=${gatewayChild.pid}，code=${code}），由窗口监督自动拉起`);
  });
  gatewayChild.unref();
  recordService('gateway', gatewayChild.pid);
  console.log(`[BuddyPool] Node 网关已启动（pid=${gatewayChild.pid}，日志 ${logPath}）`);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    if (gatewayChild.exitCode !== null) {
      console.error(`[BuddyPool] Node 网关启动后立即退出（code=${gatewayChild.exitCode}），详见 ${logPath}`);
      return false;
    }
    const p = await gatewayProbe();
    if (p.up) return true;
  }
  console.error('[BuddyPool] Node 网关 20 秒内未监听端口');
  return false;
}

let shellError = '';

/**
 * 确保原生壳 tools/wbclient-shell.exe 存在。
 * 该 exe 被 .gitignore 忽略（「用户运行时自动重建」），所以这里按需调用
 * tools/build-shell.cmd 编译一次；编译失败不致命，调用方会降级到 PowerShell 壳。
 */
function ensureShellExe() {
  const exe = path.join(ROOT, 'tools', 'wbclient-shell.exe');
  // 清理上次升级/重编译留下的旧壳文件（若旧进程已退出则能删掉，删不掉就忽略）
  try { fs.unlinkSync(`${exe}.old`); } catch { /* ignore */ }
  if (fs.existsSync(exe)) return exe;
  const buildCmd = path.join(ROOT, 'tools', 'build-shell.cmd');
  if (!fs.existsSync(buildCmd)) return null;
  console.log('[BuddyPool] 未找到原生壳，尝试自动编译 tools\\wbclient-shell.exe …');
  try {
    const r = spawnSync('cmd.exe', ['/d', '/c', 'build-shell.cmd'], {
      cwd: path.join(ROOT, 'tools'),
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000,
    });
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (out) console.log(`[BuddyPool] 编译输出：\n${out}`);
    if (fs.existsSync(exe)) {
      console.log('[BuddyPool] 原生壳编译完成');
      return exe;
    }
    console.error(`[BuddyPool] 原生壳自动编译未产出 exe（code=${r.status}）`);
  } catch (err) {
    console.error(`[BuddyPool] 原生壳自动编译异常：${err.message}`);
  }
  return null;
}

function launchShell(url) {
  const exe = ensureShellExe();
  const dlls = ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'];
  if (exe && dlls.every((d) => fs.existsSync(path.join(ROOT, 'tools', d)))) {
    try {
      // 把监督所需信息传给原生壳：壳内置定时器探测 gateway/backend 的 /healthz，
      // 服务挂掉时自动调用 `node client.mjs --repair` 自愈，恢复后自动刷新页面。
      const child = spawn(
        exe,
        [
          '--url', url,
          '--node', process.execPath,
          '--client', path.join(ROOT, 'scripts', 'client.mjs'),
          '--config', configPath,
          '--gateway', `${base}/healthz`,
          '--backend', `http://127.0.0.1:${upstreamPort}/healthz`,
        ],
        {
          cwd: path.join(ROOT, 'tools'),
          detached: false,
          stdio: 'ignore',
          windowsHide: false,
        },
      );
      child.__shellKind = 'native';
      console.log(`[BuddyPool] 窗口已启动（pid=${child.pid}）：${url}`);
      return child;
    } catch (err) {
      console.error(`[BuddyPool] 启动原生壳失败：${err.message}`);
    }
  }
  // 降级方案：PowerShell + WebView2 实现的同款窗口（scripts/wbclient-shell.ps1）
  const ps1 = path.join(ROOT, 'scripts', 'wbclient-shell.ps1');
  if (fs.existsSync(ps1)) {
    console.log('[BuddyPool] 原生壳不可用，改用 PowerShell 窗口（scripts\\wbclient-shell.ps1）');
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1, '-Url', url],
        { cwd: ROOT, detached: false, stdio: 'ignore', windowsHide: true },
      );
      child.__shellKind = 'powershell';
      console.log(`[BuddyPool] 窗口已启动（pid=${child.pid}）：${url}`);
      return child;
    } catch (err) {
      shellError = `启动 PowerShell 窗口失败：${err.message}`;
      console.error(`[BuddyPool] ${shellError}`);
      return null;
    }
  }
  shellError = `原生壳不存在且无法自动编译：${path.join(ROOT, 'tools', 'wbclient-shell.exe')}\r\n请手动运行 tools\\build-shell.cmd 生成。`;
  console.error(`[BuddyPool] ${shellError}`);
  return null;
}

function killChild(child, name) {
  if (!child || child.exitCode !== null) return;
  console.log(`[BuddyPool] 关闭${name}（pid=${child.pid}）…`);
  try { child.kill(); } catch { /* ignore */ }
}

function shutdown(shell) {
  shuttingDown = true;
  killChild(shell, '窗口');
  killChild(gatewayChild, 'Node 网关');
  killChild(backendChild, 'Go 号池后端');
  // 兜底：把 --repair 补起的服务（不在本进程的子进程句柄里）也停掉，并清空记录文件
  stopServices();
  setTimeout(() => process.exit(0), 400);
}

// --repair：只确保后端与网关在跑（窗口监督在服务挂掉时调用），不启动窗口、不弹窗
if (MODE === 'repair') {
  console.log(`[BuddyPool] 自动修复：检查服务（${new Date().toLocaleString('zh-CN', { hour12: false })}）`);
  const okBackend = await startBackend();
  const okGateway = okBackend ? await startGateway() : false;
  if (!okBackend) {
    killChild(backendChild, 'Go 号池后端');
    console.error('[BuddyPool] 自动修复失败：Go 号池后端未能启动');
  } else if (!okGateway) {
    killChild(gatewayChild, 'Node 网关');
    console.error('[BuddyPool] 自动修复失败：Node 网关未能启动');
  } else {
    console.log('[BuddyPool] 自动修复完成：服务已就绪');
  }
  process.exit(okBackend && okGateway ? 0 : 1);
}

// run 模式：正常启动服务 + 窗口
if (!(await startBackend())) {
  killChild(backendChild, 'Go 号池后端');
  fatal('Go 号池后端启动失败', path.join(BACKEND_DIR, 'data', 'wb2api-live.err.log'));
}
if (!(await startGateway())) {
  killChild(gatewayChild, 'Node 网关');
  killChild(backendChild, 'Go 号池后端');
  fatal('Node 网关启动失败', path.join(ROOT, 'data', 'wb2claude-client.log'));
}

const wbKey = config.upstream?.api_key || '';
const url = `${base}/wbpanel/${wbKey ? `?key=${encodeURIComponent(wbKey)}` : ''}#accounts`;
const shell = launchShell(url);
if (!shell) {
  killChild(gatewayChild, 'Node 网关');
  killChild(backendChild, 'Go 号池后端');
  fatal(shellError || '无法打开窗口', null);
}

const shellStartedAt = Date.now();

shell.on('exit', (code) => {
  const aliveMs = Date.now() - shellStartedAt;
  // 已有 BuddyPool 窗口在运行：新壳把旧窗口切到前台后立即退出（原生壳退出码 3；
  // PowerShell 降级壳是 0 且几秒内退出）。这属于正常交接：本次补起的服务是 detached 的，
  // 会继续给旧窗口用，不能杀；旧窗口的监督会在服务再出问题时自动修复。
  const handoff = code === 3 || (shell.__shellKind === 'powershell' && code === 0 && aliveMs < 3000);
  if (handoff) {
    console.log('[BuddyPool] 已有 BuddyPool 窗口在运行，已切到前台（本次补起的服务保持运行）');
    process.exit(0);
  }
  console.log(`[BuddyPool] 窗口退出（code=${code}，存活 ${aliveMs}ms），关闭后台服务…`);
  shuttingDown = true;
  killChild(gatewayChild, 'Node 网关');
  killChild(backendChild, 'Go 号池后端');
  stopServices();
  // 窗口几秒内非 0 退出，多半是 WebView2 运行时缺失或参数异常，给个可见提示
  if (aliveMs < 3000 && code !== 0) {
    showErrorBox(
      'BuddyPool 窗口异常退出',
      `原生窗口启动后立即退出（code=${code}）。\r\n\r\n常见原因：未安装 WebView2 运行时（Microsoft Edge WebView2 Runtime）。\r\n\r\n日志：${launcherLog}`,
    );
  }
  setTimeout(() => process.exit(0), 400);
});

process.on('SIGINT', () => shutdown(shell));
process.on('SIGTERM', () => shutdown(shell));
