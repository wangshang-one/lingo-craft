import type { ReviewChoice, ReviewContext, ReviewKind } from '../../../shared/contracts/review'
import { parsePrompt, type Prompt } from './prompt'

export const KINDS: readonly ReviewKind[] = ['recognition', 'recall', 'listening']
export const isKind = (value: unknown): value is ReviewKind => KINDS.includes(value as ReviewKind)
export interface ExercisePrompt extends Prompt {
  readonly version?: 2
  readonly kind?: ReviewKind
  readonly example?: ReviewContext | null
  readonly choices?: readonly ReviewChoice[]
  readonly correctChoiceId?: string
}
export function parseExercise(value: unknown, kind: ReviewKind): ExercisePrompt | null {
  const base = parsePrompt(value)
  if (!base) return null
  const raw = value as Record<string, unknown>
  if (raw.version === undefined) return kind === 'recognition' ? base : null
  if (raw.version !== 2 || raw.kind !== kind) return null
  let example: ReviewContext | null = null
  if (raw.example != null) {
    const e = raw.example as ReviewContext
    if (
      !e ||
      typeof e.text !== 'string' ||
      !e.text.trim() ||
      e.text.length > 4000 ||
      !['example', 'excerpt'].includes(e.source) ||
      typeof e.sourceId !== 'string' ||
      e.sourceId.length > 100 ||
      (e.masked !== undefined && (typeof e.masked !== 'string' || e.masked.length > 4100))
    )
      return null
    example = {
      text: e.text,
      source: e.source,
      sourceId: e.sourceId,
      ...(e.masked ? { masked: e.masked } : {})
    }
  }
  if (kind !== 'recognition' && !base.meanings.length) return null
  if (kind !== 'listening') return { ...base, version: 2, kind, example }
  if (
    !Array.isArray(raw.choices) ||
    raw.choices.length !== 4 ||
    typeof raw.correctChoiceId !== 'string'
  )
    return null
  const choices: ReviewChoice[] = []
  for (const c of raw.choices) {
    if (
      !c ||
      typeof c.id !== 'string' ||
      !/^[\w-]{1,64}$/.test(c.id) ||
      typeof c.text !== 'string' ||
      !c.text.trim() ||
      c.text.length > 100 ||
      typeof c.reading !== 'string' ||
      !c.reading.trim() ||
      c.reading.length > 100
    )
      return null
    choices.push({ id: c.id, text: c.text, reading: c.reading })
  }
  if (
    new Set(choices.map((c) => c.id)).size !== 4 ||
    new Set(choices.map((c) => c.text.normalize('NFKC'))).size !== 4 ||
    new Set(choices.map((c) => speechKey(c.reading))).size !== 4 ||
    !choices.some(
      (c) => c.id === raw.correctChoiceId && c.text === base.headword && c.reading === base.reading
    )
  )
    return null
  return { ...base, version: 2, kind, example, choices, correctChoiceId: raw.correctChoiceId }
}
// Accept only a single occurrence identified as a complete learning unit by the
// shared analyzer. Inflections and partial/multiple matches remain answer-only.
export function maskContext(
  text: string,
  headword: string,
  ranges: readonly { text: string; start: number; end: number }[]
): string | null {
  const matches = ranges.filter(
    (t) => t.text === headword && text.slice(t.start, t.end) === headword
  )
  if (matches.length !== 1 || text.indexOf(headword) !== text.lastIndexOf(headword)) return null
  const hit = matches[0]
  return text.slice(0, hit.start) + '［…］' + text.slice(hit.end)
}
export const speechKey = (text: string) =>
  text.normalize('NFKC').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
