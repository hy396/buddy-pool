/**
 * Windows 下把 wb2claude 的 Edge --app 窗口隐藏到系统托盘。
 * 实际 Win32 调用放在 scripts/wbclient-window.ps1，Node 只负责拉起并转述结果。
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLIENT_WINDOW_TITLE = 'WorkBuddy 号池控制台';

const WINDOW_SCRIPT = fileURLToPath(new URL('../scripts/wbclient-window.ps1', import.meta.url));

function runWindowScript(action, timeoutMs = 10000) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: '当前系统不支持 Windows 托盘最小化' });
  }
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WINDOW_SCRIPT, '-Action', action, '-Title', CLIENT_WINDOW_TITLE],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, output: String(stdout || '').trim() });
          return;
        }
        if (err.code === 2 || String(stdout || '').includes('NOT_FOUND')) {
          resolve({ ok: false, error: '未找到 WorkBuddy 号池控制台窗口（可能已关闭或用的是普通浏览器标签页）' });
          return;
        }
        const detail = String(stderr || err.message || '').trim().slice(0, 300);
        resolve({ ok: false, error: `窗口最小化失败：${detail}` });
      },
    );
  });
}

export function hideClientWindow() {
  return runWindowScript('hide');
}
