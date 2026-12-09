@echo off
cd /d "%~dp0"
title Buoc 1: Cai dat thu vien Node.js

echo ===========================================================
echo   BUOC 1: DANG CAI DAT THU VIEN (CHO KHOANG 1-2 PHUT)...
echo ===========================================================
echo.

call npm install

echo.
echo ===========================================================
echo   CAI DAT XONG THU VIEN!
echo   Cua so Notepad se mo file .env ngay bay gio.
echo   Ban hay kiem tra dong dau tien: GOOGLE_API_KEY=...
echo   Dan ma API Key cua ban (bat dau bang AIza...) vao do,
echo   sau do bam Ctrl + S de luu lai va dong Notepad!
echo ===========================================================
echo.
notepad ".env"

echo.
echo Hoan tat! Bay gio ban hay bam dup vao file: 2-KET-NOI-WHATSAPP.bat
pause