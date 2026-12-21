@echo off
rem Stops the office relay (the start-relay.cmd loop first, then node relay.mjs). Start it again with
rem start-relay-hidden.vbs, or log off and on. Uses Windows Script Host only, no PowerShell.
rem relay-tools.vbs is next to this file (project folder) or in the relay folder (office kit).
setlocal
set "TOOLS=%~dp0relay-tools.vbs"
if not exist "%TOOLS%" set "TOOLS=%~dp0..\..\relay-tools.vbs"
if not exist "%TOOLS%" (
  echo relay-tools.vbs was not found, so the relay could not be stopped. Restart the computer instead.
  exit /b 1
)
cscript //nologo "%TOOLS%" stop
cscript //nologo "%TOOLS%" running
if errorlevel 1 (echo The relay is stopped.) else (echo The relay is still running. Try again, or restart the computer.)
