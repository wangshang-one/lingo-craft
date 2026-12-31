# What inside.ps1 works with: lines of the result, waiting, the installed program, its page (through
# the debugging port) and the windows of Windows. ASCII only: Windows PowerShell 5.1 reads this file.

$script:checks = 0
$script:failures = 0
$script:way = 'before'
$script:socket = $null
$script:message = 0
$script:utf8 = New-Object Text.UTF8Encoding($false)

# --- the result

function Say([string]$line) { [IO.File]::AppendAllText('C:\out\result.txt', $line + "`r`n", $utf8) }

function Check([string]$what, [string]$expected, $found, [bool]$holds) {
  $script:checks++
  if (-not $holds) { $script:failures++ }
  $mark = if ($holds) { 'ok  ' } else { 'FAIL' }
  $seen = ([string]$found) -replace '\s+', ' '
  Say "$mark | $script:way | $what | expected: $expected | found: $seen"
}

# What the page and Windows give is compared with its type: PowerShell takes a list with one text for
# the text, and the text "true" for true.
function Test-Text($found, [string]$wanted) { $found -is [string] -and $found -ceq $wanted }
function Test-True($found) { $found -is [bool] -and $found }

function Get-Problem($record) { $record.Exception.GetBaseException().Message }

# A step that fails is a line of the result, and the next one goes on.
function Step([string]$title, [scriptblock]$body) {
  try { $null = & $body } catch { Check $title 'it comes about' (Get-Problem $_) $false }
}

# The names of the parameters are seen by the block: a caller uses none of them for something else.
function Wait-For([string]$awaited, [scriptblock]$condition, [int]$limit = 60, [int]$pause = 200) {
  $until = (Get-Date).AddSeconds($limit)
  while (-not (& $condition)) {
    if ((Get-Date) -gt $script:deadline) { throw "The time of the whole trial is over; awaited: $awaited" }
    if ((Get-Date) -gt $until) { throw "Not within $limit s: $awaited" }
    Start-Sleep -Milliseconds $pause
  }
}

function Complete($task, [int]$limit, [string]$awaited) {
  if (-not $task.Wait($limit * 1000)) { throw "Not within $limit s: $awaited" }
}

# --- files

function Get-Digest([string]$file) { (Get-FileHash -LiteralPath $file -Algorithm SHA512).Hash.ToLowerInvariant() }

# Without a byte order mark: the program parses these files as JSON.
function Write-Json([string]$file, $value) {
  [IO.File]::WriteAllText($file, (ConvertTo-Json $value -Compress), $utf8)
}

# One line for each file: its path and its content.
function Get-Inventory([string[]]$folders) {
  foreach ($folder in $folders) {
    Get-ChildItem -LiteralPath $folder -Recurse -File -Force |
      ForEach-Object { "$($_.FullName)|$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)" }
  }
}

# Every path in an app.asar, with "/". The file begins with four numbers of four bytes; the last is
# the length of the JSON that follows. Read without ConvertFrom-Json, which refuses two names that
# differ in their case alone.
function Get-PackedPaths([string]$archive) {
  $source = [IO.File]::OpenRead($archive)
  try {
    $reader = New-Object IO.BinaryReader($source)
    $null = $reader.ReadBytes(12)
    $head = [Text.Encoding]::UTF8.GetString($reader.ReadBytes($reader.ReadInt32()))
  } finally {
    $source.Dispose()
  }
  Add-Type -AssemblyName System.Web.Extensions
  $json = New-Object Web.Script.Serialization.JavaScriptSerializer
  $json.MaxJsonLength = [int]::MaxValue
  $json.RecursionLimit = 1000
  Get-PathsBelow '' $json.DeserializeObject($head)
}
function Get-PathsBelow([string]$above, $folder) {
  foreach ($entry in $folder['files'].GetEnumerator()) {
    $path = $above + $entry.Key
    $path
    if ($entry.Value.ContainsKey('files')) { Get-PathsBelow "$path/" $entry.Value }
  }
}

# --- processes

function Get-Program { Get-Process -Name 'Lingo Craft' -ErrorAction SilentlyContinue }
function Get-MainWindow {
  Get-Program | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
}
function Get-Remaining {
  Get-Process -Name 'Lingo Craft', 'Update' -ErrorAction SilentlyContinue
}

function Stop-ByForce {
  Disconnect-Page
  Get-Program | Stop-Process -Force -ErrorAction SilentlyContinue
  Wait-For 'the end of the program after it was ended by force' { @(Get-Program).Count -eq 0 } 20 50
}

# As a user closes it. When it does not end, the trial goes on without it.
function Close-Program([string]$when) {
  Disconnect-Page
  try {
    $open = Get-MainWindow
    if (-not $open) { throw 'There was no window to close' }
    if (-not $open.CloseMainWindow()) { throw 'The window did not take the request to close' }
    Wait-For 'the end of the program after its window was closed' { @(Get-Program).Count -eq 0 } 40
    $left = @(Get-Program).Count
    Check "closing the window $when" 'the program ends by itself' "$left processes left" ($left -eq 0)
  } catch {
    Check "closing the window $when" 'the program ends by itself' (Get-Problem $_) $false
    Stop-ByForce
  }
}

# --- the page, through the Chrome DevTools Protocol

function Get-PageAddress {
  try {
    $pages = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list" -TimeoutSec 3 -UseBasicParsing
  } catch {
    return $null # it does not listen yet
  }
  $pages | Where-Object { $_.type -eq 'page' -and $_.url -like 'file:*index.html*' } |
    Select-Object -First 1 -ExpandProperty webSocketDebuggerUrl
}

function Disconnect-Page {
  if ($script:socket) { $script:socket.Dispose() }
  $script:socket = $null
}

function Connect-Page {
  Disconnect-Page
  Wait-For 'the page of the program at the debugging port' {
    $script:address = Get-PageAddress
    $script:address
  } 60
  $script:socket = New-Object Net.WebSockets.ClientWebSocket
  $none = [Threading.CancellationToken]::None
  Complete ($script:socket.ConnectAsync([Uri]$script:address, $none)) 10 'the connection with the page'
  $null = Invoke-Page ([IO.File]::ReadAllText("$PSScriptRoot\pages.js") + "`n;true")
  $null = Invoke-Page 'trial.open()' 90
}

function Receive-Message([datetime]$until) {
  $buffer = New-Object byte[] 65536
  $whole = New-Object IO.MemoryStream
  do {
    $left = [int]($until - (Get-Date)).TotalMilliseconds
    $task = $script:socket.ReceiveAsync([ArraySegment[byte]]::new($buffer), [Threading.CancellationToken]::None)
    if ($left -le 0 -or -not $task.Wait($left)) {
      Disconnect-Page # a receiving that is given up leaves no way to go on
      throw 'The page did not answer in time'
    }
    if ($task.Result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) {
      Disconnect-Page
      throw 'The page has ended the connection'
    }
    $whole.Write($buffer, 0, $task.Result.Count)
  } until ($task.Result.EndOfMessage)
  ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($whole.ToArray()))
}

function Send-Command([string]$method, [hashtable]$parameters, [int]$limit) {
  if (-not $script:socket) { throw 'There is no connection with a page' }
  $script:message++
  $json = ConvertTo-Json @{ id = $script:message; method = $method; params = $parameters } -Depth 6 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $text = [Net.WebSockets.WebSocketMessageType]::Text
  $none = [Threading.CancellationToken]::None
  $sending = $script:socket.SendAsync([ArraySegment[byte]]::new($bytes), $text, $true, $none)
  Complete $sending 10 'sending to the page'
  $until = (Get-Date).AddSeconds($limit)
  do { $reply = Receive-Message $until } until ($reply.id -eq $script:message)
  if ($reply.error) { throw "${method}: $($reply.error.message)" }
  $reply.result
}

# The value of an expression in the page; a promise is awaited.
function Invoke-Page([string]$code, [int]$limit = 30) {
  $reply = Send-Command 'Runtime.evaluate' @{
    expression = $code; awaitPromise = $true; returnByValue = $true; userGesture = $true
  } $limit
  if ($reply.exceptionDetails) {
    $problem = $reply.exceptionDetails.exception.description
    if (-not $problem) { $problem = $reply.exceptionDetails.text }
    throw "In the page: $problem"
  }
  $reply.result.value
}

# A question of pages.js that gives its own verdict.
function Test-Page([string]$what, [string]$expected, [string]$code, [int]$limit = 60) {
  Step $what {
    $verdict = Invoke-Page $code $limit
    Check $what $expected $verdict.said (Test-True $verdict.holds)
  }
}

function Save-Picture([string]$name) {
  Step "the picture $name" {
    $shot = Send-Command 'Page.captureScreenshot' @{ format = 'jpeg'; quality = 85 } 30
    [IO.File]::WriteAllBytes("C:\out\$name.jpg", [Convert]::FromBase64String($shot.data))
  }
}

# The whole screen, for a program that has no debugging port.
function Save-Screen([string]$name) {
  Step "the picture $name" {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $size = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object Drawing.Bitmap($size.Width, $size.Height)
    $graphics = [Drawing.Graphics]::FromImage($picture)
    $graphics.CopyFromScreen($size.Location, [Drawing.Point]::Empty, $size.Size)
    $picture.Save("C:\out\$name.png", [Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $picture.Dispose()
  }
}

# --- Windows

Add-Type -IgnoreWarnings -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class TrialWindows {
  delegate bool Each(IntPtr window, IntPtr parameter);
  const uint AbortIfHung = 2;
  const uint SetTextMessage = 0x000C, GetTextMessage = 0x000D, QueryEndSession = 0x0011;
  const uint CommandMessage = 0x0111, ClickMessage = 0x00F5;

  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, string l, uint flags, uint limit, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, StringBuilder l, uint flags, uint limit, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint limit, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool ShutdownBlockReasonQuery(IntPtr window, StringBuilder reason, ref uint length);

  static string ClassOf(IntPtr window) {
    var name = new StringBuilder(256);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }

  // The dialog of Windows that one of these processes shows.
  public static IntPtr FindDialog(int[] processes) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr window, IntPtr parameter) {
      int process;
      GetWindowThreadProcessId(window, out process);
      if (Array.IndexOf(processes, process) < 0 || !IsWindowVisible(window) || ClassOf(window) != "#32770") return true;
      found = window;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  // The field for the name: 1152 in the dialog for a folder, in the box 1148 in the one for a file.
  static IntPtr FieldOf(IntPtr dialog) {
    IntPtr first = IntPtr.Zero, named = IntPtr.Zero;
    EnumChildWindows(dialog, delegate(IntPtr window, IntPtr parameter) {
      if (ClassOf(window) != "Edit" || !IsWindowVisible(window)) return true;
      if (first == IntPtr.Zero) first = window;
      for (IntPtr at = window; at != IntPtr.Zero && at != dialog; at = GetParent(at)) {
        int id = GetDlgCtrlID(at);
        if (id == 1152 || id == 1148) named = window;
      }
      return named == IntPtr.Zero;
    }, IntPtr.Zero);
    return named != IntPtr.Zero ? named : first;
  }

  // Writes the path, reads it back and presses the button. Returns what the field held.
  public static string Answer(IntPtr dialog, string path) {
    IntPtr field = FieldOf(dialog), result;
    if (field == IntPtr.Zero) return "(no field for a name)";
    SetForegroundWindow(dialog);
    SendMessageTimeout(field, SetTextMessage, IntPtr.Zero, path, AbortIfHung, 5000, out result);
    var text = new StringBuilder(1024);
    SendMessageTimeout(field, GetTextMessage, new IntPtr(text.Capacity), text, AbortIfHung, 5000, out result);
    if (text.ToString() != path) return text.ToString();
    IntPtr button = GetDlgItem(dialog, 1);
    if (button != IntPtr.Zero) PostMessage(button, ClickMessage, IntPtr.Zero, IntPtr.Zero);
    else PostMessage(dialog, CommandMessage, new IntPtr(1), IntPtr.Zero);
    return text.ToString();
  }

  // Asks a window as Windows does before it ends. "held|<reason>" when the window does not agree.
  public static string AskToEnd(IntPtr window) {
    IntPtr result;
    if (SendMessageTimeout(window, QueryEndSession, IntPtr.Zero, IntPtr.Zero, AbortIfHung, 10000, out result) == IntPtr.Zero)
      return "no answer|";
    uint length = 1024;
    var reason = new StringBuilder((int)length);
    bool there = ShutdownBlockReasonQuery(window, reason, ref length);
    return (result == IntPtr.Zero ? "held|" : "not held|") + (there ? reason.ToString() : "");
  }
}

// A folder that Windows takes for one of a cloud drive. The values are those of
// tests/fixtures/drive-cloud-root.ts.
public static class TrialDrive {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct Registration {
    public uint Size;
    [MarshalAs(UnmanagedType.LPWStr)] public string Provider;
    [MarshalAs(UnmanagedType.LPWStr)] public string Version;
    public IntPtr RootIdentity;
    public uint RootIdentityLength;
    public IntPtr FileIdentity;
    public uint FileIdentityLength;
    public Guid ProviderId;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct Policies {
    public uint Size;
    public ushort Hydration, HydrationModifier, Population, PopulationModifier;
    public uint InSync, HardLink, PlaceholderManagement;
  }
  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfRegisterSyncRoot(string root, ref Registration registration, ref Policies policies, uint flags);
  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfUnregisterSyncRoot(string root);

  public static int Register(string root, string name) {
    var registration = new Registration();
    registration.Size = (uint)Marshal.SizeOf(typeof(Registration));
    registration.Provider = name;
    registration.Version = "1";
    registration.ProviderId = Guid.NewGuid();
    var policies = new Policies();
    policies.Size = (uint)Marshal.SizeOf(typeof(Policies));
    policies.Hydration = 1;
    policies.HydrationModifier = 8;
    policies.Population = 3;
    policies.HardLink = 1;
    return CfRegisterSyncRoot(root, ref registration, ref policies, 0);
  }
  public static int Unregister(string root) { return CfUnregisterSyncRoot(root); }
}
'@

# Gives a path to the dialog of Windows that the program has opened.
function Complete-Dialog([string]$path) {
  Wait-For 'the dialog of Windows' {
    $script:dialog = [TrialWindows]::FindDialog([int[]]@(Get-Program | ForEach-Object { $_.Id }))
    $script:dialog -ne [IntPtr]::Zero
  } 30
  $held = ''
  for ($try = 0; $try -lt 5; $try++) {
    # It fills its own field once it has read the folder that it shows.
    Start-Sleep -Milliseconds 1500
    if (-not [TrialWindows]::IsWindow($script:dialog)) { return }
    $held = [TrialWindows]::Answer($script:dialog, $path)
    Start-Sleep -Milliseconds 1500
    if (-not [TrialWindows]::IsWindow($script:dialog)) { return }
  }
  throw "The dialog of Windows did not take the path $path; its field held: $held"
}
