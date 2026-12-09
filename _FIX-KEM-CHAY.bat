@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*session-bot2*' -or $_.CommandLine -like '*wa-session*' } \vert{} ForEach-Object { Stop-Process -Id$_.ProcessId -Force -ErrorAction SilentlyContinue }"
timeout /t 2 /nobreak >nul
node catchup.js --days=1 --retry-errors
timeout /t 15 /nobreak >nul
