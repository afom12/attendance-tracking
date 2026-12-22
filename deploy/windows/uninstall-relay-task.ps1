<#
Undoes install-relay-task: removes the scheduled task "Attendance relay" and stops the relay it started.
On the relay computer it then goes back to the old way: the Startup shortcut for the person running this,
and the relay started again now in their session (it then runs only while someone is logged in).
Run as administrator:
  powershell -ExecutionPolicy Bypass -File uninstall-relay-task.ps1 [-RelayFolder C:\attendance-relay]
Same as uninstall-relay-task.cmd, for computers where PowerShell works. The power plan is left as it is.
#>
param([string]$RelayFolder = 'C:\attendance-relay')
$TaskName = 'Attendance relay'
$RelayFolder = [IO.Path]::GetFullPath($RelayFolder).TrimEnd('\')

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Write-Host "`n  1. Removing the scheduled task ""$TaskName""..."
  try {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
  } catch {
    Write-Host "`n  [X] The task could not be removed: $($_.Exception.Message)`n      Open PowerShell with ""Run as administrator"" and run this again.`n"
    exit 1
  }
} else { Write-Host "`n  1. There is no scheduled task ""$TaskName"" on this computer." }

$tools = @((Join-Path $RelayFolder 'relay-tools.vbs'), (Join-Path $RelayFolder 'deploy\windows\relay-tools.vbs')) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $tools) { Write-Host "  2. No relay in ${RelayFolder}: nothing to stop or start.`n"; exit 0 }
Write-Host '  2. Stopping the relay...'
& cscript //nologo $tools stop
Start-Sleep -Seconds 3

if (-not (Test-Path (Join-Path $RelayFolder 'relay\.env'))) {
  Write-Host "  3. $RelayFolder has no relay\.env, so this is not the relay computer: the relay is not started again.`n"; exit 0
}
Write-Host "  3. Starting the relay at login again (Startup shortcut for $env:USERNAME) and starting it now..."
& cscript //nologo $tools shortcut
& wscript (Join-Path $RelayFolder 'deploy\windows\start-relay-hidden.vbs')
Start-Sleep -Seconds 5
& cscript //nologo $tools running
if ($LASTEXITCODE -eq 0) { Write-Host "  [OK] The relay is running. It starts again when $env:USERNAME logs in, not before.`n" }
else { Write-Host "  [X] The relay is NOT running. See $RelayFolder\logs\relay.log.`n" }
