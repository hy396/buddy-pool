param(
  [string]$Title = '',
  [string]$Url = ''
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Wb2cTrayWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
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

if (-not $Title) { exit 0 }

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\Wb2cClientTray', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

$script:hwnd = [IntPtr]::Zero
for ($i = 0; $i -lt 80; $i++) {
  $h = [Wb2cTrayWin]::FindByTitle($Title)
  if ($h -ne [IntPtr]::Zero) { $script:hwnd = $h; break }
  Start-Sleep -Milliseconds 500
}
if ($script:hwnd -eq [IntPtr]::Zero) { exit 0 }

function Show-TargetWindow {
  if ($script:hwnd -eq [IntPtr]::Zero) { return }
  [Wb2cTrayWin]::ShowWindow($script:hwnd, 5) | Out-Null
  [Wb2cTrayWin]::SetForegroundWindow($script:hwnd) | Out-Null
}

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = [System.Drawing.SystemIcons]::Application
$notify.Text = 'WorkBuddy 号池'
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$showItem = New-Object System.Windows.Forms.ToolStripMenuItem('显示 WorkBuddy 号池')
$showItem.Add_Click({ Show-TargetWindow })
$hideItem = New-Object System.Windows.Forms.ToolStripMenuItem('最小化到系统托盘')
$hideItem.Add_Click({ [Wb2cTrayWin]::ShowWindow($script:hwnd, 0) | Out-Null })
$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem('退出托盘图标')
$exitItem.Add_Click({
  $notify.Visible = $false
  $notify.Dispose()
  [System.Windows.Forms.Application]::Exit()
})
[void]$menu.Items.Add($showItem)
[void]$menu.Items.Add($hideItem)
[void]$menu.Items.Add($exitItem)
$notify.ContextMenuStrip = $menu
$notify.Add_MouseDoubleClick({ Show-TargetWindow })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.Add_Tick({
  if ([Wb2cTrayWin]::IsWindow($script:hwnd)) { return }
  $h = [Wb2cTrayWin]::FindByTitle($Title)
  if ($h -ne [IntPtr]::Zero) {
    $script:hwnd = $h
    return
  }
  $timer.Stop()
  $notify.Visible = $false
  $notify.Dispose()
  [System.Windows.Forms.Application]::Exit()
})
$timer.Start()

try {
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Stop()
  $notify.Visible = $false
  $notify.Dispose()
}
