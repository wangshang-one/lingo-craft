// Test-only, deliberately small plaintext MDict writer. Never a product export API.
// Layout reference (no upstream implementation copied):
// https://github.com/zhansliu/writemdict/blob/2174d9fa799bde7472a125bf04979fbfc6506407/fileformat.md
// v1 framing is additionally checked against the installed reader's documented layout.
import { deflateSync } from 'node:zlib'

export function adler32(bytes) {
  let a = 1
  let b = 0
  for (const byte of bytes) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function integer(value, width, little = false) {
  const bytes = Buffer.alloc(width)
  if (width === 8) bytes.writeBigUInt64BE(BigInt(value))
  else if (width === 4 && little) bytes.writeUInt32LE(value)
  else bytes.writeUIntBE(value, 0, width)
  return bytes
}

function envelope(raw, compression) {
  return Buffer.concat([
    Buffer.from([compression === 'zlib' ? 2 : 0, 0, 0, 0]),
    integer(adler32(raw), 4),
    compression === 'zlib' ? deflateSync(raw) : raw
  ])
}

function groups(items, size) {
  const result = []
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size))
  return result
}

export function makeDictionary(input, options = {}) {
  const {
    version = '2.0',
    encoding = 'UTF-8',
    compression = 'zlib',
    resource = false,
    keyBlockSize = 2,
    recordBlockSize = 3,
    splitRecordAt,
    caseSensitive = 'Yes',
    stripKey = 'No',
    encrypted = '0'
  } = options
  if (!['1.2', '2.0'].includes(version)) throw new Error('test writer version')
  if (version === '1.2' && compression !== 'none') throw new Error('v1 test scope')
  if (!input.length || keyBlockSize < 1 || recordBlockSize < 1) throw new Error('test geometry')
  const wide = resource || encoding === 'UTF-16'
  const nodeEncoding = wide ? 'utf16le' : 'utf8'
  const unit = wide ? 2 : 1
  const width = version === '2.0' ? 8 : 4
  const number = (value) => integer(value, width)
  const terminator = Buffer.alloc(unit)
  const text = (value) => Buffer.from(value, nodeEncoding)
  // Fixed text order for these BMP keys; preserve duplicate insertion order.
  const entries = input
    .map((entry) => ({ ...entry }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  let position = 0
  for (const entry of entries) {
    entry.offset = position
    entry.bytes = resource ? Buffer.from(entry.body) : Buffer.concat([text(entry.body), terminator])
    position += entry.bytes.length
  }
  const recordRaw = groups(entries, recordBlockSize).map((group) =>
    Buffer.concat(group.map((entry) => entry.bytes))
  )
  if (splitRecordAt !== undefined) {
    const all = Buffer.concat(recordRaw)
    if (splitRecordAt <= 0 || splitRecordAt >= all.length) throw new Error('test split')
    recordRaw.splice(
      0,
      recordRaw.length,
      all.subarray(0, splitRecordAt),
      all.subarray(splitRecordAt)
    )
  }
  const records = recordRaw.map((raw) => envelope(raw, compression))
  const keyGroups = groups(entries, keyBlockSize)
  const keyRaw = keyGroups.map((group) =>
    Buffer.concat(group.flatMap((entry) => [number(entry.offset), text(entry.key), terminator]))
  )
  const keys = keyRaw.map((raw) => envelope(raw, compression))
  const summaryText = (key) => {
    const encoded = text(key)
    return Buffer.concat([
      integer(encoded.length / unit, version === '2.0' ? 2 : 1),
      encoded,
      ...(version === '2.0' ? [terminator] : [])
    ])
  }
  const keyInfoRaw = Buffer.concat(
    keyGroups.map((group, index) =>
      Buffer.concat([
        number(group.length),
        summaryText(group[0].key),
        summaryText(group.at(-1).key),
        number(keys[index].length),
        number(keyRaw[index].length)
      ])
    )
  )
  const keyInfo = version === '2.0' ? envelope(keyInfoRaw, 'zlib') : keyInfoRaw
  const attributes = {
    GeneratedByEngineVersion: version,
    RequiredEngineVersion: version,
    Encrypted: encrypted,
    Encoding: wide ? 'UTF-16' : encoding,
    Format: resource ? '' : 'Html',
    KeyCaseSensitive: caseSensitive,
    StripKey: stripKey,
    Title: 'Lingo Craft synthetic fixture',
    Description: 'Original test content; no external dictionary'
  }
  const header = Buffer.from(
    `<${resource ? 'Library_Data' : 'Dictionary'} ${Object.entries(attributes)
      .map(([key, value]) => `${key}="${value}"`)
      .join(' ')}/>\0`,
    'utf16le'
  )
  const headerSection = Buffer.concat([
    integer(header.length, 4),
    header,
    integer(adler32(header), 4, true)
  ])
  const keyHeader = Buffer.concat([
    number(keys.length),
    number(entries.length),
    ...(version === '2.0' ? [number(keyInfoRaw.length)] : []),
    number(keyInfo.length),
    number(Buffer.concat(keys).length)
  ])
  const recordInfo = Buffer.concat(
    records.flatMap((block, index) => [number(block.length), number(recordRaw[index].length)])
  )
  const recordHeader = Buffer.concat([
    number(records.length),
    number(entries.length),
    number(recordInfo.length),
    number(Buffer.concat(records).length)
  ])
  const keyHeaderSection = Buffer.concat([
    keyHeader,
    ...(version === '2.0' ? [integer(adler32(keyHeader), 4)] : [])
  ])
  const keyInfoOffset = headerSection.length + keyHeaderSection.length
  const firstKeyOffset = keyInfoOffset + keyInfo.length
  const firstRecordOffset =
    firstKeyOffset + Buffer.concat(keys).length + recordHeader.length + recordInfo.length
  return {
    bytes: Buffer.concat([
      headerSection,
      keyHeaderSection,
      keyInfo,
      ...keys,
      recordHeader,
      recordInfo,
      ...records
    ]),
    entries,
    checksums: {
      header: headerSection.length - 4,
      ...(version === '2.0'
        ? { keyHeader: headerSection.length + keyHeader.length, keyInfo: keyInfoOffset + 4 }
        : {}),
      keyBlock: firstKeyOffset + 4,
      recordBlock: firstRecordOffset + 4
    },
    firstRecordOffset,
    keyBlocks: keys.length,
    recordBlocks: records.length
  }
}

export const textEntries = [
  { key: 'apple', body: '<p>A synthetic English entry.</p>' },
  { key: 'bank', body: '<p>Test meaning one: river edge.</p>' },
  { key: 'bank', body: '<p>Test meaning two: financial service.</p>' },
  {
    key: 'garden',
    body: '<p>庭。<img src="images/petal.png"><a href="sound://tone.wav">音</a></p>'
  },
  { key: 'redirect', body: '@@@LINK=apple' },
  { key: '桜', body: '<p>さくら / cherry blossom 🌸</p>' },
  { key: '語', body: '<div class="word" style="color:red">ことば<script>neverRun()</script></div>' }
]

export const resourceEntries = [
  { key: '\\images\\petal.png', body: Buffer.from([137, 80, 78, 71, 0, 255, 10, 13, 0, 7]) },
  { key: '\\style.css', body: Buffer.from('.word { color: red; }\n') },
  { key: '\\tone.wav', body: Buffer.from([82, 73, 70, 70, 0, 255, 128, 0, 87, 65, 86, 69]) }
]
