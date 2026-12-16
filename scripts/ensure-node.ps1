# 自动下载 Node.js 便携版（免管理员、不改系统 PATH、删目录即卸载）。
# 由 start.cmd 在本机找不到 Node 20+ 时调用，装到 <项目>\tools\runtime\node\。
param(
  [Parameter(Mandatory = $true)][string]$TargetDir,
  [int]$MinMajor = 20,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # 关掉进度条，Invoke-WebRequest 提速
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

# 国内镜像优先，官方源兜底
$sources = @(
  'https://npmmirror.com/mirrors/node',
  'https://nodejs.org/dist'
)

function Test-NodeExe([string]$exe) {
  if (-not (Test-Path $exe)) { return $false }
  try {
    $v = & $exe -v 2>$null
    if ($v -match '^v(\d+)\.') { return ([int]$Matches[1] -ge $MinMajor) }
  } catch { }
  return $false
}

$nodeExe = Join-Path $TargetDir 'node.exe'
if (Test-NodeExe $nodeExe) {
  Write-Output "[ensure-node] 已有可用便携版 Node：$nodeExe"
  exit 0
}

# 告知用户正在下载（6 秒后自动关闭，不打断流程）；-Quiet 用于无人值守/测试
if (-not $Quiet) {
  try {
    $ws = New-Object -ComObject WScript.Shell
    $null = $ws.Popup("BuddyPool 首次启动：未检测到 Node.js 20+，正在自动下载官方 LTS 便携版（约 30MB），请稍候…", 6, 'BuddyPool', 64)
  } catch { }
}

$tmp = Join-Path $env:TEMP ('buddy-pool-node-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

try {
  # 1) 从版本索引里挑最新 LTS
  $version = $null
  $base = $null
  foreach ($cand in $sources) {
    try {
      $idx = Invoke-WebRequest -Uri "$cand/index.json" -UseBasicParsing -TimeoutSec 30
      $list = $idx.Content | ConvertFrom-Json
      $lts = $list | Where-Object { $_.lts } | Sort-Object { [version]$_.version.TrimStart('v') } -Descending | Select-Object -First 1
      if (-not $lts) { continue }
      $version = [string]$lts.version
      $base = $cand
      break
    } catch { }
  }
  if (-not $version) { throw '无法获取 Node.js 版本列表（网络不可用？）' }

  $zipName = "node-$version-win-x64.zip"
  $zipUrl = "$base/$version/$zipName"
  $zipPath = Join-Path $tmp $zipName
  Write-Output "[ensure-node] 下载 $zipUrl"
  Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 600

  # 2) SHA256 校验（拿不到校验文件时跳过，不阻断）
  $sums = $null
  try {
    $sums = (Invoke-WebRequest -Uri "$base/$version/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 30).Content
  } catch {
    Write-Output "[ensure-node] 未能下载校验文件，跳过 SHA256：$($_.Exception.Message)"
  }
  if ($sums) {
    $line = ($sums -split "`n") | Where-Object { $_ -match [regex]::Escape($zipName) } | Select-Object -First 1
    if ($line) {
      $expected = ($line.Trim() -split '\s+')[0].ToLower()
      $actual = (Get-FileHash $zipPath -Algorithm SHA256).Hash.ToLower()
      if ($expected -ne $actual) { throw "SHA256 校验失败（期望 $expected，实际 $actual）" }
      Write-Output '[ensure-node] SHA256 校验通过'
    }
  }

  # 3) 解压并安装到目标目录
  # 用 .NET 的 ZipFile 而不是 Expand-Archive：后者会刷大量进度条输出且慢得多
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $extractDir = Join-Path $tmp 'extract'
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractDir)
  $extracted = Join-Path $extractDir "node-$version-win-x64"
  if (-not (Test-Path (Join-Path $extracted 'node.exe'))) { throw '解压后未找到 node.exe' }

  $parent = Split-Path -Parent $TargetDir
  if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  if (Test-Path $TargetDir) { Remove-Item -Recurse -Force $TargetDir -ErrorAction SilentlyContinue }
  New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
  Copy-Item -Path (Join-Path $extracted '*') -Destination $TargetDir -Recurse -Force

  if (-not (Test-NodeExe (Join-Path $TargetDir 'node.exe'))) { throw '安装后的 node.exe 无法运行' }
  Write-Output "[ensure-node] 便携版 Node 已就绪：$TargetDir（$version）"
  exit 0
} catch {
  Write-Output "[ensure-node] 自动下载失败：$($_.Exception.Message)"
  exit 1
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
