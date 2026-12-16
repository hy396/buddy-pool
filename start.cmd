@echo off
setlocal
cd /d "%~dp0"

rem Resolve Node.js executable without assuming the developer's machine paths.
set "NODE_BIN="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_BIN set "NODE_BIN=%%i"
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_BIN if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "NODE_BIN=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"

if not defined NODE_BIN (
  powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('[BuddyPool] Node.js not found.' + [Environment]::NewLine + 'Install Node.js 20+ from https://nodejs.org/ then run start.cmd again.','BuddyPool startup error','OK','Error') | Out-Null"
  exit /b 1
)
if not exist "%~dp0scripts\client.mjs" (
  powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('[BuddyPool] Missing scripts\client.mjs.' + [Environment]::NewLine + 'Clone the full repository.','BuddyPool startup error','OK','Error') | Out-Null"
  exit /b 1
)

powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\launch-hidden.ps1" -NodeBin "%NODE_BIN%"
endlocal
