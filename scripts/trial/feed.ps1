# The server of the trial, a process of its own inside Windows Sandbox, on 127.0.0.1 alone:
# - http, -Port: the releases of the lower version, answering as GitHub does;
# - https, -SecurePort: the official address of JMdict, and GitHub for the release before, whose feed
#   is there (the program is told to find both here).
# It listens with TcpListener: HttpListener asks Windows for rights to an address, and has no https
# without them.
# <Folder>\mode.txt says what the releases are: none (there is no release), give, or hold (half of
# the package, then nothing until the mode changes).
param(
  [Parameter(Mandatory = $true)][string]$Folder,
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$Repository,
  [int]$Port = 47831,
  [int]$SecurePort = 47832
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([Security.Principal.WindowsIdentity]::GetCurrent().Name.Split('\')[-1] -ne 'WDAGUtilityAccount') {
  throw 'This script runs in Windows Sandbox alone.'
}

$package = "Lingo-Craft-$Version.zip"
$releases = '/releases'
$script:mode = 'none'

function Get-Mode {
  try {
    $text = [IO.File]::ReadAllText("$Folder\mode.txt").Trim()
    if ('none', 'give', 'hold' -contains $text) { $script:mode = $text }
  } catch [IO.IOException] {
    # It is being written: the mode of before holds until the next look.
  }
  $script:mode
}

function Read-Path($stream) {
  $text = ''
  $buffer = New-Object byte[] 4096
  while (-not $text.Contains("`r`n`r`n")) {
    $count = $stream.Read($buffer, 0, $buffer.Length)
    if ($count -eq 0) { return $null }
    $text += [Text.Encoding]::ASCII.GetString($buffer, 0, $count)
  }
  $text.Split(' ')[1]
}

function Send-Head($stream, [string]$status, [long]$length, [string]$more = '') {
  $head = "HTTP/1.1 $status`r`nContent-Length: $length`r`nConnection: close`r`n$more`r`n"
  $bytes = [Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($bytes, 0, $bytes.Length)
}

function Send-File($stream, [string]$file, [bool]$mayHold) {
  $source = [IO.File]::OpenRead($file)
  try {
    Send-Head $stream '200 OK' $source.Length "Content-Type: application/octet-stream`r`n"
    $buffer = New-Object byte[] 262144
    $sent = 0
    while (($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $stream.Write($buffer, 0, $count)
      $sent += $count
      if ($mayHold -and $sent -ge $source.Length / 2 -and (Get-Mode) -eq 'hold') {
        [IO.File]::WriteAllText("$Folder\half.txt", "$sent")
        while ((Get-Mode) -eq 'hold') { Start-Sleep -Milliseconds 100 }
      }
    }
  } finally {
    $source.Dispose()
  }
}

function Send-Answer($stream, [string]$path, [bool]$secure) {
  $now = Get-Mode
  $way = if ($secure) { 'https' } else { 'http' }
  Add-Content -LiteralPath "$Folder\requests.txt" -Value "$(Get-Date -Format HH:mm:ss.fff) $now $way $path"
  $place = if ($secure) { "$Repository$releases" } else { $releases }
  $site = if ($secure) { 'https://github.com' } else { "http://127.0.0.1:$Port" }
  $own = "$place/download/v$Version"
  # The names of a release are exact on GitHub, so another case finds nothing here either.
  if ($secure -and $path -ceq '/pub/Nihongo/JMdict_e.gz') {
    Send-File $stream "$Folder\JMdict_e.gz" $false
  } elseif ($now -eq 'none') {
    Send-Head $stream '404 Not Found' 0
  } elseif ($path -ceq "$place/latest/download/latest.json") {
    Send-Head $stream '302 Found' 0 "Location: $site$own/latest.json`r`n"
  } elseif ($path -ceq "$own/latest.json") {
    Send-File $stream "$Folder\latest.json" $false
  } elseif ($path -ceq "$own/$package") {
    Send-File $stream "$Folder\$package" $true
  } else {
    Send-Head $stream '404 Not Found' 0
  }
}

function Receive-Client($listener, [bool]$secure) {
  $client = $listener.AcceptTcpClient()
  try {
    # A connection that says nothing must not hold the next one for long.
    $client.ReceiveTimeout = 3000
    $client.SendTimeout = 60000
    $stream = $client.GetStream()
    if ($secure) {
      $stream = New-Object Net.Security.SslStream($stream, $false)
      $stream.AuthenticateAsServer($certificate, $false, [Security.Authentication.SslProtocols]::Tls12, $false)
    }
    $path = Read-Path $stream
    if ($path) { Send-Answer $stream $path $secure }
    $stream.Flush()
    $client.Client.Shutdown([Net.Sockets.SocketShutdown]::Send)
  } catch {
    # The program was ended while it was served, which is one of the cases.
    Add-Content -LiteralPath "$Folder\requests.txt" -Value "   ended: $($_.Exception.GetBaseException().Message)"
  } finally {
    $client.Close()
  }
}

$certificate = New-SelfSignedCertificate -DnsName 'www.edrdg.org' -CertStoreLocation 'Cert:\CurrentUser\My' `
  -Provider 'Microsoft Enhanced RSA and AES Cryptographic Provider' -KeySpec KeyExchange
$plain = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
$tls = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $SecurePort)
$plain.Start()
$tls.Start()
[IO.File]::WriteAllText("$Folder\ready.txt", 'ready')
while ($true) {
  if ($plain.Pending()) { Receive-Client $plain $false }
  elseif ($tls.Pending()) { Receive-Client $tls $true }
  else { Start-Sleep -Milliseconds 20 }
}
