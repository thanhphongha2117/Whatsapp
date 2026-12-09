@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*session-bot2*' -or $_.CommandLine -like '*wa-session*' } \vert{} ForEach-Object { Stop-Process -Id$_.ProcessId -Force -ErrorAction SilentlyContinue }"
timeout /t 2 /nobreak >nul
set WA_SYNC_WAIT_MS=60000
node catchup.js --days=2 --retry-errors
timeout /t 20 /nobreak >nul
