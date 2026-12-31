// What a recognition exercise shows (0087): the word, and as its answer the reading
// and meanings at the time the exercise was made. Kept with the exercise so a later
// dictionary update does not silently change an old exercise (0061).

export const PROMPT_LIMITS = { text: 100, meanings: 5, meaning: 300 } as const

export interface Prompt {
  readonly headword: string
  readonly reading: string
  readonly meanings: readonly string[]
}

const text = (value: unknown, limit: number): string | null => {
  if (typeof value !== 'string') return null
  const result = value.normalize('NFC').trim()
  return result && result.length <= limit ? result : null
}

export function parsePrompt(value: unknown): Prompt | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const headword = text(raw.headword, PROMPT_LIMITS.text)
  const reading = text(raw.reading, PROMPT_LIMITS.text)
  if (!headword || !reading || !Array.isArray(raw.meanings)) return null
  if (raw.meanings.length > PROMPT_LIMITS.meanings) return null
  const meanings = raw.meanings.map((item) => text(item, PROMPT_LIMITS.meaning))
  if (meanings.some((item) => item === null)) return null
  return { headword, reading, meanings: meanings as string[] }
}
