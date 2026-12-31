import type { EntrySource } from '../../../shared/contracts/words'

// Language entries and saved words (0086, design 0061/0063). Pure checks only.

export const WORD_LIMITS = { headword: 100, reading: 100, excerptText: 4000 } as const
const DIGEST = /^[0-9a-f]{64}$/
const REQUEST = /^[A-Za-z0-9-]{8,64}$/
const ID = /^[A-Za-z0-9-]{1,64}$/

export interface EntryInput {
  readonly language: 'ja'
  readonly headword: string
  readonly reading: string
  readonly source: EntrySource | null
}

const text = (value: unknown, limit: number): string | null => {
  if (typeof value !== 'string') return null
  const result = value.normalize('NFC').trim()
  return result && result.length <= limit && !/[\u0000-\u001f]/.test(result) ? result : null
}

export function parseSource(value: unknown): EntrySource | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object') return undefined
  const { kind, sourceId, packDigest } = value as Record<string, unknown>
  if (kind !== 'jmdict' || !Number.isSafeInteger(sourceId) || (sourceId as number) < 1)
    return undefined
  if (typeof packDigest !== 'string' || !DIGEST.test(packDigest)) return undefined
  return { kind, sourceId: sourceId as number, packDigest }
}

// Returns the checked entry, or null when anything is off.
export function parseEntryInput(value: unknown): EntryInput | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.language !== 'ja') return null
  const headword = text(raw.headword, WORD_LIMITS.headword)
  const reading = text(raw.reading, WORD_LIMITS.reading)
  const source = parseSource(raw.source)
  if (!headword || !reading || source === undefined) return null
  return { language: 'ja', headword, reading, source }
}

export const isRequestId = (value: unknown): value is string =>
  typeof value === 'string' && REQUEST.test(value)
export const isRecordId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value)

// The parts that make an entry's ID stable across computers: the same library and
// the same JMdict number always give the same ID (hashed by the caller).
export const entryIdentity = (libraryId: string, source: EntrySource) => [
  'entry',
  libraryId,
  source.kind,
  String(source.sourceId)
]
export const saveIdentity = (entryId: string) => ['entry-save', entryId]
export const excerptIdentity = (libraryId: string, requestId: string) => [
  'excerpt',
  libraryId,
  requestId
]
export const encounterIdentity = (libraryId: string, requestId: string) => [
  'encounter',
  libraryId,
  requestId
]
