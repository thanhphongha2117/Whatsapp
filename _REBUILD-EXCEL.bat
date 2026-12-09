@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "data\chat_thai_nguy_hai_2.xlsx" del /f /q "data\chat_thai_nguy_hai_2.xlsx"
node catchup.js --no-fetch --reprocess --days=30
pause
