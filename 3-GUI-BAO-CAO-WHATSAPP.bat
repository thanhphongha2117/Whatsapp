@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Buoc 3: Gui bao cao nuoc thai vao WhatsApp

echo ======================================================================
echo   BƯỚC 3: TÍNH TOÁN BÁO CÁO THEO CA & GỬI VÀO NHÓM WHATSAPP
echo ======================================================================
echo.

node report.js

echo.
echo ======================================================================
echo   HOÀN TẤT GỬI BÁO CÁO!
echo ======================================================================
pause
