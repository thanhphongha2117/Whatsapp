$Host.UI.RawUI.WindowTitle = 'Dung bot'
Set-Location $PSScriptRoot

Write-Host "=========================================="
Write-Host "  DUNG BOT WhatsApp Waste Tracker"
Write-Host "=========================================="
Write-Host ""

$projectDir = $PSScriptRoot

# Tim node.exe cua bot
$botProcs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
        $_.CommandLine -match 'index\.js' -and $_.CommandLine -match [regex]::Escape($projectDir)
    }

if (-not $botProcs) {
    Write-Host "[BOT] Khong dang chay - khong can dung." -ForegroundColor Yellow
} else {
    foreach ($p in $botProcs) {
        Write-Host "Dung node.exe PID $($p.ProcessId)..." -ForegroundColor Cyan
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 2
}

# Cleanup chrome.exe con cua puppeteer (rare nhung de cho chac)
$chromeProcs = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match [regex]::Escape("session-bot2") }
if ($chromeProcs) {
    foreach ($p in $chromeProcs) {
        Write-Host "Dung chrome.exe (puppeteer) PID $($p.ProcessId)..." -ForegroundColor Cyan
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host "Da dung. Bay gio co the chay '2-CHAY-LIEN-TUC.bat' lai." -ForegroundColor Green
Write-Host ""
Read-Host "Enter de dong"
