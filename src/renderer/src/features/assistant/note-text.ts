import type { NoteBlock } from '../../../../shared/contracts/notes'
import { noteBlocksMarkdown, type NoteMarkdown } from './note-markdown-out'

// 0118: what a change card shows of a note the assistant wants to rewrite: its
// body as Markdown (see note-markdown-out.ts); null when the body cannot be read.
export function noteBodyMarkdown(bodyJson: string): NoteMarkdown | null {
  try {
    const body = JSON.parse(bodyJson) as { document?: { content?: NoteBlock[] } }
    const blocks = body.document?.content
    return Array.isArray(blocks) ? noteBlocksMarkdown(blocks) : null
  } catch {
    return null
  }
}

export type DiffLine = { readonly kind: 'same' | 'removed' | 'added'; readonly text: string }

// Line by line, longest common part kept; past the size limit, everything old is
// shown removed and everything new added (still correct, only less precise).
export function lineDiff(before: string, after: string, limit = 600): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length > limit || b.length > limit)
    return [
      ...a.map((text) => ({ kind: 'removed' as const, text })),
      ...b.map((text) => ({ kind: 'added' as const, text }))
    ]
  const width = b.length + 1
  const lengths = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i * width + j] =
        a[i] === b[j]
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])
      lines.push({ kind: 'removed', text: a[i++] })
    else lines.push({ kind: 'added', text: b[j++] })
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] })
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] })
  return lines
}
