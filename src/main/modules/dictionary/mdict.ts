// Rules for MDict (MDX/MDD) dictionaries that do not depend on the parser (0085).
// The parser (js-mdict) is wrapped on the host side; these checks run before and
// around it so that broken files are refused early and no record is cut short.

export function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (const byte of bytes) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

export interface MdictHeader {
  readonly kind: 'mdx' | 'mdd'
  readonly version: number
  readonly encoding: string
  readonly title: string
  readonly description: string
  readonly caseSensitive: boolean
  readonly stripKey: boolean
}

export type HeaderProblem =
  | 'too_short'
  | 'header_size'
  | 'checksum'
  | 'not_mdict'
  | 'unsupported_version'
  | 'protected'
  | 'unsupported_encoding'

export const MAX_HEADER_BYTES = 1024 * 1024
const ENCODINGS = new Set(['utf-8', 'utf-16', 'gbk', 'gb2312', 'gb18030', 'big5'])

function attributes(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const match of text.matchAll(/([A-Za-z_][\w.-]*)\s*=\s*"([^"]*)"/g))
    if (!Object.hasOwn(result, match[1])) result[match[1]] = decodeEntities(match[2])
  return result
}

const decodeEntities = (value: string) =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')

const yes = (value: string | undefined, fallback: boolean) =>
  value === undefined ? fallback : /^(yes|true|1)$/i.test(value.trim())

// Checks the file header (first bytes of the file). `head` must hold at least the
// declared header plus its checksum. Encrypted record blocks (register code) are
// refused; key-index encryption (type 2) is handled by the parser.
export function parseHeader(
  head: Uint8Array
): { ok: true; header: MdictHeader; size: number } | { ok: false; problem: HeaderProblem } {
  if (head.length < 8) return { ok: false, problem: 'too_short' }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const length = view.getUint32(0, false)
  if (length < 2 || length > MAX_HEADER_BYTES || length % 2)
    return { ok: false, problem: 'header_size' }
  if (head.length < length + 8) return { ok: false, problem: 'too_short' }
  const raw = head.subarray(4, 4 + length)
  if (view.getUint32(4 + length, true) !== adler32(raw)) return { ok: false, problem: 'checksum' }
  const text = new TextDecoder('utf-16le').decode(raw).replace(/\0+$/, '')
  const root = /^\s*<(Dictionary|Library_Data)\b/.exec(text)?.[1]
  if (!root) return { ok: false, problem: 'not_mdict' }
  const attrs = attributes(text)
  const version = Number.parseFloat(attrs.GeneratedByEngineVersion ?? '')
  if (!(version >= 1 && version < 3)) return { ok: false, problem: 'unsupported_version' }
  const encrypted = (attrs.Encrypted ?? '0').trim()
  const flags = /^yes$/i.test(encrypted) ? 1 : Number.parseInt(encrypted || '0', 10) || 0
  if (flags & 1) return { ok: false, problem: 'protected' }
  const kind = root === 'Library_Data' ? 'mdd' : 'mdx'
  const encoding = kind === 'mdd' ? 'utf-16' : (attrs.Encoding || 'UTF-8').trim().toLowerCase()
  if (!ENCODINGS.has(encoding)) return { ok: false, problem: 'unsupported_encoding' }
  return {
    ok: true,
    size: length + 8,
    header: {
      kind,
      version,
      encoding,
      title: (attrs.Title ?? '').trim().slice(0, 200),
      description: (attrs.Description ?? '').trim().slice(0, 2000),
      // MDict's own defaults: keys are case-insensitive, punctuation is not stripped.
      caseSensitive: yes(attrs.KeyCaseSensitive, false),
      stripKey: yes(attrs.StripKey, false)
    }
  }
}

export interface RecordBlock {
  // Offset of the block's first byte in the unpacked record stream, and its size.
  readonly start: number
  readonly size: number
}

export interface RecordSegment {
  readonly block: number
  // Absolute offsets in the unpacked stream; `end` is exclusive.
  readonly start: number
  readonly end: number
}

// Splits [start, end) at block boundaries, so a record that continues into the
// next block is read in full instead of being cut at the first block's end.
// Returns null when the range does not lie inside the blocks.
export function planSegments(
  start: number,
  end: number,
  blocks: readonly RecordBlock[]
): RecordSegment[] | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start)
    return null
  if (start === end) return []
  let low = 0
  let high = blocks.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (blocks[mid].start <= start) low = mid + 1
    else high = mid - 1
  }
  let index = low - 1
  const segments: RecordSegment[] = []
  let position = start
  while (position < end) {
    const block = blocks[index]
    if (!block || position < block.start || position >= block.start + block.size) return null
    const segmentEnd = Math.min(end, block.start + block.size)
    segments.push({ block: index, start: position, end: segmentEnd })
    position = segmentEnd
    index++
  }
  return segments
}

// Lookup form of a key: NFKC, and katakana → hiragana so both kana match; lower
// case unless the dictionary says keys are case sensitive; spaces and punctuation
// removed when the dictionary strips keys.
export function foldDictionaryKey(
  key: string,
  options: { readonly caseSensitive: boolean; readonly stripKey: boolean }
): string {
  let value = key.normalize('NFKC').trim()
  if (!options.caseSensitive) value = value.toLowerCase()
  if (options.stripKey) value = value.replace(/[\s\p{P}]/gu, '')
  return value.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
}

export const MAX_REDIRECTS = 5

// A record of the form "@@@LINK=word" sends the reader to another entry.
export function redirectTarget(text: string): string | null {
  const match = /^@@@LINK=([^\r\n]+)\s*$/.exec(text.replace(/\0+$/, '').trim())
  return match ? match[1].trim() : null
}

// MDD resource keys look like "\images\a.png". Page addresses use "images/a.png".
// Returns null for anything that tries to leave the dictionary's own files.
export function resourceKey(path: string): string | null {
  let value: string
  try {
    value = decodeURIComponent(path)
  } catch {
    return null
  }
  value = value.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!value || value.length > 512 || /[\0:]/.test(value)) return null
  const parts = value.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return `\\${parts.join('\\')}`
}

export const foldResourceKey = (key: string) => key.toLowerCase()
