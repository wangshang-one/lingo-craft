param([Parameter(Mandatory = $true)][int]$RootProcessId)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

# Read only this test-owned process tree. Do not hide or close any user windows.
$processes = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CreationDate)
$created = @{}
foreach ($process in $processes) { $created[[int]$process.ProcessId] = $process.CreationDate }
$ownedIds = New-Object 'System.Collections.Generic.HashSet[int]'
[void]$ownedIds.Add($RootProcessId)
do {
  $previousCount = $ownedIds.Count
  foreach ($candidate in $processes) {
    $parent = [int]$candidate.ParentProcessId
    # Windows reuses process ids: an unrelated older process whose original parent
    # exited can point at a reused id. A real child never starts before its parent.
    if ($ownedIds.Contains($parent) -and $candidate.CreationDate -ge $created[$parent]) {
      [void]$ownedIds.Add([int]$candidate.ProcessId)
    }
  }
} while ($ownedIds.Count -gt $previousCount)

$result = @(foreach ($candidate in $processes) {
  if (!$ownedIds.Contains([int]$candidate.ProcessId)) { continue }
  $running = Get-Process -Id $candidate.ProcessId -ErrorAction SilentlyContinue
  if (!$running) { continue }
  [PSCustomObject]@{
    pid = $candidate.ProcessId
    name = $candidate.Name
    visibleWindow = $running.MainWindowHandle -ne [IntPtr]::Zero
    title = $running.MainWindowTitle
  }
})
ConvertTo-Json -InputObject $result -Compress
