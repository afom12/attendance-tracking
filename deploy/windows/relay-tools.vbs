' Helper for the office relay (setup, check, stop, update). Uses only Windows Script Host, no PowerShell,
' because PowerShell does not work on the office computer.
'   cscript //nologo relay-tools.vbs shortcut   add "Attendance relay" to this user's Startup folder
'   cscript //nologo relay-tools.vbs running    exit 0 if a relay is running, 1 if not
'   cscript //nologo relay-tools.vbs stop       stop any relay already running (for example one started from a temporary folder)
'   cscript //nologo relay-tools.vbs tail       show the last lines of logs\relay.log
Option Explicit
Dim fso, sh, root, action
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
' This file may sit in the relay folder itself or in its deploy\windows folder: use the folder with relay\relay.mjs.
If Not fso.FileExists(root & "\relay\relay.mjs") Then root = fso.GetParentFolderName(fso.GetParentFolderName(root))
If WScript.Arguments.Count = 0 Then WScript.Quit 2
action = LCase(WScript.Arguments(0))

Select Case action
  Case "shortcut"
    Dim lnk
    Set lnk = sh.CreateShortcut(sh.SpecialFolders("Startup") & "\Attendance relay.lnk")
    lnk.TargetPath = root & "\deploy\windows\start-relay-hidden.vbs"
    lnk.WorkingDirectory = root
    lnk.Save
    WScript.Quit 0
  Case "running"
    If CountRelays() > 0 Then WScript.Quit 0 Else WScript.Quit 1
  Case "stop"
    StopRelays
    WScript.Quit 0
  Case "tail"
    ShowTail root & "\logs\relay.log", 8
    WScript.Quit 0
End Select
WScript.Quit 2

' The relay is a cmd.exe loop (start-relay.cmd) that keeps node.exe (relay.mjs) running.
Function Matching(name, pattern)
  Dim list, p, found
  Set found = CreateObject("Scripting.Dictionary")
  Set list = GetObject("winmgmts:\\.\root\cimv2").ExecQuery("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='" & name & "'")
  For Each p In list
    If InStr(1, "" & p.CommandLine, pattern, vbTextCompare) > 0 Then found.Add p.ProcessId, p
  Next
  Set Matching = found
End Function

Function CountRelays()
  CountRelays = Matching("node.exe", "relay.mjs").Count + Matching("cmd.exe", "start-relay.cmd").Count
End Function

Sub StopRelays()
  Dim p
  ' The loops first, so they do not start node again.
  For Each p In Matching("cmd.exe", "start-relay.cmd").Items : p.Terminate : Next
  For Each p In Matching("node.exe", "relay.mjs").Items : p.Terminate : Next
End Sub

Sub ShowTail(path, n)
  If Not fso.FileExists(path) Then WScript.Echo "  No log yet." : Exit Sub
  Dim lines, i, first
  lines = Split(Replace(fso.OpenTextFile(path, 1).ReadAll, vbCr, ""), vbLf)
  first = UBound(lines) - n
  If first < 0 Then first = 0
  For i = first To UBound(lines)
    If Len(lines(i)) > 0 Then WScript.Echo "  " & lines(i)
  Next
End Sub
