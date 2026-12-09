@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Kiem tra toan bo he thong

echo ======================================================================
echo   KIỂM TRA CHỨC NĂNG & ĐỘ CHÍNH XÁC CÁC MODULE (UNIT TESTS)
echo ======================================================================
echo.

node test.js

echo.
echo ======================================================================
echo   XEM THỬ NỘI DUNG BÁO CÁO (DRY-RUN - KHÔNG GỬI TIN NHẮN)
echo ======================================================================
echo.

node report.js --dry-run

echo.
pause
