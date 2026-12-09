@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Buoc 1: Dang nhap WhatsApp Web lan dau

echo ======================================================================
echo   BƯỚC 1: ĐĂNG NHẬP WHATSAPP WEB LẦN ĐẦU & LƯU PHIÊN
echo ======================================================================
echo.
echo Cửa sổ Google Chrome sẽ mở ra trang web.whatsapp.com.
echo Bạn hãy mở điện thoại, vào WhatsApp -^> Thiết bị liên kết -^> Quét mã QR.
echo.
echo Sau khi quét xong thành công, bạn chỉ cần làm 1 lần duy nhất!
echo Các lần sau hệ thống sẽ tự động đăng nhập.
echo ======================================================================
echo.

node setup.js

echo.
pause
