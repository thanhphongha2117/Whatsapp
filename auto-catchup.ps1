Set-Location "C:\Drive\My Drive\1.Sao Sáng Bắc Ninh\Gemini\whatsapp"
Get-Process excel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*session-bot2*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
& "C:\Program Files\nodejs\node.exe" "C:\Drive\My Drive\1.Sao Sáng Bắc Ninh\Gemini\whatsapp\catchup.js" --days=2