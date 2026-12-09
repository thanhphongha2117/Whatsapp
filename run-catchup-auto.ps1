# run-catchup-auto.ps1 - Chạy tự động qua Windows Task Scheduler
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = 'WhatsApp Tracker - Auto Catchup'
Set-Location $PSScriptRoot

$logFile   = Join-Path $PSScriptRoot 'data\catchup-auto.log'
$errorFile = Join-Path $PSScriptRoot 'data\LAST_ERROR.txt'
$flagFile  = Join-Path $PSScriptRoot 'data\NEEDS_REPROCESS.flag'
$now       = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'

$dataDir = Split-Path $logFile -Parent
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null }

# Kill các tiến trình chromium bị treo đang giữ session-bot2 hoặc wa-session trước khi chạy
try {
    $killed = 0
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.CommandLine -like "*session-bot2*" -or $_.CommandLine -like "*wa-session*")
    } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        $killed++
    }
    if ($killed -gt 0) {
        Add-Content -Path $logFile -Value "" -Encoding UTF8
        Add-Content -Path $logFile -Value "[Pre-run] Đã đóng $killed tiến trình Chromium cũ bị kẹt." -Encoding UTF8
        Start-Sleep -Seconds 2
    }
} catch { }

$useReprocess = Test-Path $flagFile
if ($useReprocess) {
    $reprocessDays = 3
    try {
        $firstLine = (Get-Content $flagFile -ErrorAction Stop -TotalCount 1).Trim()
        $parsed = 0
        if ([int]::TryParse($firstLine, [ref]$parsed) -and $parsed -gt 0 -and $parsed -le 60) {
            $reprocessDays = $parsed
        }
    } catch { }
    $catchupArgs = @("--days=$reprocessDays", '--reprocess')
    $modeLabel = "REPROCESS days=$reprocessDays (có cờ NEEDS_REPROCESS)"
} else {
    $catchupArgs = @('--days=1', '--retry-errors')
    $modeLabel = 'Bình thường (--days=1 --retry-errors)'
}

Add-Content -Path $logFile -Value "" -Encoding UTF8
Add-Content -Path $logFile -Value "==============================================" -Encoding UTF8
Add-Content -Path $logFile -Value "== Catchup tự động - $now ==" -Encoding UTF8
Add-Content -Path $logFile -Value "== Chế độ: $modeLabel ==" -Encoding UTF8
Add-Content -Path $logFile -Value "==============================================" -Encoding UTF8

try {
    if (-not (Test-Path "$PSScriptRoot\node_modules")) {
        throw 'Chưa cài đặt node_modules. Hãy bấm đúp chạy file 1-CAI-DAT-LAN-DAU.bat trước.'
    }

    $output = & node "$PSScriptRoot\catchup.js" @catchupArgs 2>&1
    $exitCode = $LASTEXITCODE
    Add-Content -Path $logFile -Value ($output -join "`n") -Encoding UTF8

    if ($exitCode -ne 0) {
        throw "catchup.js kết thúc với mã lỗi $exitCode"
    }

    Add-Content -Path $logFile -Value "=== Hoàn tất OK lúc $(Get-Date -Format 'HH:mm:ss') ===" -Encoding UTF8

    if (Test-Path $errorFile) { Remove-Item $errorFile -Force }
    if ($useReprocess -and (Test-Path $flagFile)) {
        Remove-Item $flagFile -Force
        Add-Content -Path $logFile -Value "=== Đã xóa cờ NEEDS_REPROCESS ===" -Encoding UTF8
    }

} catch {
    $errMsg = $_.Exception.Message
    Add-Content -Path $logFile -Value "*** LỖI: $errMsg ***" -Encoding UTF8

    @"
Thời gian gặp lỗi: $now
Chế độ: $modeLabel

Chi tiết:
$errMsg

Xem file log đầy đủ: data\catchup-auto.log
"@ | Set-Content $errorFile -Encoding UTF8

    try {
        Add-Type -AssemblyName PresentationFramework
        $popMsg = "Catchup tự động gặp lỗi lúc $now`n`n$errMsg`n`nXem data\catchup-auto.log để biết chi tiết."
        [System.Windows.MessageBox]::Show($popMsg, 'WhatsApp Tracker - LỖI', 'OK', 'Error') | Out-Null
    } catch { }

    exit 1
}

exit 0
