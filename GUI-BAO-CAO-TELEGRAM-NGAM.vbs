Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\whatsapp1"
WshShell.Run "cmd.exe /c C:\whatsapp1\GUI-BAO-CAO-TELEGRAM.bat", 0, True
