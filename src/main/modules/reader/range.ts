// HTTP byte ranges for streaming registered files to the reader (0083). Audio
// seeking and PDF partial loading send `Range: bytes=start-end`.

export type ByteRange =
  | { readonly kind: 'whole' }
  | { readonly kind: 'partial'; readonly start: number; readonly end: number }
  | { readonly kind: 'unsatisfiable' }

// Only a single range is supported; anything else is served whole, which the
// standard allows. `end` is inclusive.
export function parseRange(header: string | null, size: number): ByteRange {
  if (!header) return { kind: 'whole' }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return { kind: 'whole' }
  if (size === 0) return { kind: 'unsatisfiable' }
  if (!match[1]) {
    // Suffix: the last N bytes.
    const length = Number(match[2])
    if (!Number.isSafeInteger(length) || length === 0) return { kind: 'unsatisfiable' }
    return { kind: 'partial', start: Math.max(0, size - length), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { kind: 'unsatisfiable' }
  if (start >= size || end < start) return { kind: 'unsatisfiable' }
  return { kind: 'partial', start, end: Math.min(end, size - 1) }
}
