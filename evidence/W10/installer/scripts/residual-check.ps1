# W10-B: residual process check — any my-chat.exe / node.exe / msedgewebview2.exe that belongs to the
# sandbox install (exe path or command line under D:\AgentSandbox\w10b-install). Excludes the probe itself.
$ErrorActionPreference = 'SilentlyContinue'
$p = Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -in @('my-chat.exe', 'node.exe', 'msedgewebview2.exe')) -and (
    ($_.ExecutablePath -like '*w10b-install*') -or ($_.CommandLine -like '*w10b-install*')
  )
}
if ($p) {
  @($p) | Select-Object ProcessId, Name, ExecutablePath, CommandLine | Format-List
  'RESIDUAL_COUNT=' + @($p).Count
} else {
  'NO_RESIDUAL_PROCESSES (my-chat.exe / node.exe / msedgewebview2.exe under D:\AgentSandbox\w10b-install = 0)'
  'RESIDUAL_COUNT=0'
}
