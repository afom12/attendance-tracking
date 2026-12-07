@echo off
rem Starts the attendance system on this office computer: the database first, then the server.
rem The Startup-folder shortcut runs it (through start-hidden.vbs) each time this user logs on.
rem If the server stops for any reason it is started again after 10 seconds. Logs go to the logs folder.
setlocal
set "ROOT=%~dp0..\.."
set "PGBIN=C:\Program Files\PostgreSQL\18\bin"
set "PGDATA=C:\Program Files\PostgreSQL\18\data"
set "LOGS=%ROOT%\logs"
if not exist "%LOGS%" mkdir "%LOGS%"

rem The attendance database (PostgreSQL 18, port 5433) is not a Windows service, so start it here.
"%PGBIN%\pg_ctl.exe" status -D "%PGDATA%" >nul 2>&1
if errorlevel 1 "%PGBIN%\pg_ctl.exe" start -D "%PGDATA%" -l "%LOGS%\postgres.log" -w >> "%LOGS%\server.log" 2>&1

rem Production mode: refuses weak settings and turns on the production checks. The rest comes from server\.env.
set "NODE_ENV=production"
cd /d "%ROOT%\server"
:loop
echo [%date% %time%] Starting the attendance server >> "%LOGS%\server.log"
node --env-file=.env src/index.js >> "%LOGS%\server.log" 2>&1
echo [%date% %time%] The server stopped (exit code %errorlevel%). Starting again in 10 seconds. >> "%LOGS%\server.log"
ping -n 11 127.0.0.1 >nul
goto loop
