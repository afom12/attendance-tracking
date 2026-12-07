# Stops the attendance server and the loop that restarts it. The database keeps running.
$loops = Get-CimInstance Win32_Process -Filter "name='cmd.exe'" | Where-Object { $_.CommandLine -like '*start-attendance.cmd*' -or $_.CommandLine -like '*start-relay.cmd*' }
foreach ($p in $loops) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
$nodes = Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*src/index.js*' -or $_.CommandLine -like '*relay.mjs*' }
foreach ($p in $nodes) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
"Stopped $(@($loops).Count) loop(s) and $(@($nodes).Count) server process(es)."
