#requires -Version 7
# Tries a packed release in Windows Sandbox (docs/architecture/release.md, decision 9).
#
#   pwsh -NoProfile -File scripts/trial/host.ps1 -Folder <folder>
#
# <folder>\in\release holds the setup, the package and latest.json of the release, <folder>\in\lower
# Lingo-Craft-Setup-0.0.1.exe, whose feed is http://127.0.0.1:47831/releases, and
# <folder>\in\previous the setup of the newest public release. This script puts its own
# neighbours into <folder>\in, makes <folder>\out and ends with 0 only when all three ways have passed
# for these very files. It starts nothing of <folder>\in on this computer, copies nothing of it, and
# writes only in <folder>.
param(
  [Parameter(Mandatory)][string]$Folder,
  [int]$Minutes = 20
)
$ErrorActionPreference = 'Stop'
$scripts = 'inside.ps1', 'tools.ps1', 'fixtures.ps1', 'feed.ps1', 'pages.js'
$guid = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'

function Get-Digest([string]$file) { (Get-FileHash -LiteralPath $file -Algorithm SHA512).Hash.ToLowerInvariant() }

function Get-OnlyFile([string]$place, [string]$pattern) {
  $found = @(Get-ChildItem -LiteralPath $place -File | Where-Object Name -CMatch $pattern)
  if ($found.Count -ne 1) { throw "There must be one file $pattern in ${place}; there are $($found.Count)" }
  $found[0]
}

# One JSON object; a list with one object is none.
function Read-JsonObject([string]$file) {
  $said = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -NoEnumerate
  if ($said -isnot [System.Management.Automation.PSCustomObject]) { throw "$file is not one JSON object" }
  $said
}

# The value under exactly this name and of exactly this type. PowerShell itself takes a name in any
# case, looks into the members of a list, and turns a text into a number to compare the two.
function Get-Value($object, [string]$name, [type]$type) {
  $found = @($object.PSObject.Properties | Where-Object Name -CEQ $name)
  if ($found.Count -ne 1 -or $found[0].Value -isnot $type) { throw "There is no $name of the type $($type.Name)" }
  $found[0].Value
}

# The three files of the release, which must name one version and fit together.
function Get-Release {
  $place = Join-Path $Folder 'in\release'
  $number = '([0-9]+\.[0-9]+\.[0-9]+)'
  $setup = Get-OnlyFile $place "^Lingo-Craft-Setup-$number\.exe$"
  $version = [regex]::Match($setup.Name, $number).Value
  $package = Get-OnlyFile $place '^Lingo-Craft-[0-9].*\.zip$'
  $list = Get-OnlyFile $place '^latest\.json$'
  $lower = Get-OnlyFile (Join-Path $Folder 'in\lower') '(?i)\.exe$'
  if ($lower.Name -cne 'Lingo-Craft-Setup-0.0.1.exe') { throw "The setup $($lower.Name) is not that of the lower version 0.0.1" }
  $previous = Get-OnlyFile (Join-Path $Folder 'in\previous') '(?i)\.exe$'
  $named = [regex]::Match($previous.Name, "^Lingo-Craft-Setup-$number\.exe$")
  if (-not $named.Success -or [version]$named.Groups[1].Value -ge [version]$version) {
    throw "The setup $($previous.Name) is not that of a release before $version"
  }
  $said = Read-JsonObject $list.FullName
  $release = [ordered]@{
    version  = $version
    setup    = Get-Digest $setup.FullName
    package  = Get-Digest $package.FullName
    list     = Get-Digest $list.FullName
    previous = Get-Digest $previous.FullName
  }
  if ($package.Name -cne "Lingo-Craft-$version.zip") { throw "The package $($package.Name) is not of version $version" }
  if ((Get-Value $said 'version' ([string])) -cne $version -or
    (Get-Value $said 'size' ([long])) -ne $package.Length -or
    (Get-Value $said 'sha512' ([string])) -cne $release.package) {
    throw "latest.json does not name version $version with the size and SHA-512 of the package"
  }
  $release
}

function Get-RunningSandboxes {
  $said = & wsb list --raw | Out-String
  if ($LASTEXITCODE) { throw "Windows Sandbox does not say what runs (exit code $LASTEXITCODE): $said" }
  @([regex]::Matches($said, $guid) | ForEach-Object Value | Sort-Object -Unique)
}

function Get-Configuration {
  $shares = foreach ($share in @(@('in', 'true'), @('out', 'false'))) {
    $path = [Security.SecurityElement]::Escape((Join-Path $Folder $share[0]))
    "<MappedFolder><HostFolder>$path</HostFolder><SandboxFolder>C:\$($share[0])</SandboxFolder><ReadOnly>$($share[1])</ReadOnly></MappedFolder>"
  }
  '<Configuration><VGpu>Disable</VGpu><Networking>Disable</Networking>' +
  '<ClipboardRedirection>Disable</ClipboardRedirection><AudioInput>Disable</AudioInput>' +
  '<VideoInput>Disable</VideoInput><PrinterRedirection>Disable</PrinterRedirection>' +
  "<MemoryInMB>4096</MemoryInMB><MappedFolders>$(-join $shares)</MappedFolders></Configuration>"
}

function Start-Sandbox {
  $said = & wsb start --raw -c (Get-Configuration) | Out-String
  $id = [regex]::Match($said, $guid).Value
  if (-not $id) {
    throw "Windows Sandbox gave no id (exit code $LASTEXITCODE), so this script ends none; see wsb list. It said: $said"
  }
  $id
}

# True when it has ended. The sandbox of nobody else is touched.
function Stop-Sandbox([string]$id) {
  & wsb stop --id $id | Out-Host
  for ($try = 0; $try -lt 15; $try++) {
    try { if ((Get-RunningSandboxes) -notcontains $id) { return $true } } catch { Write-Host $_ }
    Start-Sleep 2
  }
  $false
}

function Invoke-Inside([string]$id) {
  # Not in a pipe: its window would hold the pipe open, and this script would wait for its end.
  Start-Process wsb -ArgumentList 'connect', '--id', $id
  Start-Sleep 20 # the session of its user has to be there
  # Its end is seen by its id missing in this list, which shows something only if it was there.
  if ((Get-RunningSandboxes) -notcontains $id) { throw "wsb list does not name the sandbox $id, so its end could not be seen" }
  $job = Start-ThreadJob {
    & wsb exec --id $using:id -r ExistingLogin -c 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\in\inside.ps1'
    "The command in the sandbox has ended with $LASTEXITCODE"
  }
  $until = (Get-Date).AddMinutes($Minutes)
  $ended = Join-Path $Folder 'out\ended.txt'
  while (-not (Test-Path -LiteralPath $ended) -and $job.State -in 'NotStarted', 'Running') {
    if ((Get-Date) -gt $until) { throw "The trial did not end within $Minutes minutes" }
    Start-Sleep 2
  }
  Start-Sleep 2
  $job | Receive-Job -ErrorAction Continue | Out-Host
  if (-not (Test-Path -LiteralPath $ended)) { throw 'The script in the sandbox has ended without coming to its end' }
}

# Whether the trial has passed for the files as they lie there now.
function Test-Passed {
  $file = Join-Path $Folder 'out\passed.json'
  if (-not (Test-Path -LiteralPath $file)) { return $false }
  $passed = Read-JsonObject $file
  $now = Get-Release
  $names = @($passed.PSObject.Properties | ForEach-Object Name)
  if ($names.Count -ne $now.Count) { throw "passed.json holds other things than it should: $($names -join ', ')" }
  foreach ($name in $now.Keys) {
    if ((Get-Value $passed $name ([string])) -cne $now[$name]) {
      Write-Host "passed.json names another $name than the one that lies there now"
      return $false
    }
  }
  $true
}

$Folder = (Resolve-Path -LiteralPath $Folder).ProviderPath
$out = Join-Path $Folder 'out'
if (Test-Path -LiteralPath $out) { throw "There is something at $out already: each trial begins with none" }
$release = Get-Release
$null = Get-Command wsb
$running = Get-RunningSandboxes
if ($running) { throw "A Windows Sandbox runs already ($($running -join ', ')). End it first; this script ends only its own" }

foreach ($script in $scripts) {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $script) -Destination (Join-Path $Folder 'in') -Force
}
# The file that the sandbox must not be able to read, and where it lies.
$beside = Join-Path $Folder 'beside.txt'
Set-Content -LiteralPath $beside -Value 'a file of the host'
@{ beside = $beside } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Folder 'in\trial.json')
$null = New-Item -ItemType Directory -Path $out

Write-Host "The trial of Lingo Craft $($release.version) in Windows Sandbox; its window can be left alone"
$began = Get-Date
$id = $null
$stopped = $true
$problem = $null
try {
  $id = Start-Sandbox
  Invoke-Inside $id
} catch {
  $problem = $_
} finally {
  if ($id) { $stopped = Stop-Sandbox $id }
  Remove-Item -LiteralPath $beside -ErrorAction SilentlyContinue
}

$result = Join-Path $out 'result.txt'
if (Test-Path -LiteralPath $result) {
  Get-Content -LiteralPath $result | Where-Object { $_ -like 'FAIL*' } | Out-Host
  Get-Content -LiteralPath $result -Tail 1 | Out-Host
}
Write-Host "It took $([int]((Get-Date) - $began).TotalSeconds) s; everything is in $out"
if ($problem) { Write-Host "NOT PASSED: $problem" }
if (-not $stopped) { Write-Host "NOT PASSED: the sandbox $id still runs; end it with: wsb stop --id $id" }
if ($problem -or -not $stopped -or -not (Test-Passed)) {
  Write-Host "The trial of $($release.version) has not passed"
  exit 1
}
Write-Host "The trial of $($release.version) has passed for these very files"
exit 0
