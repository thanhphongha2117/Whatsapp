@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Cai dat Windows Task Scheduler (08:10 & 14:10)

echo ======================================================================
echo   CÀI ĐẶT TỰ ĐỘNG HÓA TASK SCHEDULER TRÊN WINDOWS (2 CA/NGÀY)
echo ======================================================================
echo.
echo Lịch chạy tự động (Lùi 10 phút so với chương trình cũ):
echo   • Ca sáng : Chạy lúc 08:10 (Tính số liệu từ 8h hôm trước đến 8h hôm nay)
echo   • Ca chiều: Chạy lúc 14:10 (Tính số liệu từ 8h sáng nay đến 14h chiều nay)
echo.

node register-tasks.js

echo.
echo ======================================================================
echo Bạn có thể gõ "taskschd.msc" trong hộp thoại Run (Win+R) để xem chi tiết.
echo ======================================================================
pause
