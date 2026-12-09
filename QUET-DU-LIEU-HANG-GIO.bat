@echo off
cd /d "C:\whatsapp1"

if not exist logs mkdir logs
set LOG_FILE=logs\quet_hang_gio.log

echo ====================================================================== >> "%LOG_FILE%" 2>&1
echo [START HOURLY SCAN] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
node ensure-telegram-bot.js >> "%LOG_FILE%" 2>&1
node index.js --days=2 >> "%LOG_FILE%" 2>&1

echo [FINISH HOURLY SCAN] %DATE% %TIME% >> "%LOG_FILE%" 2>&1
echo ====================================================================== >> "%LOG_FILE%" 2>&1
