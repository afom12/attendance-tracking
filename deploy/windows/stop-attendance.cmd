@echo off
rem Stops the attendance server (and the loop that restarts it). The database keeps running.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-attendance.ps1"
echo Start it again with start-hidden.vbs (or log off and on).
