@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "BATPATH=%~dp05-TAC-VU-TU-DONG.bat"
for %%T in (WhatsAppTracker2_7h WhatsAppTracker2_8h WhatsAppTracker2_9h WhatsAppTracker2_10h WhatsAppTracker2_11h WhatsAppTracker2_12h WhatsAppTracker2_13h WhatsAppTracker2_14h WhatsAppTracker2_15h WhatsAppTracker2_16h WhatsAppTracker2_17h WhatsAppTracker2_18h WhatsAppTracker2_19h) do (
    schtasks /query /tn "%%T" >nul 2>&1
    if not errorlevel 1 schtasks /delete /tn "%%T" /f >nul 2>&1
)
schtasks /create /tn "WhatsAppTracker2_9h"  /tr "\"%BATPATH%\"" /sc daily /st 09:00 /f
schtasks /create /tn "WhatsAppTracker2_11h" /tr "\"%BATPATH%\"" /sc daily /st 11:00 /f
schtasks /create /tn "WhatsAppTracker2_13h" /tr "\"%BATPATH%\"" /sc daily /st 13:00 /f
schtasks /create /tn "WhatsAppTracker2_15h" /tr "\"%BATPATH%\"" /sc daily /st 15:00 /f
schtasks /create /tn "WhatsAppTracker2_17h" /tr "\"%BATPATH%\"" /sc daily /st 17:00 /f
schtasks /create /tn "WhatsAppTracker2_19h" /tr "\"%BATPATH%\"" /sc daily /st 19:00 /f
echo.
echo === DA CAI DAT LICH CHAY TU DONG (9h, 11h, 13h, 15h, 17h, 19h) ===
pause
