param(
  [Parameter(Mandatory = $true)][string]$NodeBin
)

$Root = Split-Path -Parent $PSScriptRoot
$client = Join-Path $Root 'scripts\client.mjs'
$log = Join-Path $Root 'data\launcher.log'

if (-not (Test-Path $client)) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show("缺少文件：`r`n$client`r`n`r`n请克隆完整仓库。", 'BuddyPool 启动失败', 'OK', 'Error') | Out-Null
  exit 1
}

# 不重定向 stdout/stderr：client.mjs 自己写 data\launcher.log
$p = Start-Process -FilePath $NodeBin -ArgumentList @("`"$client`"") -WorkingDirectory $Root -WindowStyle Hidden -PassThru
if (-not $p) { exit 1 }

# 3 秒后仍在运行 = 启动成功，启动器转入后台继续工作
if (-not $p.WaitForExit(3000)) { exit 0 }

# 3 秒内退出但退出码为 0 属正常：例如已有 BuddyPool 窗口在运行，
# 本次启动只是把旧窗口切到前台后正常退出，不能当成失败弹窗。
$code = $p.ExitCode
if ($null -eq $code) { $code = -1 }
if ($code -eq 0) { exit 0 }
# 退出码 10：client.mjs 自己已经弹过错误框了，这里不再重复弹
if ($code -eq 10) { exit 10 }

$tail = ''
if (Test-Path $log) {
  # 日志由 Node 以 UTF-8 写入；PowerShell 5.1 默认按 ANSI 读会乱码，必须显式指定 UTF8
  $tail = (Get-Content $log -Tail 12 -Encoding UTF8 -ErrorAction SilentlyContinue) -join "`r`n"
}
$msg = "BuddyPool 后台启动器在 3 秒内退出了（退出码 $code），窗口没有打开。`r`n`r`n" +
       "常见原因：`r`n" +
       "- Node.js 版本低于 20`r`n" +
       "- config.json 或 backend\config.json 缺失 / 格式错误`r`n" +
       "- backend\wb2api.exe 被杀毒软件拦截`r`n" +
       "- 端口 7863 或 8787 被其他程序占用`r`n`r`n" +
       "data\launcher.log 最后几行：`r`n$tail"
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show($msg, 'BuddyPool 启动失败', 'OK', 'Error') | Out-Null
