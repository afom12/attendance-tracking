<#
Makes the office relay start when Windows starts, before anyone logs in: adds the scheduled task
"Attendance relay", which runs deploy\windows\start-relay.cmd as SYSTEM. Run it once, as administrator:

  powershell -ExecutionPolicy Bypass -File install-relay-task.ps1 [-RelayFolder C:\attendance-relay]
  powershell -ExecutionPolicy Bypass -File install-relay-task.ps1 -XmlOnly task.xml   (only write the task definition)

Same as install-relay-task.cmd, for computers where PowerShell works (it does not on the office computer:
use the .cmd there). What it does: stops the relay started at login, removes the old Startup shortcut, adds
the task, sets the power plan so the computer never sleeps, starts the task and checks the relay runs.
The task: at startup (1 minute after, for the network), whether anyone is logged in or not; no time limit;
started again every 5 minutes if it is not running (a running relay is left alone). Undo: uninstall-relay-task.ps1.
#>
param(
  [string]$RelayFolder = 'C:\attendance-relay',
  [string]$XmlOnly
)
$ErrorActionPreference = 'Stop'
$TaskName = 'Attendance relay'
$RelayFolder = [IO.Path]::GetFullPath($RelayFolder).TrimEnd('\')
$start = Join-Path $RelayFolder 'deploy\windows\start-relay.cmd'
function Stop-Here($message) { Write-Host "`n  $message`n  Nothing was changed.`n"; exit 1 }

# The task definition: the same as install-relay-task.cmd writes.
function Get-TaskXml {
  $esc = { param($s) [Security.SecurityElement]::Escape($s) }
  $cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
@"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Trade Ethiopia attendance relay: sends the punches from the office fingerprint reader to the online attendance system. Starts with Windows, also when nobody is logged in, and is started again within 5 minutes if it stops. Added by install-relay-task.</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Delay>PT1M</Delay>
      <Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <Enabled>true</Enabled>
    </BootTrigger>
  </Triggers>
  <Principals>
    <Principal id="Relay"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Relay">
    <Exec>
      <Command>$(& $esc $cmd)</Command>
      <Arguments>/c ""$(& $esc $start)""</Arguments>
      <WorkingDirectory>$(& $esc $RelayFolder)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
}

if ($XmlOnly) {
  Set-Content -Path $XmlOnly -Value (Get-TaskXml) -Encoding Unicode
  Write-Host "  Task definition written to $XmlOnly (nothing was changed)."
  exit 0
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Stop-Here 'This needs an administrator: open PowerShell with "Run as administrator" and run this again.' }
if (-not (Test-Path (Join-Path $RelayFolder 'relay\relay.mjs'))) { Stop-Here "The relay was not found in $RelayFolder. Use -RelayFolder 'D:\the\relay\folder'." }
if (-not (Test-Path (Join-Path $RelayFolder 'relay\.env'))) { Stop-Here "$RelayFolder has no relay\.env (the relay settings), so this is not the relay computer." }
if (-not (Test-Path $start)) { Stop-Here "$start is missing. Run UPDATE-RELAY.cmd first." }
# The task runs as SYSTEM, which sees only the computer-wide PATH: node.exe must be on it.
$node = [Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' | Where-Object { $_ } |
  ForEach-Object { Join-Path ([Environment]::ExpandEnvironmentVariables($_)) 'node.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $node) { Stop-Here 'Node.js is not installed for all users (node.exe is not on the computer-wide PATH). Install it from nodejs.org with the normal installer.' }
$tools = @((Join-Path $RelayFolder 'relay-tools.vbs'), (Join-Path $RelayFolder 'deploy\windows\relay-tools.vbs')) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $tools) { Stop-Here 'relay-tools.vbs was not found. Run UPDATE-RELAY.cmd first.' }

Write-Host "`n  Relay folder: $RelayFolder`n  Node.js:      $node`n"
Write-Host '  1. Stopping the relay that was started at login...'
& cscript //nologo $tools stop
Start-Sleep -Seconds 3

Write-Host '  2. Removing the old "Attendance relay" Startup shortcut...'
$links = @(Get-ChildItem "$env:SystemDrive\Users\*\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Attendance relay.lnk" -ErrorAction SilentlyContinue) +
         @(Get-Item "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp\Attendance relay.lnk" -ErrorAction SilentlyContinue)
if ($links.Count) { foreach ($l in $links) { Remove-Item $l.FullName; Write-Host "     removed $($l.FullName)" } } else { Write-Host '     none found' }

Write-Host "  3. Adding the scheduled task ""$TaskName""..."
try { Register-ScheduledTask -TaskName $TaskName -Xml (Get-TaskXml) -Force | Out-Null }
catch {
  Write-Host "`n  [X] The task could not be added: $($_.Exception.Message)"
  Write-Host "      The relay is stopped: restart the computer, or double-click $RelayFolder\deploy\windows\start-relay-hidden.vbs, to run it as before.`n"
  exit 1
}

Write-Host '  4. Setting the power plan: the computer never goes to sleep or hibernates...'
foreach ($p in 'standby-timeout-ac', 'standby-timeout-dc', 'hibernate-timeout-ac', 'hibernate-timeout-dc') { & powercfg /change $p 0 }

Write-Host '  5. Starting the relay now (no window)...'
Start-ScheduledTask -TaskName $TaskName
Write-Host '     Waiting 30 seconds for its first check of the reader...'
Start-Sleep -Seconds 30
& cscript //nologo $tools running
if ($LASTEXITCODE -eq 0) { Write-Host "`n  [OK] The relay is running, and from now on it starts with Windows." } else { Write-Host "`n  [X] The relay is NOT running. See the last lines below." }
Write-Host "`n  ----- Last lines of $RelayFolder\logs\relay.log -----"
& cscript //nologo $tools tail
Write-Host '  --------------------------------------------------'
Write-Host '  Good signs: "Relay started: ... Reader checked every 10 s" and, after a punch, "Sent 1 new punch".'
