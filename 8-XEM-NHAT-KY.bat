@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -Command "Get-Content 'data\catchup-auto.log' -Tail 100 -Encoding UTF8 -ErrorAction SilentlyContinue"
pause
