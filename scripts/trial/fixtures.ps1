# What the program is given in the trial: a PDF, an MDict dictionary and a language pack, all made
# here and as small as the program takes them. ASCII only: Windows PowerShell 5.1 reads this file.

function Join-Bytes([object[]]$parts) {
  $all = New-Object 'Collections.Generic.List[byte]'
  foreach ($part in $parts) { $all.AddRange([byte[]]$part) }
  , $all.ToArray()
}

# Big-endian, as MDict writes its numbers.
function Get-NumberBytes([uint64]$value, [int]$width) {
  $bytes = [BitConverter]::GetBytes($value)
  [Array]::Reverse($bytes)
  , [byte[]]($bytes[(8 - $width)..7])
}

function Get-Adler([byte[]]$raw) {
  [long]$a = 1
  [long]$b = 0
  foreach ($byte in $raw) {
    $a = ($a + $byte) % 65521
    $b = ($b + $a) % 65521
  }
  $b * 65536 + $a
}

function Get-Ascii([string]$text) { , [Text.Encoding]::ASCII.GetBytes($text) }

# One page in Helvetica, a font that the file names and does not hold.
function New-TrialPdf {
  $content = 'BT /F1 24 Tf 72 760 Td (Lingo trial page) Tj ET'
  $objects = @(
    '<< /Type /Catalog /Pages 2 0 R >>'
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>'
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
    "<< /Length $($content.Length) >>`nstream`n$content`nendstream"
  )
  $pdf = "%PDF-1.7`n"
  $offsets = @()
  for ($index = 0; $index -lt $objects.Count; $index++) {
    $offsets += $pdf.Length
    $pdf += "$($index + 1) 0 obj`n$($objects[$index])`nendobj`n"
  }
  $xref = $pdf.Length
  $size = $objects.Count + 1
  $pdf += "xref`n0 $size`n0000000000 65535 f `n"
  foreach ($offset in $offsets) { $pdf += ('{0:D10} 00000 n ' -f $offset) + "`n" }
  $pdf += "trailer`n<< /Size $size /Root 1 0 R >>`nstartxref`n$xref`n%%EOF`n"
  Get-Ascii $pdf
}

function Compress-Zlib([byte[]]$raw) {
  $memory = New-Object IO.MemoryStream
  $deflate = New-Object IO.Compression.DeflateStream($memory, [IO.Compression.CompressionMode]::Compress, $true)
  $deflate.Write($raw, 0, $raw.Length)
  $deflate.Dispose()
  $head = [byte[]](0x78, 0x9C)
  $check = Get-NumberBytes (Get-Adler $raw) 4
  Join-Bytes @($head, $memory.ToArray(), $check)
}

function New-MdictBlock([byte[]]$raw) {
  $kind = [byte[]](2, 0, 0, 0)
  $check = Get-NumberBytes (Get-Adler $raw) 4
  $packed = Compress-Zlib $raw
  Join-Bytes @($kind, $check, $packed)
}

# Two entries, one block of keys and one of texts. The layout is that of tests/mdict-fixtures.mjs.
function New-TrialDictionary {
  $keys = 'lingoagain', 'lingotrial'
  $texts = '<p>Another entry.</p>', '<p>The dictionary of the trial answers.</p>'
  $zero = [byte[]](, 0)
  $first = Get-Ascii $keys[0]
  $last = Get-Ascii $keys[1]
  $firstText = Join-Bytes @((Get-Ascii $texts[0]), $zero)
  $lastText = Join-Bytes @((Get-Ascii $texts[1]), $zero)

  $keyRaw = Join-Bytes @(
    (Get-NumberBytes 0 8), $first, $zero, (Get-NumberBytes $firstText.Length 8), $last, $zero)
  $keyBlock = New-MdictBlock $keyRaw
  $infoRaw = Join-Bytes @(
    (Get-NumberBytes 2 8),
    (Get-NumberBytes $first.Length 2), $first, $zero,
    (Get-NumberBytes $last.Length 2), $last, $zero,
    (Get-NumberBytes $keyBlock.Length 8), (Get-NumberBytes $keyRaw.Length 8))
  $info = New-MdictBlock $infoRaw
  $keyHeader = Join-Bytes @(
    (Get-NumberBytes 1 8), (Get-NumberBytes 2 8), (Get-NumberBytes $infoRaw.Length 8),
    (Get-NumberBytes $info.Length 8), (Get-NumberBytes $keyBlock.Length 8))

  $recordRaw = Join-Bytes @($firstText, $lastText)
  $recordBlock = New-MdictBlock $recordRaw
  $recordHeader = Join-Bytes @(
    (Get-NumberBytes 1 8), (Get-NumberBytes 2 8), (Get-NumberBytes 16 8),
    (Get-NumberBytes $recordBlock.Length 8),
    (Get-NumberBytes $recordBlock.Length 8), (Get-NumberBytes $recordRaw.Length 8))

  $attributes = 'GeneratedByEngineVersion="2.0" RequiredEngineVersion="2.0" Encrypted="0" ' +
    'Encoding="UTF-8" Format="Html" KeyCaseSensitive="Yes" StripKey="No" ' +
    'Title="Lingo Craft trial" Description="Made for the trial"'
  $header = [Text.Encoding]::Unicode.GetBytes("<Dictionary $attributes/>" + [char]0)
  $headerCheck = Get-NumberBytes (Get-Adler $header) 4
  [Array]::Reverse($headerCheck) # this one number alone is little-endian

  Join-Bytes @(
    (Get-NumberBytes $header.Length 4), $header, $headerCheck,
    $keyHeader, (Get-NumberBytes (Get-Adler $keyHeader) 4),
    $info, $keyBlock, $recordHeader, $recordBlock)
}

# JMdict with one entry (to eat), as the official address gives it: XML in gzip.
function New-TrialPack {
  $xml = '<?xml version="1.0" encoding="UTF-8"?>' + "`n" +
    '<!DOCTYPE JMdict [<!ELEMENT JMdict (entry*)>]>' + "`n" +
    '<!-- JMdict created: 2026-12-31 -->' + "`n" +
    '<JMdict><entry><ent_seq>1358280</ent_seq>' +
    '<k_ele><keb>&#x98DF;&#x3079;&#x308B;</keb></k_ele>' +
    '<r_ele><reb>&#x305F;&#x3079;&#x308B;</reb></r_ele>' +
    '<sense><pos>v1</pos><gloss>a word of the trial</gloss></sense>' +
    '</entry></JMdict>'
  $raw = Get-Ascii $xml
  $memory = New-Object IO.MemoryStream
  $gzip = New-Object IO.Compression.GZipStream($memory, [IO.Compression.CompressionMode]::Compress, $true)
  $gzip.Write($raw, 0, $raw.Length)
  $gzip.Dispose()
  , $memory.ToArray()
}
