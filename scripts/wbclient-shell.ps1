param(
  [string]$Url = 'http://127.0.0.1:8787/wbpanel/',
  [string]$Title = 'WorkBuddy 号池控制台'
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$dllDir = Join-Path $PSScriptRoot '..\tools\wv2'
Add-Type -Path (Join-Path $dllDir 'Microsoft.Web.WebView2.Core.dll')
Add-Type -Path (Join-Path $dllDir 'Microsoft.Web.WebView2.WinForms.dll')

# 单实例
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\Wb2cAppShell', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.StartPosition = 'CenterScreen'
$form.WindowState = 'Normal'
$form.Size = New-Object System.Drawing.Size(1400, 960)
$form.MinimumSize = New-Object System.Drawing.Size(900, 600)
$form.BackColor = [System.Drawing.Color]::White

$web = New-Object Microsoft.Web.WebView2.WinForms.WebView2
$web.Dock = 'Fill'
$form.Controls.Add($web)

# 托盘
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = [System.Drawing.SystemIcons]::Application
$notify.Text = $Title
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$showItem = New-Object System.Windows.Forms.ToolStripMenuItem('显示 WorkBuddy 号池')
$showItem.Add_Click({ $form.Show(); $form.WindowState = 'Normal'; $form.Activate() })
$hideItem = New-Object System.Windows.Forms.ToolStripMenuItem('最小化到系统托盘')
$hideItem.Add_Click({ $form.Hide() })
$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem('退出应用')
$exitItem.Add_Click({ $script:reallyExit = $true; $notify.Visible = $false; $form.Close() })
[void]$menu.Items.Add($showItem)
[void]$menu.Items.Add($hideItem)
[void]$menu.Items.Add($exitItem)
$notify.ContextMenuStrip = $menu
$notify.Add_MouseDoubleClick({ $form.Show(); $form.WindowState = 'Normal'; $form.Activate() })

$script:reallyExit = $false
$form.Add_FormClosing({
  param($s, $e)
  if (-not $script:reallyExit) {
    # X / Alt+F4 → hide to tray instead of closing
    $e.Cancel = $true
    $form.Hide()
    $notify.ShowBalloonTip(2000, $Title, '已最小化到系统托盘，双击托盘图标恢复', [System.Windows.Forms.ToolTipIcon]::Info)
  }
})

# WebView2 user data folder: keep separate so it doesn't clash with Edge app window
$userData = Join-Path $env:LOCALAPPDATA 'Wb2cAppShellWebView'
$envResult = $web.EnsureCoreWebView2Async($null)

$form.Add_Shown({
  try {
    $web.CoreWebView2.Navigate($Url)
  } catch {
    [System.Windows.Forms.MessageBox]::Show("WebView2 初始化失败：`n$($_.Exception.Message)", $Title)
  }
})

try {
  [System.Windows.Forms.Application]::Run($form)
} finally {
  $notify.Visible = $false
  $notify.Dispose()
}
