@echo off
rem Undoes install-relay-task: removes the scheduled task "Attendance relay" and stops the relay it started.
rem On the relay computer it then goes back to the old way: the Startup shortcut for the person running this,
rem and the relay started again now in their session (it then runs only while someone is logged in).
rem Run as administrator:  right-click uninstall-relay-task.cmd, Run as administrator
rem                         uninstall-relay-task.cmd "D:\other\relay\folder"   (relay somewhere else)
rem The power plan is left as it is. Uses schtasks and Windows Script Host only, no PowerShell.
setlocal
title Attendance relay: stop starting with Windows
set "TASK=Attendance relay"
set "TARGET=C:\attendance-relay"
if not "%~1"=="" set "TARGET=%~f1"
if "%TARGET:~-1%"=="\" set "TARGET=%TARGET:~0,-1%"
set "TOOLS=%TARGET%\relay-tools.vbs"
if not exist "%TOOLS%" set "TOOLS=%TARGET%\deploy\windows\relay-tools.vbs"

echo.
schtasks /query /tn "%TASK%" >nul 2>&1
if errorlevel 1 (
  echo  1. There is no scheduled task "%TASK%" on this computer.
) else (
  echo  1. Removing the scheduled task "%TASK%"...
  schtasks /end /tn "%TASK%" >nul 2>&1
  schtasks /delete /tn "%TASK%" /f
  if errorlevel 1 (
    echo.
    echo  [X] The task could not be removed. Right-click uninstall-relay-task.cmd and choose "Run as administrator".
    echo.
    pause & exit /b 1
  )
)

if not exist "%TOOLS%" (
  echo  2. No relay in %TARGET%: nothing to stop or start.
  echo.
  pause & exit /b 0
)
echo  2. Stopping the relay...
cscript //nologo "%TOOLS%" stop
ping -n 4 127.0.0.1 >nul

if not exist "%TARGET%\relay\.env" (
  echo  3. %TARGET% has no relay\.env, so this is not the relay computer: the relay is not started again.
  echo.
  pause & exit /b 0
)
echo  3. Starting the relay at login again ^(Startup shortcut for %USERNAME%^) and starting it now...
cscript //nologo "%TOOLS%" shortcut
wscript "%TARGET%\deploy\windows\start-relay-hidden.vbs"
ping -n 6 127.0.0.1 >nul
cscript //nologo "%TOOLS%" running
if errorlevel 1 (echo  [X] The relay is NOT running. See %TARGET%\logs\relay.log.) else (echo  [OK] The relay is running. It starts again when %USERNAME% logs in, not before.)
echo.
pause
exit /b 0
