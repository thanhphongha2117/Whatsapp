@echo off
echo Dang dung Tro ly Telegram...
powershell -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*telegram-assistant.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
echo Da dung xong!
timeout /t 2 >nul
