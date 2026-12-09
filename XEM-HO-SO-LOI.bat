@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Dang dong bo ho so cac truong hop loi kem hinh anh...
node scripts\sync_error_gallery.js
if exist "data\ho_so_loi\DANH_SACH_LOI.html" (
  start "" "data\ho_so_loi\DANH_SACH_LOI.html"
) else (
  echo Chua tao duoc file DANH_SACH_LOI.html
  pause
)
