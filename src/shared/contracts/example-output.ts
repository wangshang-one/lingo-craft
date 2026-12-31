import type { AiExamples } from './ai'
import { markdownFences } from './markdown-fences'

export function readExamples(value: unknown): AiExamples | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const data = value as Record<string, unknown>
  if (
    Object.keys(data).some((key) => !['examples', 'note'].includes(key)) ||
    !Array.isArray(data.examples) ||
    data.examples.length < 1 ||
    data.examples.length > 20 ||
    (data.note !== undefined && (typeof data.note !== 'string' || data.note.length > 1000))
  )
    return null
  const examples = []
  for (const raw of data.examples) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    if (Object.keys(item).some((key) => !['ja', 'reading', 'zh'].includes(key))) return null
    if (
      ![item.ja, item.reading, item.zh].every(
        (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 2000
      )
    )
      return null
    examples.push({ ja: item.ja as string, reading: item.reading as string, zh: item.zh as string })
  }
  return { examples, ...(data.note ? { note: data.note as string } : {}) }
}

export function examplePayload(
  text: string,
  withSources: boolean
): {
  examples: AiExamples
  start: number
  end: number
} | null {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed)
  try {
    const examples = readExamples(JSON.parse(fenced?.[1] ?? trimmed))
    return examples ? { examples, start: 0, end: text.length } : null
  } catch {
    if (!withSources) return null
    const blocks = [...markdownFences(text)].filter(
      (fence) => !fence.indented && fence.marker[0] === '`' && /^json[ \t]*$/i.test(fence.info)
    )
    if (blocks.length !== 1) return null
    const [block] = blocks
    try {
      const examples = readExamples(JSON.parse(text.slice(block.contentStart, block.contentEnd)))
      return examples ? { examples, start: block.start, end: block.end } : null
    } catch {
      return null
    }
  }
}
