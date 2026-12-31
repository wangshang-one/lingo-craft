import type {
  ExampleSaveRequest,
  ExampleTarget,
  WordExample
} from '../../../shared/contracts/words'
import { isRecordId, isRequestId, parseEntryInput } from './entry'

const text = (value: unknown, limit = 2000): string | null => {
  if (typeof value !== 'string') return null
  const normalized = value.normalize('NFC').trim()
  return normalized &&
    normalized.length <= limit &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(normalized)
    ? normalized
    : null
}
export function parseExampleTarget(value: unknown): ExampleTarget | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.kind === 'entry' && isRecordId(raw.entryId))
    return { kind: 'entry', entryId: raw.entryId }
  if (raw.kind === 'dictionary') {
    const entry = parseEntryInput(raw.entry)
    return entry?.source ? { kind: 'dictionary', entry } : null
  }
  return null
}

export function parseExampleSave(value: unknown): ExampleSaveRequest | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const target = parseExampleTarget(raw.target)
  const model = text(raw.model, 100)
  if (
    !isRequestId(raw.requestId) ||
    !target ||
    !model ||
    typeof raw.addToWords !== 'boolean' ||
    !Array.isArray(raw.examples) ||
    !raw.examples.length ||
    raw.examples.length > 20
  )
    return null
  const examples = []
  for (const item of raw.examples) {
    if (!item || typeof item !== 'object') return null
    const example = item as Record<string, unknown>
    const ja = text(example.ja)
    const reading = example.reading === null ? null : text(example.reading)
    const zh = example.zh === null ? null : text(example.zh)
    if (
      !ja ||
      (example.reading !== null && !reading) ||
      (example.zh !== null && !zh) ||
      typeof example.edited !== 'boolean'
    )
      return null
    examples.push({ ja, reading, zh, edited: example.edited })
  }
  return { requestId: raw.requestId, target, model, addToWords: raw.addToWords, examples }
}

// Synced rows are validated on read; no model output can become arbitrary data.
export function parseStoredExample(value: unknown): WordExample | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (
    !isRecordId(raw.id) ||
    !isRecordId(raw.entryId) ||
    !text(raw.ja) ||
    (raw.reading !== null && !text(raw.reading)) ||
    (raw.zh !== null && !text(raw.zh)) ||
    !['ai', 'user'].includes(String(raw.source)) ||
    (raw.model !== null && !text(raw.model, 100)) ||
    typeof raw.edited !== 'boolean' ||
    typeof raw.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.createdAt))
  )
    return null
  return {
    id: raw.id,
    entryId: raw.entryId,
    ja: raw.ja as string,
    reading: raw.reading as string | null,
    zh: raw.zh as string | null,
    source: raw.source as 'ai' | 'user',
    model: raw.model as string | null,
    edited: raw.edited,
    createdAt: raw.createdAt
  }
}
