Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\whatsapp1"
WshShell.Run "cmd.exe /c C:\whatsapp1\cloudflared.exe tunnel --url http://localhost:3000 >> logs\cloudflared.log 2>&1", 0, False
