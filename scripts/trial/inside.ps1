# The trial of a release inside Windows Sandbox (docs/architecture/release.md, decision 9 and the
# last part of "Tests"). host.ps1 puts it into C:\in and starts it there; it writes C:\out alone for
# the host. Windows PowerShell 5.1; ASCII only.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([Security.Principal.WindowsIdentity]::GetCurrent().Name.Split('\')[-1] -ne 'WDAGUtilityAccount') {
  throw 'This script runs in Windows Sandbox alone.'
}
$script:deadline = (Get-Date).AddMinutes(17)
$program = "$env:LOCALAPPDATA\LingoCraftProgram"
$starter = "$program\Lingo Craft.exe"
$profileFolder = "$env:APPDATA\lingo-craft"
$work = 'C:\t' # a packed program runs well only from the sandbox's own disk
$port = 9333
$lower = '0.0.1'
$repository = '/wangshang-one/lingo-craft' # of the release before, whose feed is GitHub
$ways = 0
. "$PSScriptRoot\tools.ps1"
. "$PSScriptRoot\fixtures.ps1"

# --- the program

function Get-ListEntry {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LingoCraftProgram' -ErrorAction SilentlyContinue
}

function Get-ShortcutFile([string]$place) { Join-Path ([Environment]::GetFolderPath($place)) 'Lingo Craft.lnk' }

function Read-Shortcut([string]$place) {
  $file = Get-ShortcutFile $place
  if (Test-Path -LiteralPath $file) { (New-Object -ComObject WScript.Shell).CreateShortcut($file) }
}

function Test-Shortcuts([string]$when) {
  foreach ($place in 'Desktop', 'Programs') {
    $link = Read-Shortcut $place
    $found = if ($link) { "$($link.TargetPath) $($link.Arguments)" } else { 'no shortcut' }
    $holds = $link -and $link.TargetPath -eq $starter -and -not $link.Arguments -and (Test-Path -LiteralPath $starter)
    Check "the shortcut in $place $when" "it leads to $starter" $found $holds
  }
}

function Test-ProgramOf([string]$wanted) {
  $open = Get-MainWindow
  $open -and $open.Path -eq "$program\app-$wanted\Lingo Craft.exe" -and $open.MainWindowTitle -like 'Lingo Craft*'
}

# For a program without a debugging port: nothing tells when its page can be asked to save, which
# every closing does, so it gets a moment more.
function Wait-ForWindow([string]$wanted, [string]$when, [int]$seconds) {
  Wait-For "the window of $wanted $when" { Test-ProgramOf $wanted } $seconds
  Start-Sleep -Seconds 4
}

# The setup asks nothing and starts the program itself.
function Install-Program([string]$setupFile, [string]$wanted, [string]$when) {
  if (@(Get-Remaining).Count) { throw "Something of the program runs already $when" }
  $began = Get-Date
  Start-Process -FilePath $setupFile
  Wait-ForWindow $wanted $when 150
  $took = [int]((Get-Date) - $began).TotalSeconds
  Check "the setup $when" "a window of $wanted without a question" "$((Get-MainWindow).Path) within $took s" (
    Test-ProgramOf $wanted)
  Wait-For "the end of the setup $when" { @(Get-Process -Name 'Update' -ErrorAction SilentlyContinue).Count -eq 0 } 60
  $entry = Get-ListEntry
  Check "the list of installed programs $when" "Lingo Craft $wanted" "$($entry.DisplayName) $($entry.DisplayVersion)" (
    (Test-Text $entry.DisplayName 'Lingo Craft') -and (Test-Text $entry.DisplayVersion $wanted))
  Test-Shortcuts $when
}

# Through a shortcut: its target, arguments and folder, and the debugging port in addition.
function Start-Program([string]$place, [string]$more = '') {
  $link = Read-Shortcut $place
  if (-not $link) { throw "There is no shortcut in $place to start the program with" }
  if (@(Get-Program).Count) { throw 'The program runs already' }
  $arguments = "$($link.Arguments) --remote-debugging-port=$port $more".Trim()
  Start-Process -FilePath $link.TargetPath -ArgumentList $arguments -WorkingDirectory $link.WorkingDirectory
  Connect-Page
}

function Test-OpenedByUser([string]$place, [string]$wanted) {
  Step "opening the shortcut in $place itself" {
    Invoke-Item -LiteralPath (Get-ShortcutFile $place)
    Wait-ForWindow $wanted 'after opening the shortcut' 60
    Check "opening the shortcut in $place itself" "a window of $wanted" (Get-MainWindow).Path (Test-ProgramOf $wanted)
  }
  if (@(Get-Program).Count) { Close-Program 'opened by its shortcut' }
}

function Test-Version([string]$wanted, [string]$when) {
  Step "the running version $when" {
    $state = Invoke-Page 'window.updates.state()'
    Wait-For "the window $when" { [bool](Get-MainWindow) } 30 # the page answers before it is shown
    $path = (Get-MainWindow).Path
    Check "the running version $when" "$wanted, installed, from app-$wanted" (
      "$($state.version), installed: $($state.installed), $path") (
      (Test-Text $state.version $wanted) -and (Test-True $state.installed) -and (Test-ProgramOf $wanted))
  }
}

# --- a library

# What the choice of a folder would have left: the record in the profile and the marker in the
# folder. The program makes the database. Layout 1 is that of 0.1.1 and before.
function Set-Library([string]$root, [int]$layout = 2) {
  $script:root = $root
  $script:library = [guid]::NewGuid().ToString()
  $null = New-Item -ItemType Directory -Force "$root\Lingo Craft"
  Write-Json "$root\Lingo Craft\vault.json" ([ordered]@{ layout = $layout; library = $script:library })
  $record = [ordered]@{ format = $layout; root = $root; library = $script:library }
  if ($layout -eq 2) { $record.former = @() }
  Write-Json "$profileFolder\folder.json" $record
}

function New-LibraryContent {
  $script:made = Invoke-Page 'trial.make()' 60
  Check 'making a note and a recording' 'both have an identity' "$($made.note) $($made.recording)" (
    $made.note -is [string] -and $made.note -and $made.recording -is [string] -and $made.recording)
}

function Test-Library([string]$when) {
  $madeJson = ConvertTo-Json $script:made -Compress
  $wantedJson = ConvertTo-Json @{ root = $script:root; library = $script:library } -Compress
  Test-Page "the library $when" 'the same folder and library, the note word for word, the recording byte for byte' (
    "trial.whole($madeJson, $wantedJson)") 90
}

# The database, the very note and the very recording as files, in the layout of the release, or in
# that of 0.1.1 and before.
function Get-Kept([string[]]$inventory, [int]$layout = 2) {
  $part = [regex]::Escape("$root\Lingo Craft\")
  $names = if ($layout -eq 1) {
    "\\data\\libraries\\$library\\library\.sqlite\|"
    "^$part$library\\notes\\.*$($made.note).*\.json\|"
    "^$part.*recordings\\$($made.recording)[^\\]*\.wav\|"
  } else {
    "\\data\\vaults\\$library\\library\.sqlite\|"
    "^${part}notes\\$($made.note)\\[^\\]+\.json\|"
    "^${part}recordings\\$($made.recording)[^\\]*\.wav\|"
  }
  @($names | Where-Object { @($inventory -match $_).Count }).Count
}

# A copy of a library, and later a look whether everything in it is still there. The program only
# adds to its logs; no other file of a library changes by itself.
function Save-Library([string]$folder) {
  $script:saved = $folder
  if (Test-Path -LiteralPath "$work\before") { Remove-Item -LiteralPath "$work\before" -Recurse -Force }
  Copy-Item -LiteralPath $folder -Destination "$work\before" -Recurse -Force
}

function Get-DigestOfStart([byte[]]$bytes, [int]$length) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash($bytes, 0, $length)) } finally { $sha.Dispose() }
}

# The library of layout 1 has no logs.
function Test-Saved([string]$when, [bool]$logged = $true) {
  $files = @(Get-ChildItem -LiteralPath "$work\before" -Recurse -File -Force)
  # The places of LOG_FOLDERS in src/main/folder/layout.ts; a file of this name elsewhere is no log.
  $homes = 'settings|(?:notes|images|dictionaries|files)\\index|learning\\(?:words|exercises|reading|speaking)'
  $log = '^' + [regex]::Escape("$work\before\Lingo Craft\") + "(?:$homes)\\\d{4}-\d{2}\.[0-9a-f-]{36}\.jsonl$"
  $logs = @($files | Where-Object { $_.FullName -match $log } | ForEach-Object { $_.FullName })
  $lost = @($files | Where-Object {
      $now = $script:saved + $_.FullName.Substring("$work\before".Length)
      if (-not (Test-Path -LiteralPath $now)) { return $true }
      $was = [IO.File]::ReadAllBytes($_.FullName)
      $is = [IO.File]::ReadAllBytes($now)
      if ($is.Length -lt $was.Length -or (Get-DigestOfStart $was $was.Length) -cne (Get-DigestOfStart $is $was.Length)) { return $true }
      if ($is.Length -eq $was.Length) { return $false }
      if ($logs -cnotcontains $_.FullName) { return $true }
      # Only whole entries of the program come behind.
      $added = [Text.Encoding]::UTF8.GetString($is, $was.Length, $is.Length - $was.Length)
      if (-not $added.EndsWith("`n")) { return $true }
      foreach ($entry in $added.Substring(0, $added.Length - 1).Split("`n")) {
        if (-not $entry.StartsWith('{')) { return $true }
        try { if (($entry | ConvertFrom-Json).kind -isnot [string]) { return $true } } catch { return $true }
      }
      $false
    } | ForEach-Object { $_.FullName })
  Check "the files of the library $when" 'each as it was before; a log may have grown, its beginning is the same' (
    "$($files.Count) files, $($logs.Count) of them logs; gone or changed: $(($lost | Select-Object -First 5) -join ', ')") (
    $files.Count -gt $logs.Count -and ($logs.Count -gt 0) -eq $logged -and $lost.Count -eq 0)
}

# --- the whole program

# The text of the AGPL-3.0 as the Free Software Foundation gives it, with line ends of one character.
function Test-Licence([string]$file) {
  $text = [IO.File]::ReadAllText($file).Replace("`r`n", "`n")
  $first = (' ' * 20) + "GNU AFFERO GENERAL PUBLIC LICENSE`n" + (' ' * 23) + "Version 3, 19 November 2007`n"
  $last = "For more information on this, and how to apply and follow the GNU AGPL, see`n<https://www.gnu.org/licenses/>.`n"
  $begins = $text.StartsWith($first, [StringComparison]::Ordinal)
  $ends = $text.EndsWith($last, [StringComparison]::Ordinal)
  Check 'the licence of the program' 'the AGPL-3.0 from its beginning to its end, 34523 characters' (
    "$($text.Length) characters, its beginning: $begins, its end: $ends") ($begins -and $ends -and $text.Length -eq 34523)
}

# runtime.md has one part for each packed package, headed "## name@version (licence) - folder/". The
# shortest usual licence has about 700 characters.
function Test-RuntimeNotices([string]$file, [string[]]$paths) {
  $packages = @($paths | ForEach-Object { [regex]::Match($_, '^(?:node_modules/(?:@[^/]+/)?[^@/][^/]*/)+').Value } |
      Where-Object { $_ } | Sort-Object -Unique)
  $absent = @('@anthropic-ai/sdk', 'js-mdict', 'koffi', 'kuromoji', 'sax', 'ts-fsrs' |
      Where-Object { $packages -cnotcontains "node_modules/$_/" })
  $all = [IO.File]::ReadAllText($file)
  $heads = @([regex]::Matches($all, '(?m)^## \S+@\S+ \(.+\) \S+ (node_modules/\S+/)\r?$'))
  $texts = @{}
  for ($index = 0; $index -lt $heads.Count; $index++) {
    $from = $heads[$index].Index + $heads[$index].Length
    $to = if ($index + 1 -lt $heads.Count) { $heads[$index + 1].Index } else { $all.Length }
    $texts[$heads[$index].Groups[1].Value] = [regex]::Replace($all.Substring($from, $to - $from), '(?m)^### .*$', '').Trim()
  }
  $bare = @($packages | Where-Object { -not $texts.ContainsKey($_) -or $texts[$_].Length -lt 300 })
  Check 'the packages that are packed' 'the six that the program loads are among them' (
    "$($packages.Count) packages, not among them: $($absent -join ', ')") ($absent.Count -eq 0)
  Check 'the notices of the packages' 'each has its own heading in runtime.md with a text below it' (
    "$($heads.Count) headings, without one or without a text: $($bare -join ', ')") ($packages.Count -gt 0 -and $bare.Count -eq 0)
}

# What Vite has put into the program. A text that a package does not bring lies beside the lists.
function Test-BundledNotices([string]$folder) {
  $bundled = @()
  foreach ($part in 'main', 'preload', 'renderer') {
    $list = ConvertFrom-Json ([IO.File]::ReadAllText("$folder\vite-$part.json"))
    foreach ($entry in $list) { $bundled += $entry }
  }
  $bare = @($bundled | Where-Object {
      $beside = "$folder\npm-$(([string]$_.name).Replace('/', '+'))@$($_.version).txt"
      $text = if (Test-Path -LiteralPath $beside) { [IO.File]::ReadAllText($beside) } else { $_.text }
      $text -isnot [string] -or $text.Trim().Length -lt 300
    })
  $reader = @($bundled | Where-Object { Test-Text $_.name 'pdfjs-dist' })
  Check 'the notices of what the pages hold' 'a text for each part, pdfjs-dist among them' (
    "$($bundled.Count) parts, pdfjs-dist: $($reader.Count), without a text: $($bare.name -join ', ')") (
    $reader.Count -eq 1 -and $bare.Count -eq 0)
}

# Looked for in app.asar and beside it. The other fonts of pdf.js show that this is the right place.
function Test-Fonts([string]$version, [string[]]$paths) {
  $files = @(Get-ChildItem -LiteralPath $version -Recurse -File -Force | ForEach-Object { $_.FullName })
  $left = @($paths + $files | Where-Object { $_ -match 'Liberation[^\\/]*$' })
  $others = @($paths | Where-Object { $_ -clike 'out/renderer/pdfjs/standard_fonts/Foxit*.pfb' })
  Check 'the Liberation fonts' 'none, beside the Foxit fonts of pdf.js' "$($others.Count) Foxit, Liberation: $($left -join ', ')" (
    $others.Count -gt 0 -and $left.Count -eq 0)
}

function Test-Notices([string]$wanted) {
  $version = "$program\app-$wanted"
  $licences = "$version\resources\licenses"
  Step 'the licence of the program' { Test-Licence "$licences\LICENSE" }
  Step 'the notices of what the pages hold' { Test-BundledNotices $licences }
  $packed = @(Get-PackedPaths "$version\resources\app.asar")
  Step 'the notices of the packages' { Test-RuntimeNotices "$licences\runtime.md" $packed }
  Step 'the Liberation fonts' { Test-Fonts $version $packed }
}

# Every worker, the Japanese dictionary and a PDF, each by a call that needs it.
function Test-Parts([string]$wanted) {
  # The language pack comes from one fixed address, which the server of the trial answers here.
  Start-Program 'Programs' '--no-proxy-server --ignore-certificate-errors --host-resolver-rules="MAP www.edrdg.org 127.0.0.1:47832"'
  Test-Version $wanted 'for its parts'
  Test-Library 'before its parts are tried'
  Test-Page 'Settings, About' "the version $wanted" "trial.about('$wanted')"
  Save-Picture "about-$way"
  Step 'the notices' { Test-Notices $wanted }
  Test-Page 'the Japanese dictionary and its worker' 'the base form of a verb' 'trial.japanese()' 90
  Test-Page 'the worker of the conversations' 'their list' 'trial.chats()'
  Test-Page 'the worker of the images' 'one dot by one dot' 'trial.image()'
  Test-Page 'the worker that checks a picture of a note' 'one picture in the note, saved' 'trial.noteImage()' 90
  Test-Page 'the worker of the language pack' 'built with its one entry, which is found' 'trial.pack()' 90
  Step 'the worker of the imported dictionaries' {
    $null = Invoke-Page 'trial.askDictionary()'
    Complete-Dialog "$work\trial.mdx"
    Test-Page 'the worker of the imported dictionaries' 'an entry of the file from the dialog' 'trial.readDictionary()' 60
  }
  Step 'a PDF with a font that it does not hold' {
    $null = Invoke-Page 'trial.askFile()'
    Complete-Dialog "$work\trial.pdf"
    Test-Page 'a PDF with a font that it does not hold' 'taken into the library; its text, and ink on the page' "trial.pdf('trial.pdf')" 90
  }
  Save-Picture "pdf-$way"
  Close-Program 'after its parts were tried'
  Test-Koffi
}

# Koffi is loaded twice: by the worker of the cloud drive, which can only name a drive with it, and
# by the main process, which can only tell Windows with it why it is not ready to end.
function Test-Koffi {
  $drive = 'Lingo Craft Trial'
  $registered = [TrialDrive]::Register($root, $drive)
  Check 'a cloud folder of the trial (made by this script, not by the program)' 'Windows takes it: 0x0' ('0x{0:x}' -f $registered) ($registered -eq 0)
  Start-Program 'Desktop'
  if ($registered -eq 0) {
    Test-Page 'Koffi in the worker of the cloud drive' "the name $drive" "trial.drive('$drive')" 60
    # While the drive has not confirmed the files, the program would wait for it at its end.
    $gone = [TrialDrive]::Unregister($root)
    Check 'the end of the cloud folder of the trial' '0x0' ('0x{0:x}' -f $gone) ($gone -eq 0)
    Step 'the program without the cloud folder' { Invoke-Page 'trial.noDrive()' 60 }
  }
  Disconnect-Page
  Step 'Koffi in the main process' {
    $told = [TrialWindows]::AskToEnd((Get-MainWindow).MainWindowHandle)
    Check 'Koffi in the main process' 'it holds the end of Windows and says why' $told ($told -match '^held\|.+')
    Wait-For 'the end of the program that Windows asked to end' { @(Get-Program).Count -eq 0 } 40
    $still = @(Get-Program).Count
    Check 'the end that Windows asks for' 'the program ends by itself' "$still processes left" ($still -eq 0)
  }
  if (@(Get-Program).Count) { Stop-ByForce }
}

# --- removing

# With the command that the list of installed programs names.
function Remove-Program([string]$when) {
  if (@(Get-Remaining).Count) { throw "Something of the program runs still $when" }
  $before = @(Get-Inventory $profileFolder, $root)
  $command = [string](Get-ListEntry).UninstallString
  $parts = [regex]::Match($command, '^"(.+?)" (.+)$')
  if (-not $parts.Success) { throw "The list names no removal: $command" }
  $removal = Start-Process -FilePath $parts.Groups[1].Value -ArgumentList $parts.Groups[2].Value -PassThru
  if (-not $removal.WaitForExit(120000)) { throw 'The removal did not end within 120 s' }
  # What is not so after this time is said below, each by itself.
  Step 'the end of the removal' {
    Wait-For 'the end of the removal' {
      -not (Get-ListEntry) -and -not (Read-Shortcut 'Desktop') -and -not (Read-Shortcut 'Programs') -and @(Get-Remaining).Count -eq 0
    } 40
  }
  foreach ($place in 'Desktop', 'Programs') {
    $there = Test-Path -LiteralPath (Get-ShortcutFile $place)
    Check "the shortcut in $place $when" 'gone' "there: $there" (-not $there)
  }
  $shell = New-Object -ComObject WScript.Shell
  $others = @('Desktop', 'Programs' | ForEach-Object {
      Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($_)) -Recurse -Filter '*.lnk' |
        Where-Object { $shell.CreateShortcut($_.FullName).TargetPath -like "$program\*" }
    })
  Check "other shortcuts to the program $when" 'none' ($others.FullName -join ', ') ($others.Count -eq 0)
  Check "the list of installed programs $when" 'no entry' "$((Get-ListEntry).DisplayName)" ($null -eq (Get-ListEntry))
  # A folder that is there and cannot be read is no empty one: this ends the way.
  $left = @(if (Test-Path -LiteralPath $program) { Get-ChildItem -LiteralPath $program -Recurse -File -Force })
  $running = @($left | Where-Object { $_.FullName -like "$program\app-*\Lingo Craft.exe" })
  Check "the folder of the program $when" 'no version in it any more' "$($left.Count) files left: $($left.Name -join ', ')" ($running.Count -eq 0)
  $processes = @(Get-Remaining)
  Check "processes $when" 'no Lingo Craft and no Update' ($processes.Name -join ', ') ($processes.Count -eq 0)
  $after = @(Get-Inventory $profileFolder, $root)
  $changed = @($before | Where-Object { $after -notcontains $_ })
  Check "profile and data folder $when" 'every file of before, unchanged, with database, note and recording' (
    "$($before.Count) files before, $($changed.Count) gone or changed: $(($changed | Select-Object -First 5) -join ', ')") (
    $changed.Count -eq 0 -and (Get-Kept $after) -eq 3)
}

# --- the three ways

function Test-FirstStart {
  $chosen = Test-Path -LiteralPath "$profileFolder\folder.json"
  Check 'the profile of the first start' "$profileFolder, no folder chosen yet" "there: $(Test-Path -LiteralPath $profileFolder), chosen: $chosen" (
    (Test-Path -LiteralPath $profileFolder) -and -not $chosen)
}

function Test-SetupWay {
  Install-Program "$work\setup.exe" $release 'at the first installation'
  Test-FirstStart
  Save-Screen "first-window-$way"
  Close-Program 'after the first start'

  Set-Library 'C:\data\one'
  Start-Program 'Desktop'
  New-LibraryContent
  Test-Library 'just made'
  Close-Program 'after making a library'
  Test-OpenedByUser 'Programs' $release
  Test-Parts $release

  # The same setup once more: a file of the program and the shortcut of the start menu are missing.
  $part = "$program\app-$release\resources.pak"
  $digest = Get-Digest $part
  Remove-Item -LiteralPath $part
  Remove-Item -LiteralPath (Get-ShortcutFile 'Programs')
  Install-Program "$work\setup.exe" $release 'after the repair'
  Step 'the damaged file after the repair' {
    $there = Get-Digest $part
    Check 'the damaged file after the repair' 'as it was installed' $there.Substring(0, 16) ($there -eq $digest)
  }
  Close-Program 'after the repair'
  Start-Program 'Programs'
  Test-Version $release 'after the repair'
  Test-Library 'after the repair'
  Close-Program 'before the removal'
  Remove-Program 'after the removal'
}

function Set-Feed([string]$mode) {
  Remove-Item -LiteralPath "$work\feed\half.txt" -ErrorAction SilentlyContinue
  Wait-For "the server of the trial to take the mode $mode" {
    try { [IO.File]::WriteAllText("$work\feed\mode.txt", $mode); $true } catch { $false } # it is reading
  } 10 50
}

# $member is reason or version, whichever the kind has.
function Test-Look([string]$what, [string]$kind, [string]$member, [string]$wanted) {
  Step $what {
    $answer = Invoke-Page 'window.updates.look()' 180
    Check $what "$kind $wanted" "$($answer.kind) $($answer.reason)$($answer.version)" (
      (Test-Text $answer.kind $kind) -and (Test-Text $answer.$member $wanted))
  }
}

# The lower version, started with the library and without a release to find.
function Start-Lower([string]$when) {
  Set-Feed 'none'
  Start-Program 'Desktop'
  Test-Version $lower $when
  Test-Library $when
  Test-Look "a look without a release $when" 'failed' 'reason' 'no-answer'
}

function Test-Published { Test-Path -LiteralPath "$program\app-$release" }

# The files that the look of now has written in its folder. That of an earlier look can still be there.
function Get-Written([string]$below) {
  Get-ChildItem -LiteralPath "$program\update" -Directory -ErrorAction SilentlyContinue |
    Where-Object { $script:earlier -notcontains $_.Name } |
    ForEach-Object { Get-ChildItem -Path "$($_.FullName)\$below" -File -ErrorAction SilentlyContinue }
}

# Ends the program by force at the moment that the block names, while it updates. The caller judges
# what is there then.
function Stop-InUpdate([string]$moment, [string]$mode, [scriptblock]$reached) {
  if (Test-Published) { throw "app-$release is there before the update that is ended $moment" }
  $script:earlier = @(Get-ChildItem -LiteralPath "$program\update" -Directory -ErrorAction SilentlyContinue |
      ForEach-Object { $_.Name })
  Set-Feed $mode
  $null = Invoke-Page 'trial.beginLook()'
  Wait-For $moment $reached 120 10
  $running = @(Get-Program).Count
  Stop-ByForce
  if ($running -eq 0) { throw "The program had ended by itself before it was ended $moment" }
}

function Stop-InFetching {
  $moment = 'with half of the package fetched'
  Stop-InUpdate $moment 'hold' { Test-Path -LiteralPath "$work\feed\half.txt" }
  $whole = (Get-Item -LiteralPath "$work\feed\Lingo-Craft-$release.zip").Length
  $written = [long](Get-Written 'package.zip' | Measure-Object -Property Length -Sum).Sum
  $there = Test-Published
  Check "ended by force: $moment" "a part of its $whole bytes written, no app-$release" "$written bytes, app-$release there: $there" (
    $written -gt 0 -and $written -lt $whole -and -not $there)
}

# The folder "program" is there before tar.exe starts, so its files are awaited. The renaming can be
# faster than the end by force. This shows nothing, and it begins again from the lower version.
function Stop-InUnpacking {
  $moment = 'with files of the package unpacked, before the renaming'
  $times = 4
  for ($time = 1; $time -le $times; $time++) {
    Stop-InUpdate $moment 'give' { (Test-Published) -or @(Get-Written 'program\*').Count -gt 0 }
    if (-not (Test-Published)) {
      $files = @(Get-Written 'program\*').Count
      Check "ended by force: $moment" "files in the folder of the look, no app-$release" "$files files directly in it, no app-$release" ($files -gt 0)
      return
    }
    Say "again | $way | ended by force: $moment | the renaming came first, time $time of $times"
    Wait-For "the removal of app-$release for the next time" {
      Remove-Item -LiteralPath "$program\app-$release" -Recurse -Force -ErrorAction SilentlyContinue
      -not (Test-Published)
    } 30
    Start-Lower "after the renaming came first, time $time"
  }
  Check "ended by force: $moment" 'reached once' "the renaming came first $times times" $false
}

function Stop-AfterRenaming {
  $moment = 'directly after the renaming'
  Stop-InUpdate $moment 'give' { Test-Published }
  $there = Test-Path -LiteralPath "$program\app-$release\Lingo Craft.exe"
  Check "ended by force: $moment" "app-$release there with its program" "there: $there" $there
}

function Test-PackageWay {
  # A profile of its own, as on another computer. That of the first way stays beside it.
  if (Test-Path -LiteralPath $profileFolder) { Move-Item -LiteralPath $profileFolder "$work\profile-one" }
  if (@(Get-ChildItem "$program\app-*\Lingo Craft.exe" -ErrorAction SilentlyContinue).Count) {
    Remove-Item -LiteralPath $program -Recurse -Force # only after a removal that has failed
  }
  Set-Feed 'none'
  Install-Program "$work\lower.exe" $lower 'at the installation of the lower version'
  Test-FirstStart
  Close-Program 'after the first start'

  Set-Library 'C:\data\two'
  Start-Program 'Desktop'
  New-LibraryContent
  Close-Program 'after making a library'

  Start-Lower 'before the update'
  Stop-InFetching
  Start-Lower 'after an end with half of the package'
  Stop-InUnpacking
  Start-Lower 'after an end before the renaming'
  Stop-AfterRenaming

  Start-Program 'Programs'
  Test-Version $release 'after the update'
  Test-Library 'after the update'
  Test-Shortcuts 'after the update'
  Step 'cleaning up after the update' {
    Wait-For "the end of app-$lower and of the folder update" {
      -not (Test-Path -LiteralPath "$program\app-$lower") -and -not (Test-Path -LiteralPath "$program\update")
    } 60
    $there = @(Get-ChildItem -LiteralPath $program -Force | ForEach-Object { $_.Name } |
        Where-Object { $_ -like 'app-*' -or $_ -eq 'update' })
    Check 'cleaning up after the update' "app-$release alone, no update" ($there -join ', ') (
      $there.Count -eq 1 -and $there[0] -ceq "app-$release")
  }
  Test-Look 'the look of the release without a network' 'failed' 'reason' 'no-answer'
  Test-Version $release 'after that look'
  Close-Program 'after the update'
  Test-OpenedByUser 'Desktop' $release
  Test-Parts $release
  Remove-Program 'after the removal of the updated program'

  Test-RestartButton
  Test-OtherFolder
}

# The lower version, with the update ready, is told to restart into it.
function Test-RestartButton {
  Set-Feed 'none'
  Install-Program "$work\lower.exe" $lower 'at the installation before the button'
  Close-Program 'after the installation before the button'
  Start-Lower 'before the button'
  Set-Feed 'give'
  Test-Look 'a look before the button' 'ready' 'version' $release
  Test-Page 'the button to restart' 'it is in About' 'trial.restartIntoUpdate()'
  Disconnect-Page
  Wait-For 'the restart by the button, with the new version' { Test-ProgramOf $release } 90
  Connect-Page
  Test-Version $release 'after the restart by the button'
  Test-Library 'after the restart by the button'
  Close-Program 'after the restart by the button'
  Remove-Program 'after the removal behind the button'
}

# The lower version, with the update ready, is given another data folder.
function Test-OtherFolder {
  Set-Feed 'none' # the setup starts the program, which would update itself at once
  Install-Program "$work\lower.exe" $lower 'at the second installation of the lower version'
  Close-Program 'after the second installation'
  Start-Lower 'after the second installation'
  Set-Feed 'give'
  Test-Look 'a look with a release' 'ready' 'version' $release
  Test-Page 'the dot that a version is ready' "it names $release" "trial.readyDot('$release')"
  Save-Picture 'ready'
  Test-Page 'looking for updates in About' "ready, and it names $release" "trial.lookInAbout('$release')" 90
  Test-Version $lower 'with the update ready'

  $new = 'C:\data\three'
  $null = New-Item -ItemType Directory -Force $new
  $old = $script:root
  Save-Library $old
  $null = Invoke-Page 'trial.askFolder()' 60
  Complete-Dialog $new
  $offer = Invoke-Page "trial.startInFolder($(ConvertTo-Json $new))" 60
  $holds = Test-True $offer.holds
  Check 'the choice of another data folder' "a new library in $new" $offer.said $holds
  if (-not $holds) { throw 'The page did not offer the folder, so the program does not restart' }
  Disconnect-Page
  Wait-For 'the restart by the program itself, with the new version' { Test-ProgramOf $release } 90
  Connect-Page # the port has come through the restart, as every argument does
  Test-Version $release 'after the restart by the program itself'
  Step 'the data folder after the restart' {
    $now = Invoke-Page 'window.folder.status()'
    $record = [IO.File]::ReadAllText("$profileFolder\folder.json") | ConvertFrom-Json
    Check 'the data folder after the restart' "$new with a library of its own" "$($now.root) $($now.library), recorded $($record.root)" (
      (Test-Text $now.root $new) -and (Test-Text $record.root $new) -and
      $now.library -and (Test-Text $now.library $record.library) -and $now.library -ne $script:library)
  }
  Close-Program 'at the end' # an open database cannot be read below
  Step 'the data folder of before' {
    $there = Get-Kept @(Get-Inventory $old, "$profileFolder\data")
    Check 'the data folder of before' 'its database, the note and the recording' "$there of 3" ($there -eq 3)
    Test-Saved 'of before'
  }
  $processes = @(Get-Remaining)
  Check 'processes at the end' 'no Lingo Craft and no Update' ($processes.Name -join ', ') ($processes.Count -eq 0)
}

function Test-Unchanged([string]$when, [string[]]$before, [string[]]$folders) {
  $after = @(Get-Inventory $folders)
  $changed = @($before | Where-Object { $after -cnotcontains $_ }) + @($after | Where-Object { $before -cnotcontains $_ })
  Check "the library of the release before $when" 'every file of it as it was, and no other one' (
    "$($before.Count) files, gone, changed or new: $(($changed | Select-Object -First 5) -join ', ')") (
    $before.Count -gt 0 -and $changed.Count -eq 0)
}

# The newest release that is public, as it lies on GitHub, updates to this one. It asks GitHub over
# https, where the server of the trial answers here.
function Test-PreviousWay {
  if (Test-Path -LiteralPath $profileFolder) { Move-Item -LiteralPath $profileFolder "$work\profile-two" }
  Get-Program | Stop-Process -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $program) { Remove-Item -LiteralPath $program -Recurse -Force }
  Set-Feed 'none'
  Install-Program "$work\previous.exe" $previous 'at the installation of the release before'
  Test-FirstStart
  Close-Program 'after the first start'

  $older = [version]$previous -le [version]'0.1.1' # its library has the layout of before
  Set-Library 'C:\data\four' $(if ($older) { 1 } else { 2 })
  Start-Program 'Desktop'
  Test-Version $previous 'before the update'
  New-LibraryContent
  Close-Program 'after making a library' # now everything is written, and no update has been offered yet
  Save-Library $script:root

  Start-Program 'Desktop' "--no-proxy-server --ignore-certificate-errors --host-resolver-rules=`"MAP github.com 127.0.0.1:47832`""
  Test-Library 'of the release before'
  $asked = @(Get-Content -LiteralPath "$work\feed\requests.txt").Count
  Set-Feed 'give'
  Test-Look 'a look of the release before' 'ready' 'version' $release
  # The server of the lower version gives now too, and its package must not be the way.
  $packages = @(Get-Content -LiteralPath "$work\feed\requests.txt" | Select-Object -Skip $asked |
      Where-Object { $_ -like '*.zip' })
  Check 'where the release before found the package' "https, $repository" ($packages -join ', ') (
    $packages.Count -eq 1 -and $packages[0].Contains(" https $repository/releases/download/v$release/"))
  Test-Library 'of the release before, with the update ready'
  Close-Program 'with the update ready'
  $kept = "$script:root\Lingo Craft", "$profileFolder\data\$(if ($older) { 'libraries' } else { 'vaults' })"
  $before = @(Get-Inventory $kept)
  $there = Get-Kept $before $(if ($older) { 1 } else { 2 })
  Check 'the library of the release before as files' 'its database, the note and the recording' "$there of 3" ($there -eq 3)
  Test-Saved 'after the download of the update' (-not $older)

  Start-Program 'Desktop'
  Test-Version $release 'after the update from the release before'
  Test-Shortcuts 'after the update from the release before'
  if ($older) {
    Test-Unchanged 'after the start of the release' $before $kept
    Test-OlderLibrary $before $kept
  } else {
    Test-Library 'after the update from the release before'
  }
  Close-Program 'after the update from the release before'
  Step 'cleaning up the release before' {
    $there = @(Get-ChildItem -LiteralPath $program -Directory -Force | ForEach-Object { $_.Name } |
        Where-Object { $_ -like 'app-*' -or $_ -eq 'update' })
    Check 'cleaning up the release before' "app-$release alone, no update" ($there -join ', ') (
      $there.Count -eq 1 -and $there[0] -ceq "app-$release")
  }
  Remove-Program 'after the removal of the release that came from the one before'
  Test-Saved 'at the end' (-not $older)
  if ($older) { Test-Unchanged 'at the end' $before $kept }
}

# The new version neither reads nor changes a library of the layout before, and asks for a folder
# (docs/architecture/library-folder.md, decision 11).
function Test-OlderLibrary([string[]]$before, [string[]]$kept) {
  $old = $script:root
  Step 'the folder after the update from the release before' {
    $now = Invoke-Page 'window.folder.status()'
    Check 'the folder after the update from the release before' 'none is chosen' "$($now.root) $($now.library)" (
      $null -eq $now.root -and $null -eq $now.library)
  }
  Save-Picture 'asks-for-a-folder'
  $null = Invoke-Page 'trial.askFirstFolder()'
  Complete-Dialog $old
  Test-Page 'choosing the folder of the release before' 'refused as an older one' "trial.refusedFolder($(ConvertTo-Json $old))" 60
  Test-Unchanged 'after it was refused' $before $kept

  $new = 'C:\data\five'
  $null = New-Item -ItemType Directory -Force $new
  $null = Invoke-Page 'trial.askFirstFolder()'
  Complete-Dialog $new
  $was = (Get-MainWindow).Id
  $offer = Invoke-Page "trial.startInFolder($(ConvertTo-Json $new))" 60
  Check 'the choice of a new folder' "a new library in $new" $offer.said (Test-True $offer.holds)
  if (-not (Test-True $offer.holds)) { throw 'The page did not offer the folder, so the program does not restart' }
  Disconnect-Page
  Wait-For 'the restart after the choice' { $open = Get-MainWindow; $open -and $open.Id -ne $was } 90
  Connect-Page
  Test-Version $release 'after the choice of a folder'
  $script:root = $new
  $script:library = ([IO.File]::ReadAllText("$new\Lingo Craft\vault.json") | ConvertFrom-Json).library
  New-LibraryContent
  Test-Library 'made after the update from the release before'
}

# --- the trial

# Nothing is started before this has held.
function Test-Sandbox {
  $told = [IO.File]::ReadAllText('C:\in\trial.json') | ConvertFrom-Json
  if (-not $told.beside) { throw 'The host has not named its file beside the shared folder' }
  foreach ($file in $told.beside, "C:\in\..\$([IO.Path]::GetFileName($told.beside))") {
    $found = try { "read: $([IO.File]::ReadAllText($file))" } catch { Get-Problem $_ }
    $held = -not $found.StartsWith('read:')
    Check "the file of the host $file" 'it cannot be read' $found $held
    if (-not $held) { throw 'This is not cut off from the host' }
  }
  $found = try { [IO.File]::WriteAllText('C:\in\written.txt', 'x'); 'written' } catch { Get-Problem $_ }
  Check 'writing into the folder of the packages' 'refused' $found ($found -ne 'written')
  if ($found -eq 'written') { throw 'The folder of the packages can be written' }
}

function Copy-Files {
  $null = New-Item -ItemType Directory -Force "$work\feed"
  $given = @(Get-ChildItem 'C:\in\release\Lingo-Craft-Setup-*.exe')
  $lowerGiven = @(Get-ChildItem 'C:\in\lower\*.exe')
  $previousGiven = @(Get-ChildItem 'C:\in\previous\Lingo-Craft-Setup-*.exe')
  if ($given.Count -ne 1 -or $lowerGiven.Count -ne 1 -or $previousGiven.Count -ne 1) {
    throw 'There must be one setup each of the release, of the lower version and of the release before'
  }
  if ($lowerGiven[0].Name -cne "Lingo-Craft-Setup-$lower.exe") { throw "The setup $($lowerGiven[0].Name) is not of the lower version $lower" }
  $script:release = $given[0].BaseName.Substring('Lingo-Craft-Setup-'.Length)
  $script:previous = $previousGiven[0].BaseName.Substring('Lingo-Craft-Setup-'.Length)
  $package = "$work\feed\Lingo-Craft-$release.zip"
  Copy-Item -LiteralPath $given[0].FullName "$work\setup.exe"
  Copy-Item -LiteralPath $lowerGiven[0].FullName "$work\lower.exe"
  Copy-Item -LiteralPath $previousGiven[0].FullName "$work\previous.exe"
  Copy-Item -LiteralPath "C:\in\release\Lingo-Craft-$release.zip" $package
  Copy-Item -LiteralPath 'C:\in\release\latest.json' "$work\feed\latest.json"
  # Of the very files that are tried from here on.
  $script:tried = [ordered]@{
    version  = $release
    setup    = Get-Digest "$work\setup.exe"
    package  = Get-Digest $package
    list     = Get-Digest "$work\feed\latest.json"
    previous = Get-Digest "$work\previous.exe"
  }
  [IO.File]::WriteAllBytes("$work\trial.pdf", (New-TrialPdf))
  [IO.File]::WriteAllBytes("$work\trial.mdx", (New-TrialDictionary))
  [IO.File]::WriteAllBytes("$work\feed\JMdict_e.gz", (New-TrialPack))
}

function Start-Feed {
  Set-Feed 'none'
  $script:feed = Start-Process powershell.exe -PassThru -WindowStyle Hidden -RedirectStandardError "$work\feed\error.txt" -ArgumentList (
    "-NoProfile -ExecutionPolicy Bypass -File $PSScriptRoot\feed.ps1 -Folder $work\feed -Version $release -Repository $repository")
  Wait-For 'the server of the trial' {
    if ($script:feed.HasExited) { throw "The server of the trial has ended: $([IO.File]::ReadAllText("$work\feed\error.txt"))" }
    Test-Path -LiteralPath "$work\feed\ready.txt"
  } 60
}

function Invoke-Way([string]$title, [scriptblock]$cases) {
  $script:way = $title
  try {
    $null = & $cases
    $script:ways++
  } catch {
    Check 'this way' 'it goes on to its end' "$(Get-Problem $_) ($($_.InvocationInfo.ScriptLineNumber))" $false
    Save-Screen "stopped-$title"
  }
  Step 'the end of this way' { Stop-ByForce }
}

# What helps to find a cause; it says nothing about the release.
function Copy-Logs {
  $files = @(Get-ChildItem $program, "$env:LOCALAPPDATA\SquirrelTemp" -Filter '*.log' -ErrorAction SilentlyContinue)
  $files += @(Get-ChildItem "$work\feed\requests.txt", "$work\feed\error.txt" -ErrorAction SilentlyContinue)
  foreach ($file in $files) { Copy-Item -LiteralPath $file.FullName 'C:\out' -ErrorAction SilentlyContinue }
}

try {
  Test-Sandbox
  Copy-Files
  Say "Lingo Craft $release, the lower version $lower, the release before $previous"
  Start-Feed
  Invoke-Way 'setup' { Test-SetupWay }
  Invoke-Way 'package' { Test-PackageWay }
  Invoke-Way 'previous' { Test-PreviousWay }
} catch {
  Check 'the trial' 'it goes on to its end' (Get-Problem $_) $false
} finally {
  if ($script:feed -and -not $script:feed.HasExited) { $script:feed.Kill() }
  Copy-Logs
}
Say "$checks lines, $failures of them FAIL, $ways of 3 ways gone to their end"
if ($failures -eq 0 -and $ways -eq 3) { Write-Json 'C:\out\passed.json' $script:tried }
[IO.File]::WriteAllText('C:\out\ended.txt', 'ended')
