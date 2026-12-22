@echo off
rem Makes the office relay start when Windows starts, before anyone logs in: adds the scheduled task
rem "Attendance relay", which runs deploy\windows\start-relay.cmd as SYSTEM. Run it once, as administrator:
rem   right-click install-relay-task.cmd, Run as administrator      (relay in C:\attendance-relay)
rem   install-relay-task.cmd "D:\other\relay\folder"                 (relay somewhere else)
rem   install-relay-task.cmd /xml-only file.xml ["folder"]           (only write the task definition; changes nothing)
rem What it does: stops the relay started at login, removes the old Startup shortcut, adds the task, sets the
rem power plan so the computer never sleeps, starts the task and checks the relay runs.
rem The task: at startup (1 minute after, for the network), whether anyone is logged in or not; no time limit;
rem started again every 5 minutes if it is not running (a running relay is left alone).
rem Uses schtasks and Windows Script Host only, no PowerShell (it does not work on the office computer).
rem install-relay-task.ps1 does the same where PowerShell works. Undo: uninstall-relay-task.cmd.
setlocal
title Attendance relay: start with Windows
set "TASK=Attendance relay"
set "XMLONLY="
if /i "%~1"=="/xml-only" (
  set "XMLONLY=%~f2"
  shift
  shift
)
set "TARGET=C:\attendance-relay"
if not "%~1"=="" set "TARGET=%~f1"
if "%TARGET:~-1%"=="\" set "TARGET=%TARGET:~0,-1%"
set "START=%TARGET%\deploy\windows\start-relay.cmd"
if not "%TARGET:&=%"=="%TARGET%" (
  echo  The folder name "%TARGET%" contains "&", which the task cannot use. Move the relay to a folder without it.
  if not defined XMLONLY pause
  exit /b 1
)

if defined XMLONLY (
  call :writexml "%XMLONLY%"
  echo  Task definition written to %XMLONLY% ^(nothing was changed^).
  exit /b 0
)

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  This needs an administrator. Right-click install-relay-task.cmd and choose "Run as administrator".
  echo  Nothing was changed.
  echo.
  pause & exit /b 1
)
if not exist "%TARGET%\relay\relay.mjs" (
  echo.
  echo  The relay was not found in %TARGET%. If it is in another folder, run:
  echo    install-relay-task.cmd "D:\the\relay\folder"
  echo  Nothing was changed.
  echo.
  pause & exit /b 1
)
if not exist "%TARGET%\relay\.env" (
  echo.
  echo  %TARGET% has no relay\.env ^(the relay settings^), so this is not the relay computer. Nothing was changed.
  echo.
  pause & exit /b 1
)
if not exist "%START%" (
  echo.
  echo  %START% is missing. Run UPDATE-RELAY.cmd first. Nothing was changed.
  echo.
  pause & exit /b 1
)

rem The task runs as SYSTEM, which sees only the computer-wide PATH: node.exe must be on it.
set "MPATH="
for /f "tokens=2,*" %%A in ('reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul ^| findstr /i /c:"REG_"') do set "MPATH=%%B"
call set "MPATH=%MPATH%"
set "NODE="
for %%P in ("%MPATH:;=" "%") do if not defined NODE if exist "%%~P\node.exe" set "NODE=%%~P\node.exe"
if not defined NODE (
  echo.
  echo  Node.js is not installed for all users ^(node.exe is not on the computer-wide PATH^), so the relay
  echo  could not start before login. Install Node.js from nodejs.org with the normal installer, then run this again.
  echo  Nothing was changed.
  echo.
  pause & exit /b 1
)

set "TOOLS=%TARGET%\relay-tools.vbs"
if not exist "%TOOLS%" set "TOOLS=%TARGET%\deploy\windows\relay-tools.vbs"
if not exist "%TOOLS%" (
  echo  relay-tools.vbs was not found. Run UPDATE-RELAY.cmd first. Nothing was changed.
  pause & exit /b 1
)

echo.
echo  Relay folder: %TARGET%
echo  Node.js:      %NODE%
echo.
echo  1. Stopping the relay that was started at login...
cscript //nologo "%TOOLS%" stop
ping -n 4 127.0.0.1 >nul

echo  2. Removing the old "Attendance relay" Startup shortcut...
set "REMOVED=0"
for /d %%U in ("%SystemDrive%\Users\*") do if exist "%%U\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Attendance relay.lnk" (
  del "%%U\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Attendance relay.lnk" && echo     removed for %%~nxU
  set "REMOVED=1"
)
if exist "%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Attendance relay.lnk" (
  del "%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Attendance relay.lnk" && echo     removed for all users
  set "REMOVED=1"
)
if "%REMOVED%"=="0" echo     none found

echo  3. Adding the scheduled task "%TASK%"...
set "XML=%TEMP%\attendance-relay-task.xml"
call :writexml "%XML%"
schtasks /create /tn "%TASK%" /xml "%XML%" /f
if errorlevel 1 (
  del "%XML%" >nul 2>&1
  echo.
  echo  [X] The task could not be added. The relay is stopped: restart the computer, or double-click
  echo      %TARGET%\deploy\windows\start-relay-hidden.vbs, to run it as before.
  echo.
  pause & exit /b 1
)
del "%XML%" >nul 2>&1

echo  4. Setting the power plan: the computer never goes to sleep or hibernates...
powercfg /change standby-timeout-ac 0
powercfg /change standby-timeout-dc 0
powercfg /change hibernate-timeout-ac 0
powercfg /change hibernate-timeout-dc 0

echo  5. Starting the relay now ^(no window^)...
schtasks /run /tn "%TASK%" >nul
echo     Waiting 30 seconds for its first check of the reader...
ping -n 31 127.0.0.1 >nul

echo.
cscript //nologo "%TOOLS%" running
if errorlevel 1 (echo  [X] The relay is NOT running. See the last lines below.) else (echo  [OK] The relay is running, and from now on it starts with Windows.)
echo.
echo  ----- Last lines of %TARGET%\logs\relay.log -----
cscript //nologo "%TOOLS%" tail
echo  --------------------------------------------------
echo  Good signs: "Relay started: ... Reader checked every 10 s" and, after a punch, "Sent 1 new punch".
echo.
pause
exit /b 0

rem The task definition. No encoding line: schtasks reads this plain file as it is (paths must be plain letters).
:writexml
setlocal EnableDelayedExpansion
set "F=%~1"
> "!F!" (
  echo ^<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"^>
  echo   ^<RegistrationInfo^>
  echo     ^<Description^>Trade Ethiopia attendance relay: sends the punches from the office fingerprint reader to the online attendance system. Starts with Windows, also when nobody is logged in, and is started again within 5 minutes if it stops. Added by install-relay-task.^</Description^>
  echo   ^</RegistrationInfo^>
  echo   ^<Triggers^>
  echo     ^<BootTrigger^>
  echo       ^<Delay^>PT1M^</Delay^>
  echo       ^<Repetition^>^<Interval^>PT5M^</Interval^>^<StopAtDurationEnd^>false^</StopAtDurationEnd^>^</Repetition^>
  echo       ^<Enabled^>true^</Enabled^>
  echo     ^</BootTrigger^>
  echo   ^</Triggers^>
  echo   ^<Principals^>
  echo     ^<Principal id="Relay"^>^<UserId^>S-1-5-18^</UserId^>^<RunLevel^>HighestAvailable^</RunLevel^>^</Principal^>
  echo   ^</Principals^>
  echo   ^<Settings^>
  echo     ^<MultipleInstancesPolicy^>IgnoreNew^</MultipleInstancesPolicy^>
  echo     ^<DisallowStartIfOnBatteries^>false^</DisallowStartIfOnBatteries^>
  echo     ^<StopIfGoingOnBatteries^>false^</StopIfGoingOnBatteries^>
  echo     ^<AllowHardTerminate^>true^</AllowHardTerminate^>
  echo     ^<StartWhenAvailable^>true^</StartWhenAvailable^>
  echo     ^<RunOnlyIfNetworkAvailable^>false^</RunOnlyIfNetworkAvailable^>
  echo     ^<IdleSettings^>^<StopOnIdleEnd^>false^</StopOnIdleEnd^>^<RestartOnIdle^>false^</RestartOnIdle^>^</IdleSettings^>
  echo     ^<AllowStartOnDemand^>true^</AllowStartOnDemand^>
  echo     ^<Enabled^>true^</Enabled^>
  echo     ^<Hidden^>false^</Hidden^>
  echo     ^<RunOnlyIfIdle^>false^</RunOnlyIfIdle^>
  echo     ^<WakeToRun^>false^</WakeToRun^>
  echo     ^<ExecutionTimeLimit^>PT0S^</ExecutionTimeLimit^>
  echo     ^<Priority^>5^</Priority^>
  echo     ^<RestartOnFailure^>^<Interval^>PT1M^</Interval^>^<Count^>999^</Count^>^</RestartOnFailure^>
  echo   ^</Settings^>
  echo   ^<Actions Context="Relay"^>
  echo     ^<Exec^>
  echo       ^<Command^>%SystemRoot%\System32\cmd.exe^</Command^>
  echo       ^<Arguments^>/c ""!START!""^</Arguments^>
  echo       ^<WorkingDirectory^>!TARGET!^</WorkingDirectory^>
  echo     ^</Exec^>
  echo   ^</Actions^>
  echo ^</Task^>
)
endlocal & exit /b 0
