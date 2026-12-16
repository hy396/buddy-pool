param(
  [Parameter(Mandatory = $true)][string]$NodeBin
)

$Root = Split-Path -Parent $PSScriptRoot
$client = Join-Path $Root 'scripts\client.mjs'

# No stdout/stderr redirection: client.mjs and its children write their own log files.
# Redirecting here would keep this wrapper alive and is not needed.
$p = Start-Process -FilePath $NodeBin -ArgumentList @("`"$client`"") -WorkingDirectory $Root -WindowStyle Hidden -PassThru

if (-not $p.WaitForExit(3000)) { exit 0 }

# Early exit: show a visible error with whatever logs exist.
$log = Join-Path $Root 'data\launcher.log'
$body = Get-Content $log -Raw -ErrorAction SilentlyContinue
$msg = "[BuddyPool] launcher exited early (code $($p.ExitCode)).`r`n`r`n$body`r`n`r`nCheck data\launcher.log, backend\data\, and tools\wbclient-shell.exe.WebView2\."
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show($msg, 'BuddyPool startup error', 'OK', 'Error') | Out-Null
