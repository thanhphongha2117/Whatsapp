@echo off
chcp 65001 >nul
cd /d "%~dp0"
taskkill /F /IM excel.exe >nul 2>&1
node index.js --days=5
