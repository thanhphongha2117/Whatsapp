@echo off
chcp 65001 >nul
cd /d "%~dp0"
title CAI DAT TU DONG DANG NHAP VA KHOA MAN HINH

echo ==============================================================================
echo       THIẾT LẬP TỰ ĐỘNG BẬT MÁY - TỰ ĐỘNG ĐĂNG NHẬP - TỰ ĐỘNG KHÓA MÀN HÌNH
echo ==============================================================================
echo.
echo Khi mất điện rồi có điện trở lại:
echo   1. Máy tính tự bật nguồn (cấu hình trong BIOS).
echo   2. Windows tự động đăng nhập vào tài khoản (Auto-Logon).
echo   3. Hệ thống tự động khóa màn hình ngay sau 5 giây (LockWorkStation).
echo      -> Người xung quanh chỉ nhìn thấy màn hình khóa, không xem hay chạm vào được.
echo      -> Các tác vụ Task Scheduler và Puppeteer vẫn chạy bình thường bên dưới!
echo.
echo ==============================================================================
echo [BƯỚC 1/3] CÀI ĐẶT TỰ ĐỘNG KHÓA MÀN HÌNH SAU KHI ĐĂNG NHẬP
echo ==============================================================================

set "STARTUP_BAT=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TuDongKhoaManHinh.bat"
(
  echo @echo off
  echo :: Tu dong khoa man hinh sau khi dang nhap de nguoi ngoai khong nhin thay
  echo timeout /t 5 /nobreak ^>nul
  echo rundll32.exe user32.dll,LockWorkStation
) > "%STARTUP_BAT%"

echo [OK] Đã kích hoạt file tự khóa màn hình tại:
echo      "%STARTUP_BAT%"
echo.

echo ==============================================================================
echo [BƯỚC 2/3] CẤU HÌNH TỰ ĐỘNG ĐĂNG NHẬP WINDOWS (AUTO-LOGON)
echo ==============================================================================
echo Tài khoản Windows hiện tại: %USERNAME% (Máy: %USERDOMAIN%)
echo.
echo Bạn muốn cấu hình Auto-Logon theo cách nào?
echo   [1] Tự động cấu hình qua Registry (Yêu cầu nhập mật khẩu Windows)
echo   [2] Mở công cụ Netplwiz của Windows (Trực quan, chính thống của Microsoft)
echo   [3] Bỏ qua bước này nếu máy đã cài Auto-Logon rồi
echo.
set /p CHOICE="Nhập lựa chọn của bạn (1, 2 hoặc 3): "

if "%CHOICE%"=="1" (
  echo.
  echo Vui lòng nhập mật khẩu tài khoản Windows "%USERNAME%" (nếu không có mật khẩu, nhấn Enter):
  set /p USER_PASS=""
  powershell -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -Command \"Set-ItemProperty -Path ''HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'' -Name ''AutoAdminLogon'' -Value ''1''; Set-ItemProperty -Path ''HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'' -Name ''DefaultUserName'' -Value ''%USERNAME%''; Set-ItemProperty -Path ''HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'' -Name ''DefaultDomainName'' -Value ''%USERDOMAIN%''; Set-ItemProperty -Path ''HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'' -Name ''DefaultPassword'' -Value ''%USER_PASS%''; Write-Host ''Da cau hinh Auto-Logon thanh cong!'' -ForegroundColor Green; Start-Sleep 2\"'"
)

if "%CHOICE%"=="2" (
  echo.
  echo Đang mở công cụ Netplwiz...
  echo HƯỚNG DẪN:
  echo   - Bỏ tích ô "Users must enter a user name and password to use this computer".
  echo   - Nhấn Apply (Áp dụng).
  echo   - Nhập mật khẩu tài khoản Windows hiện tại và nhấn OK.
  start netplwiz
)

echo.
echo ==============================================================================
echo [BƯỚC 3/3] HƯỚNG DẪN CÀI ĐẶT BIOS ĐỂ MÁY TỰ BẬT KHI CÓ ĐIỆN LẠI
echo ==============================================================================
echo Để máy tính tự bật lên sau khi mất điện:
echo   1. Khởi động lại máy tính, nhấn phím F2 hoặc Del (hoặc F12) để vào BIOS / UEFI.
echo   2. Tìm mục: "Power Management" hoặc "Advanced" -> "APM Configuration".
echo   3. Tìm dòng: "Restore on AC/Power Loss" hoặc "AC Back" hoặc "State After G3".
echo   4. Đổi giá trị từ "Power Off" thành "Power On" (hoặc "Always On").
echo   5. Nhấn F10 để lưu và khởi động lại.
echo.
echo ==============================================================================
echo HOÀN TẤT THIẾT LẬP!
echo ==============================================================================
pause
