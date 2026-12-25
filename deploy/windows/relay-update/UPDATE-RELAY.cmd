@echo off
rem Updates the office relay to the version in this package. Run it on the office computer, from the unzipped
rem folder. The relay folder (default C:\attendance-relay) keeps its settings (relay\.env) and its place
rem (relay\state.json): only the program and its start/stop scripts are replaced. The old ones are kept in
rem <relay folder>\backup-before-update. Uses Windows Script Host only, no PowerShell.
setlocal
title Update the attendance relay
set "PKG=%~dp0"
set "TARGET=C:\attendance-relay"
if not "%~1"=="" set "TARGET=%~1"

rem Opened from inside the zip, Windows runs it from a temporary folder: refuse (the files next to it are missing).
if /i not "%PKG:\Temp\=%"=="%PKG%" goto :inzip
if /i not "%PKG:rartemp=%"=="%PKG%" goto :inzip
if not exist "%PKG%files\relay.mjs" goto :inzip
if not exist "%TARGET%\relay\.env" (
  echo.
  echo  The relay was not found in %TARGET% ^(no relay\.env there^).
  echo  If it is in another folder, run:  UPDATE-RELAY.cmd "D:\the\relay\folder"
  echo.
  pause & exit /b 1
)
if not exist "%TARGET%\server\src\devices.js" (
  echo.
  echo  %TARGET% has no server\src folder, which the relay needs. Nothing was changed.
  echo.
  pause & exit /b 1
)

rem Started at boot by the scheduled task (install-relay-task): stop and start it through the task, as administrator.
set "TASKED="
schtasks /query /tn "Attendance relay" >nul 2>&1 && set "TASKED=1"
if defined TASKED (
  net session >nul 2>&1
  if errorlevel 1 (
    echo.
    echo  The relay starts with Windows here ^(task "Attendance relay"^), so this needs an administrator.
    echo  Right-click UPDATE-RELAY.cmd and choose "Run as administrator". Nothing was changed.
    echo.
    pause & exit /b 1
  )
)

echo.
echo  1. Stopping the relay...
if defined TASKED schtasks /end /tn "Attendance relay" >nul 2>&1
cscript //nologo "%PKG%files\relay-tools.vbs" stop
ping -n 4 127.0.0.1 >nul

echo  2. Keeping the old files in %TARGET%\backup-before-update ...
if not exist "%TARGET%\backup-before-update" mkdir "%TARGET%\backup-before-update"
copy /y "%TARGET%\relay\relay.mjs" "%TARGET%\backup-before-update\" >nul
copy /y "%TARGET%\deploy\windows\start-relay.cmd" "%TARGET%\backup-before-update\" >nul
copy /y "%TARGET%\deploy\windows\start-relay-hidden.vbs" "%TARGET%\backup-before-update\" >nul
if exist "%TARGET%\relay-tools.vbs" copy /y "%TARGET%\relay-tools.vbs" "%TARGET%\backup-before-update\" >nul

echo  3. Copying the new version...
copy /y "%PKG%files\relay.mjs" "%TARGET%\relay\relay.mjs" >nul || goto failed
copy /y "%PKG%files\start-relay.cmd" "%TARGET%\deploy\windows\start-relay.cmd" >nul || goto failed
copy /y "%PKG%files\start-relay-hidden.vbs" "%TARGET%\deploy\windows\start-relay-hidden.vbs" >nul || goto failed
copy /y "%PKG%files\stop-relay.cmd" "%TARGET%\deploy\windows\stop-relay.cmd" >nul || goto failed
copy /y "%PKG%files\relay-tools.vbs" "%TARGET%\relay-tools.vbs" >nul || goto failed

echo  4. Starting the relay again (no window)...
if defined TASKED (schtasks /run /tn "Attendance relay" >nul) else (wscript "%TARGET%\deploy\windows\start-relay-hidden.vbs")
echo     Waiting 30 seconds for its first check of the reader...
ping -n 31 127.0.0.1 >nul

echo.
cscript //nologo "%TARGET%\relay-tools.vbs" running
if errorlevel 1 (echo  [X] The relay is NOT running. See the last lines below.) else (echo  [OK] The relay is running.)
echo.
echo  ----- Last lines of logs\relay.log -----
cscript //nologo "%TARGET%\relay-tools.vbs" tail
echo  ----------------------------------------
echo  Good signs: "Relay started (version 2026-12-25 ...): ... Reader checked every 10 s" and, after a punch, "Sent 1 new punch".
echo.
pause
exit /b 0

:inzip
echo.
echo  This is running from inside the zip file. Right-click relay-update.zip, choose "Extract All...",
echo  open the extracted folder and double-click UPDATE-RELAY.cmd there.
echo.
pause
exit /b 1

:failed
echo.
echo  A file could not be copied. The old version is in %TARGET%\backup-before-update.
echo  Starting the relay again as it was...
if defined TASKED (schtasks /run /tn "Attendance relay" >nul) else (wscript "%TARGET%\deploy\windows\start-relay-hidden.vbs")
pause
exit /b 1
