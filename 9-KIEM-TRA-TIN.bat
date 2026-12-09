@echo off
chcp 65001 >nul
cd /d "%~dp0"
node kiem-tra-tin.js --hours=48
pause
