@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Buoc 2: Ket noi WhatsApp va Lay du lieu

echo ===========================================================
echo   DANG KET NOI WHATSAPP VA CAP NHAT VAO BANG EXCEL...
echo ===========================================================
echo.

powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*session-bot2*' -or $_.CommandLine -like '*wa-session*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
timeout /t 2 /nobreak >nul

node catchup.js --days=2 --retry-errors

echo.
echo ===========================================================
echo   HOAN TAT! Bam dup vao 3-MO-EXCEL.bat de xem ket qua.
echo ===========================================================
pause