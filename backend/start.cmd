@echo off
rem WorkBuddy2API - Windows launcher
rem Panel: http://127.0.0.1:7863/panel/
title WorkBuddy2API
cd /d "%~dp0"
if not exist auths mkdir auths
if not exist data mkdir data
wb2api.exe -config config.json
pause
