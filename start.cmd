@echo off
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"
if not defined WB2CLAUDE_NODE set "WB2CLAUDE_NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "WB2CLAUDE_NODE=C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
)
powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "$p = Start-Process -FilePath '%WB2CLAUDE_NODE%' -ArgumentList @('\"%ROOT%scripts\\client.mjs\"') -WorkingDirectory '%ROOT%' -WindowStyle Hidden -PassThru; exit 0"
endlocal
