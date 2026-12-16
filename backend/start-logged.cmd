@echo off
rem WorkBuddy2API launcher with stdout/stderr redirected to data\ for live diagnosis.
rem Use this instead of the original start.cmd if you want effort/degrade logs persisted.
setlocal
cd /d "%~dp0"
if not exist auths mkdir auths
if not exist data mkdir data
title WorkBuddy2API (logged)
echo [%date% %time%] WorkBuddy2API starting with logs >> data\wb2api-launcher.log
wb2api.exe -config config.json >> data\wb2api-live.log 2>> data\wb2api-live.err.log
pause
endlocal
