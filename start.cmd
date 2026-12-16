@echo off
setlocal
cd /d "%~dp0"

rem BuddyPool launcher entry.
rem Node lookup order:
rem   1) portable Node downloaded by a previous run (tools\runtime\node)
rem   2) any node on PATH whose major version is high enough
rem   3) common installer locations
rem   4) auto-download official portable LTS Node (no admin required)
set "MIN_NODE_MAJOR=20"
set "NODE_BIN="

if exist "%~dp0tools\runtime\node\node.exe" call :try_node "%~dp0tools\runtime\node\node.exe"

if not defined NODE_BIN for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_BIN call :try_node "%%i"

if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" call :try_node "%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%ProgramFiles(x86)%\nodejs\node.exe" call :try_node "%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" call :try_node "%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_BIN (
  echo [BuddyPool] Node.js 20+ not found, downloading portable Node.js ...
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0scripts\ensure-node.ps1" -TargetDir "%~dp0tools\runtime\node" -MinMajor %MIN_NODE_MAJOR%
  if exist "%~dp0tools\runtime\node\node.exe" call :try_node "%~dp0tools\runtime\node\node.exe"
)

if not defined NODE_BIN (
  powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('[BuddyPool] Node.js 20+ not found and automatic download failed.' + [Environment]::NewLine + 'Install Node.js 20+ from https://nodejs.org/ then run start.cmd again.','BuddyPool startup error','OK','Error') | Out-Null"
  exit /b 1
)
if not exist "%~dp0scripts\client.mjs" (
  powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('[BuddyPool] Missing scripts\client.mjs.' + [Environment]::NewLine + 'Clone the full repository.','BuddyPool startup error','OK','Error') | Out-Null"
  exit /b 1
)

powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\launch-hidden.ps1" -NodeBin "%NODE_BIN%"
endlocal
goto :eof

rem Accept %1 as the Node executable only if its major version >= MIN_NODE_MAJOR.
:try_node
setlocal
set "CAND=%~1"
if not exist "%CAND%" goto :eof
set "MAJ="
for /f "tokens=1 delims=v." %%a in ('""%CAND%" -v" 2^>nul') do if not defined MAJ set "MAJ=%%a"
if not defined MAJ goto :eof
set "MAJ_NUM="
set /a "MAJ_NUM=MAJ" 2>nul
if not "%MAJ_NUM%"=="%MAJ%" goto :eof
if %MAJ% GEQ %MIN_NODE_MAJOR% (
  endlocal & set "NODE_BIN=%CAND%"
)
goto :eof
