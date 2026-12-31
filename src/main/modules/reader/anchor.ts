import type { ReaderAnchor } from '../../../shared/contracts/reader'

// Limits for anchors arriving from pages or from other computers (0083).
export const ANCHOR_LIMITS = {
  pages: 100_000,
  labelLength: 64,
  textLength: 4_000,
  rects: 64,
  // 48 hours of audio.
  seconds: 172_800
} as const

const plainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const page = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= ANCHOR_LIMITS.pages

const label = (value: unknown): value is string | undefined =>
  value === undefined ||
  (typeof value === 'string' && value.length > 0 && value.length <= ANCHOR_LIMITS.labelLength)

const seconds = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= ANCHOR_LIMITS.seconds

const fraction = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

// Rounded so that the same position always serializes the same way.
const round = (value: number, digits: number) => {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function rect(value: unknown): readonly [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(fraction)) return null
  const [left, top, width, height] = value as number[]
  if (left + width > 1.0001 || top + height > 1.0001) return null
  return [round(left, 4), round(top, 4), round(width, 4), round(height, 4)]
}

// Returns a normalized copy, or null for anything that is not a valid anchor.
// Unknown kinds are rejected: a newer app's anchor is kept by its sync record,
// not reinterpreted here.
export function parseAnchor(value: unknown): ReaderAnchor | null {
  if (!plainObject(value)) return null
  if (value.kind === 'pdf-page') {
    if (!page(value.page) || !label(value.pageLabel)) return null
    return value.pageLabel === undefined
      ? { kind: 'pdf-page', page: value.page }
      : { kind: 'pdf-page', page: value.page, pageLabel: value.pageLabel }
  }
  if (value.kind === 'pdf-text') {
    if (!page(value.page) || !label(value.pageLabel)) return null
    if (
      typeof value.text !== 'string' ||
      !value.text.trim() ||
      value.text.length > ANCHOR_LIMITS.textLength
    )
      return null
    if (
      !Array.isArray(value.rects) ||
      !value.rects.length ||
      value.rects.length > ANCHOR_LIMITS.rects
    )
      return null
    const rects = value.rects.map(rect)
    if (rects.some((item) => !item)) return null
    return {
      kind: 'pdf-text',
      page: value.page,
      ...(value.pageLabel === undefined ? {} : { pageLabel: value.pageLabel }),
      text: value.text,
      rects: rects as (readonly [number, number, number, number])[]
    }
  }
  if (value.kind === 'audio-time') {
    if (!seconds(value.start)) return null
    if (value.end === undefined) return { kind: 'audio-time', start: round(value.start, 3) }
    if (!seconds(value.end) || value.end < value.start) return null
    return { kind: 'audio-time', start: round(value.start, 3), end: round(value.end, 3) }
  }
  return null
}

// A reading position is where to reopen: a page for PDFs, a point for audio.
export function parsePosition(value: unknown, kind: 'pdf' | 'audio'): ReaderAnchor | null {
  const anchor = parseAnchor(value)
  if (!anchor) return null
  if (kind === 'pdf') return anchor.kind === 'pdf-page' ? anchor : null
  return anchor.kind === 'audio-time' && anchor.end === undefined ? anchor : null
}
