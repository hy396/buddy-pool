param(
  [ValidateSet('hide', 'show', 'close')]
  [string]$Action = 'hide',
  [string]$Title = ''
)

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Wb2cWindow {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr FindByTitle(string title) {
    IntPtr first = IntPtr.Zero, visible = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString() == title) {
        if (first == IntPtr.Zero) first = h;
        if (IsWindowVisible(h)) { visible = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return visible != IntPtr.Zero ? visible : first;
  }
}
"@

if (-not $Title) { Write-Output 'NOT_FOUND'; exit 2 }

$hwnd = [Wb2cWindow]::FindByTitle($Title)
if ($hwnd -eq [IntPtr]::Zero) {
  # Fall back to an exact MainWindowTitle match for Edge windows whose title is
  # exposed only through the process object.
  $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq $Title -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { $hwnd = [IntPtr]$p.MainWindowHandle }
}
if ($hwnd -eq [IntPtr]::Zero) { Write-Output 'NOT_FOUND'; exit 2 }

if ($Action -eq 'hide') {
  [Wb2cWindow]::ShowWindow($hwnd, 0) | Out-Null
  if ([Wb2cWindow]::IsWindowVisible($hwnd)) { Write-Output 'FAILED'; exit 3 }
  Write-Output 'HIDDEN'
  exit 0
}

if ($Action -eq 'close') {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Wb2cPost { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l); }
"@
  [Wb2cPost]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  Write-Output 'CLOSED'
  exit 0
}

# ShowWindow(5) doesn't reliably reveal a window hidden with ShowWindow(0).
# SW_RESTORE(9) restores both hidden and minimized windows.
[Wb2cWindow]::ShowWindow($hwnd, 9) | Out-Null
Start-Sleep -Milliseconds 120
$rect = New-Object Wb2cWindow+RECT
[Wb2cWindow]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
# If the window is off-screen, drag it back to a visible position.
if ($rect.Left -ge 1900 -or $rect.Top -lt -1 -or $rect.Left -lt -1) {
  [Wb2cWindow]::MoveWindow($hwnd, 100, 60, $w, $h, $true) | Out-Null
}
[Wb2cWindow]::SetForegroundWindow($hwnd) | Out-Null
Write-Output ('SHOWN visible=' + [Wb2cWindow]::IsWindowVisible($hwnd))
exit 0
