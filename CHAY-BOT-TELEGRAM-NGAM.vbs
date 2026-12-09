Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\whatsapp1"
WshShell.Run "cmd.exe /c node C:\whatsapp1\ensure-telegram-bot.js", 0, True
