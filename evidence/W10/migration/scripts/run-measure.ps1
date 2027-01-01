param(
  [Parameter(Mandatory=$true)][string]$Exe,
  [Parameter(Mandatory=$true)][string]$OutFile,
  [Parameter(Mandatory=$true)][string]$ErrFile,
  [Parameter(Mandatory=$true)][string]$EnvFile,
  [Parameter(Mandatory=$true)][string]$WorkDir
)
# W10-C perf helper: runs the Rust harness `all` once and reports wall-clock + peak working set
# of the harness process AND of its process tree (harness + node.exe migrate child), sampled every ~150 ms.
$envPairs = Get-Content -LiteralPath $EnvFile
foreach ($l in $envPairs) {
  $i = $l.IndexOf('=')
  if ($i -gt 0) { [Environment]::SetEnvironmentVariable($l.Substring(0, $i), $l.Substring($i + 1), 'Process') }
}
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath $Exe -ArgumentList 'w4_harness_entry','--nocapture','--test-threads=1' -PassThru -NoNewWindow -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile -WorkingDirectory $WorkDir
$peakTree = [int64]0
$peakHarness = [int64]0
$samples = 0
while (-not $p.HasExited) {
  try {
    $procs = @(Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id) OR ParentProcessId=$($p.Id)" -ErrorAction SilentlyContinue)
    $hws = [int64]0
    $sum = [int64]0
    foreach ($q in $procs) {
      $ws = [int64]$q.WorkingSetSize
      $sum += $ws
      if ($q.ProcessId -eq $p.Id) { $hws = $ws }
    }
    if ($hws -gt $peakHarness) { $peakHarness = $hws }
    if ($sum -gt $peakTree) { $peakTree = $sum }
    $samples++
  } catch {}
  Start-Sleep -Milliseconds 100
}
$p.WaitForExit()
$sw.Stop()
$exitCode = $p.ExitCode
$peakAfter = [int64]$p.PeakWorkingSet64
Write-Output ("WALL_MS=" + $sw.ElapsedMilliseconds)
Write-Output ("PEAK_HARNESS_SAMPLED_BYTES=" + $peakHarness)
Write-Output ("PEAK_HARNESS_AFTER_BYTES=" + $peakAfter)
Write-Output ("PEAK_TREE_SAMPLED_BYTES=" + $peakTree)
Write-Output ("SAMPLES=" + $samples)
Write-Output ("HARNESS_EXIT=" + $exitCode)
