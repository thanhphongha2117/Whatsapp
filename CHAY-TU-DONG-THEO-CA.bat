@echo off
cd /d "%~dp0"

if not exist logs mkdir logs
set LOG_FILE=logs\chay_tu_dong.log

echo ====================================================================== >> "%LOG_FILE%" 2>&1
echo [START] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
echo [1/2] Quet tin nhan WhatsApp va cap nhat Excel... >> "%LOG_FILE%" 2>&1
node index.js --days=2 >> "%LOG_FILE%" 2>&1

if %ERRORLEVEL% EQU 2 (
    echo [WARNING] Google Gemini API het han muc >> "%LOG_FILE%" 2>&1
    goto finish
)

echo [2/2] Tao va gui bao cao WhatsApp... >> "%LOG_FILE%" 2>&1
node report.js >> "%LOG_FILE%" 2>&1

:finish
echo [FINISH] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
echo ====================================================================== >> "%LOG_FILE%" 2>&1
