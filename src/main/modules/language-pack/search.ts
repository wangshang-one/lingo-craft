import type { JmdictEntry } from './jmdict'

// Lookup keys for the base language pack (0084). Writings and readings are folded
// the same way, so カタカナ, ひらがな, full-width letters and capitals all match:
// NFKC, lower case, then katakana to hiragana (ヴ, ヵ, ヶ included; ー is kept).
export function foldKey(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
}

export const MAX_QUERY_LENGTH = 64
export function englishQuery(value: string): string | null {
  if (!/^[a-z][a-z0-9\s'-]*$/i.test(value)) return null
  const words = value.toLowerCase().match(/[a-z0-9]+/g) ?? []
  if (!words.length || words.length > 8) return null
  return words.map((word) => `"${word}"*`).join(' AND ')
}

// Returns the folded query, or null when there is nothing sensible to look up.
export function parseQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const folded = foldKey(value)
  if (!folded || folded.length > MAX_QUERY_LENGTH || /[\u0000-\u001f]/.test(folded)) return null
  return folded
}

// JMdict priority tags that mark the commonly used words (news1, ichi1, spec1/2, gai1).
const COMMON = new Set(['news1', 'ichi1', 'spec1', 'spec2', 'gai1'])
export const isCommon = (priority: readonly string[]): boolean =>
  priority.some((tag) => COMMON.has(tag))

export function entryIsCommon(entry: JmdictEntry): boolean {
  return (
    entry.writings.some((writing) => isCommon(writing.priority)) ||
    entry.readings.some((reading) => isCommon(reading.priority))
  )
}

// Distinct folded keys of one entry: 0 = written form, 1 = reading.
export function entryKeys(entry: JmdictEntry): { key: string; kind: 0 | 1 }[] {
  const keys = new Map<string, 0 | 1>()
  for (const writing of entry.writings) keys.set(`0:${foldKey(writing.text)}`, 0)
  for (const reading of entry.readings) keys.set(`1:${foldKey(reading.text)}`, 1)
  return [...keys].map(([tagged, kind]) => ({ key: tagged.slice(2), kind }))
}
