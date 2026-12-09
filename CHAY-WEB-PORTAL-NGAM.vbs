Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\whatsapp1"
WshShell.Run "cmd.exe /c node web-portal.js", 0, False
