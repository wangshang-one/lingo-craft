import { isEdition } from '../modules/resources'
import { refuseNewer } from './refusal'
import { isLanguage, parseStoredResult, speechText } from '../modules/speech'
import { parseAnchor } from '../modules/reader'
import { isRecordId } from '../modules/words'
import type {
  SpeakingResult,
  SpeakingStatus,
  SpeechErrorCode,
  SpeechLanguage,
  SpeechSource
} from '../../shared/contracts/speech'

// Speaking practice records (0089, following 0015/0017/0019/0021). Each recording
// is one attempt: it is saved first (status "pending"), and the assessment result
// is added when it arrives. A failed or interrupted assessment never becomes a
// score; trying again updates the same attempt. The host publishes verified recordings separately.

export interface SpeakingChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

export interface SpeakingRow {
  readonly sourceJson?: string | null
  readonly id: string
  readonly text: string
  readonly language: string
  readonly status: string
  readonly resultJson: string | null
  readonly error: string | null
  readonly durationMs: number
  readonly recording: string | null
  readonly digest: string | null
  readonly engine: string
  readonly createdAt: string
}

export interface SpeakingTransaction {
  validSource?(source: SpeechSource): boolean
  find(id: string): SpeakingRow | null
  insert(row: SpeakingRow, meta: SpeakingChangeMeta): void
  update(
    id: string,
    fields: Pick<SpeakingRow, 'status' | 'resultJson' | 'error' | 'engine'>,
    meta: SpeakingChangeMeta
  ): void
  listFor(text: string, language: string, limit: number): SpeakingRow[]
}

export interface SpeakingStore {
  transaction<T>(work: (tx: SpeakingTransaction) => T): T
}

export interface SpeakingRecord {
  readonly source?: SpeechSource
  readonly id: string
  readonly text: string
  readonly language: SpeechLanguage
  readonly status: SpeakingStatus
  readonly result: SpeakingResult | null
  readonly error: SpeechErrorCode | null
  readonly durationMs: number
  // File name inside this computer's recordings folder.
  readonly recording: string | null
  readonly digest: string | null
  readonly createdAt: string
}

const STATUSES: readonly SpeakingStatus[] = ['pending', 'assessed', 'no_speech']
export function parseSpeakingSource(input: unknown): SpeechSource | null {
  if (!input || typeof input !== 'object') return null
  const s = input as Record<string, unknown>,
    anchor = parseAnchor(s.anchor)
  if (
    !isRecordId(s.resourceId) ||
    !isRecordId(s.assetId) ||
    !isEdition(s.edition) ||
    !anchor ||
    anchor.kind !== 'pdf-text' ||
    !speechText(anchor.text) ||
    (s.name !== undefined && (typeof s.name !== 'string' || s.name.length > 500))
  )
    return null
  return {
    resourceId: s.resourceId,
    assetId: s.assetId,
    edition: s.edition,
    anchor,
    ...(typeof s.name === 'string' ? { name: s.name } : {})
  }
}
const ERRORS: readonly SpeechErrorCode[] = [
  'invalid_request',
  'encryption_unavailable',
  'not_configured',
  'unauthorized',
  'rate_limited',
  'network',
  'service_unavailable',
  'failed'
]
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const isAttemptId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value)
export const recordingName = (id: string) => `${id}.wav`

// Rows from another computer are read with the same care as input.
function toRecord(row: SpeakingRow): SpeakingRecord | null {
  if (!isLanguage(row.language) || !STATUSES.includes(row.status as SpeakingStatus)) return null
  let result: SpeakingResult | null = null
  let source: SpeechSource | null = null
  try {
    if (row.sourceJson) source = parseSpeakingSource(JSON.parse(row.sourceJson))
  } catch {
    /* Keep old or unknown provenance unavailable. */
  }
  if (row.resultJson) {
    try {
      result = parseStoredResult(JSON.parse(row.resultJson))
    } catch {
      result = null
    }
  }
  return {
    ...(source ? { source } : {}),
    id: row.id,
    text: row.text,
    language: row.language,
    status: row.status === 'assessed' && !result ? 'pending' : (row.status as SpeakingStatus),
    result,
    error: ERRORS.includes(row.error as SpeechErrorCode) ? (row.error as SpeechErrorCode) : null,
    durationMs: row.durationMs,
    recording: row.recording,
    digest: row.digest,
    createdAt: row.createdAt
  }
}

export type SpeakingOutcome =
  | { readonly kind: 'assessed'; readonly result: SpeakingResult; readonly engine: string }
  | { readonly kind: 'no_speech'; readonly engine: string }
  | { readonly kind: 'failed'; readonly error: SpeechErrorCode }

export function createSpeakingOperations(deps: {
  readonly store: SpeakingStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  const meta = (deviceId: string): SpeakingChangeMeta => ({
    deviceId,
    changeId: deps.newId(),
    at: deps.now().toISOString()
  })

  // Records a new attempt as pending. Repeating the same ID returns what exists.
  function begin(
    deviceId: string,
    input: unknown
  ):
    | { kind: 'created' | 'exists'; attempt: SpeakingRecord }
    | { kind: 'rejected'; reason: 'invalid_request' | 'not_found' } {
    const { id, text, language, durationMs, source, digest } = (input ?? {}) as Record<
      string,
      unknown
    >
    const target = speechText(text)
    const origin = source === undefined ? null : parseSpeakingSource(source)
    if (
      !isAttemptId(id) ||
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !target ||
      target !== text ||
      (source !== undefined &&
        (!origin || !origin.edition || speechText(origin.anchor.text) !== target)) ||
      !isLanguage(language) ||
      !Number.isSafeInteger(durationMs) ||
      (durationMs as number) < 0 ||
      (durationMs as number) > 31_000
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const existing = tx.find(id)
      if (existing) {
        const record = toRecord(existing)
        return record &&
          record.digest === digest &&
          record.text === target &&
          record.language === language &&
          record.durationMs === durationMs &&
          JSON.stringify(record.source ?? null) === JSON.stringify(origin)
          ? { kind: 'exists', attempt: record }
          : { kind: 'rejected', reason: 'invalid_request' }
      }
      if (origin && !tx.validSource?.(origin)) return { kind: 'rejected', reason: 'not_found' }
      const row: SpeakingRow = {
        sourceJson: origin ? JSON.stringify(origin) : null,
        id,
        text: target,
        language,
        status: 'pending',
        resultJson: null,
        error: null,
        durationMs: durationMs as number,
        recording: recordingName(id),
        digest,
        engine: '',
        createdAt: deps.now().toISOString()
      }
      tx.insert(row, meta(deviceId))
      return { kind: 'created', attempt: toRecord(row)! }
    })
  }

  // Adds what the assessment said. An attempt that was already assessed keeps its
  // result (a late duplicate answer never counts twice).
  function finish(deviceId: string, id: unknown, outcome: SpeakingOutcome): SpeakingRecord | null {
    if (!isAttemptId(id)) return null
    return deps.store.transaction((tx) => {
      const existing = tx.find(id)
      if (!existing) return null
      const current = toRecord(existing)
      if (!current || current.status !== 'pending') return current
      const fields =
        outcome.kind === 'assessed'
          ? {
              status: 'assessed',
              resultJson: JSON.stringify(outcome.result),
              error: null,
              engine: outcome.engine
            }
          : outcome.kind === 'no_speech'
            ? { status: 'no_speech', resultJson: null, error: null, engine: outcome.engine }
            : { status: 'pending', resultJson: null, error: outcome.error, engine: existing.engine }
      tx.update(id, fields, meta(deviceId))
      return toRecord({ ...existing, ...fields })
    })
  }

  function get(id: unknown): SpeakingRecord | null {
    if (!isAttemptId(id)) return null
    return deps.store.transaction((tx) => {
      const row = tx.find(id)
      return row ? toRecord(row) : null
    })
  }

  function list(text: unknown, language: unknown, limit = 10): SpeakingRecord[] | null {
    const target = speechText(text)
    if (!target || !isLanguage(language)) return null
    return deps.store.transaction((tx) =>
      tx.listFor(target, language, Math.min(Math.max(limit, 1), 50)).flatMap((row) => {
        const record = toRecord(row)
        return record ? [record] : []
      })
    )
  }

  return { begin: refuseNewer(begin), finish: refuseNewer(finish), get, list }
}
