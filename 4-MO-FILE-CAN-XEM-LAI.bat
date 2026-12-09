@echo off
cd /d "%~dp0"
if exist "data\can_xem_lai_2.xlsx" (
  start "" "data\can_xem_lai_2.xlsx"
) else (
  echo Hien chua co chung tu nao bi mo can xem lai.
  pause
)
