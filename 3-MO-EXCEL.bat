@echo off
cd /d "%~dp0"
if exist "%USERPROFILE%\Desktop\Theo_doi_nuoc_thai_ve.xlsx" (
  start "" "%USERPROFILE%\Desktop\Theo_doi_nuoc_thai_ve.xlsx"
  exit
)
if exist "data\Theo_doi_nuoc_thai_ve.xlsx" (
  start "" "data\Theo_doi_nuoc_thai_ve.xlsx"
  exit
)
echo File Excel Theo_doi_nuoc_thai_ve.xlsx chua ton tai!
pause
