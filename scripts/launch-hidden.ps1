param(
  [Parameter(Mandatory = $true)][string]$NodeBin
)

$Root = Split-Path -Parent $PSScriptRoot
$client = Join-Path $Root 'scripts\client.mjs'
$log = Join-Path $Root 'data\launcher.log'

if (-not (Test-Path $client)) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show("Missing file:`r`n$client`r`n`r`nPlease clone the full repository.", 'BuddyPool startup error', 'OK', 'Error') | Out-Null
  exit 1
}

# No stdout/stderr redirection: client.mjs writes its own launcher.log.
$p = Start-Process -FilePath $NodeBin -ArgumentList @("`"$client`"") -WorkingDirectory $Root -WindowStyle Hidden -PassThru

if (-not $p.WaitForExit(3000)) { exit 0 }

$tail = ''
if (Test-Path $log) {
  $tail = (Get-Content $log -Tail 12 -ErrorAction SilentlyContinue) -join "`r`n"
}
$msg = "BuddyPool started, but the background launcher exited within 3 seconds (code $($p.ExitCode)).`r`n`r`n" +
       "Common causes:`r`n" +
       "- Node.js is older than 20`r`n" +
       "- backend/config.json or config.json is missing / invalid`r`n" +
       "- backend/wb2api.exe is blocked by antivirus`r`n" +
       "- port 7863 or 8787 is already used by another app`r`n`r`n" +
       "Last lines of data\launcher.log:`r`n$tail"
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show($msg, 'BuddyPool startup error', 'OK', 'Error') | Out-Null
