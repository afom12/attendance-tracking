' Runs start-attendance.cmd with no window, so the server keeps running in the background.
' The shortcut in this user's Startup folder points here.
Set shell = CreateObject("WScript.Shell")
folder = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
shell.Run "cmd /c """ & folder & "start-attendance.cmd""", 0, False
