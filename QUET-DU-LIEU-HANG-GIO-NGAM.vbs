Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\whatsapp1"
WshShell.Run "cmd.exe /c C:\whatsapp1\QUET-DU-LIEU-HANG-GIO.bat", 0, True
