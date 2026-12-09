@echo off
cd /d "C:\whatsapp1"

if not exist logs mkdir logs
set LOG_FILE=logs\bao_cao_telegram.log

echo ====================================================================== >> "%LOG_FILE%" 2>&1
echo [START TELEGRAM REPORT] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
node send-telegram-report.js >> "%LOG_FILE%" 2>&1
echo [FINISH TELEGRAM REPORT] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
echo ====================================================================== >> "%LOG_FILE%" 2>&1
