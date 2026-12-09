@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Buoc 2: Quet chung tu va ghi vao Excel

echo ======================================================================
echo   BƯỚC 2: QUÉT TIN NHẮN CHỨNG TỪ & TRÍCH XUẤT VÀO EXCEL
echo ======================================================================
echo.
echo Đang kiểm tra đóng ứng dụng Excel nếu đang mở file...
taskkill /F /IM excel.exe >nul 2>&1
timeout /t 1 /nobreak >nul

node index.js --days=5

echo.
echo ======================================================================
echo   HOÀN TẤT! File dữ liệu đã được cập nhật vào thư mục data/
echo ======================================================================
pause
