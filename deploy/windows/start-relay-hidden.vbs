' Runs start-relay.cmd with no window (the office relay for the Vercel setup).
Set shell = CreateObject("WScript.Shell")
folder = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
shell.Run "cmd /c """ & folder & "start-relay.cmd""", 0, False
