@echo off
rem Runs the office relay (reader -> cloud). Used instead of start-attendance.cmd once the system is on Vercel.
rem Restarts the relay if it stops. Log: logs\relay.log. Settings: relay\.env
setlocal
set "ROOT=%~dp0..\.."
set "LOGS=%ROOT%\logs"
if not exist "%LOGS%" mkdir "%LOGS%"
cd /d "%ROOT%"
rem No settings file = this computer is not the relay (for example a development laptop). Stop, do not retry.
if not exist "relay\.env" (
  echo [%date% %time%] No relay\.env here, so the relay does not run on this computer. >> "%LOGS%\relay.log"
  exit /b 1
)
:loop
echo [%date% %time%] Starting the relay >> "%LOGS%\relay.log"
node --env-file=relay/.env relay/relay.mjs >> "%LOGS%\relay.log" 2>&1
echo [%date% %time%] The relay stopped (exit code %errorlevel%). Starting again in 30 seconds. >> "%LOGS%\relay.log"
ping -n 31 127.0.0.1 >nul
goto loop
