import type { NoteBlock, NoteInline, NoteRecord } from '../../../shared/contracts/notes'
import { inspectNoteBody, type NoteBodyBudget } from './body'
import { prepareUpdateNote, type NotePreparation } from './changes'

export function prepareAppendNote(
  current: NoteRecord | null,
  input: unknown,
  budget: NoteBodyBudget
): NotePreparation {
  const value = input as Record<string, unknown> | null
  if (
    !value ||
    value.contractVersion !== 1 ||
    typeof value.libraryId !== 'string' ||
    typeof value.noteId !== 'string' ||
    !value.noteId ||
    typeof value.expectedRevision !== 'string' ||
    typeof value.bodyJson !== 'string' ||
    Object.keys(value).some(
      (key) =>
        !['contractVersion', 'libraryId', 'noteId', 'expectedRevision', 'bodyJson'].includes(key)
    )
  )
    return { kind: 'rejected', code: 'invalid_request' }
  if (!current) return { kind: 'rejected', code: 'note_not_found' }
  if (value.libraryId !== current.libraryId || value.noteId !== current.noteId)
    return { kind: 'rejected', code: 'invalid_request' }
  if (current.revision !== value.expectedRevision)
    return {
      kind: 'conflict',
      conflicts: [{ part: 'body', expected: value.expectedRevision, current: current.revision }]
    }
  const old = inspectNoteBody(current.bodyJson, budget)
  const extra = inspectNoteBody(value.bodyJson, budget)
  if (
    old.kind !== 'editable' ||
    extra.kind !== 'editable' ||
    !extra.body.document.content.length ||
    extra.body.document.content[0].type !== 'horizontalRule'
  )
    return { kind: 'rejected', code: 'invalid_append' }
  // The fragment includes its separator. Retain every existing node and ID.
  return prepareUpdateNote(
    current,
    {
      contractVersion: 1,
      libraryId: current.libraryId,
      noteId: current.noteId,
      changes: {
        body: {
          expectedRevision: current.bodyRevision,
          json: JSON.stringify({
            schemaVersion: 1,
            document: {
              type: 'doc',
              content: [...old.body.document.content, ...extra.body.document.content]
            }
          })
        }
      }
    },
    budget
  )
}

// A text-only projection: never expose reference JSON, paths, or arbitrary attrs.
export function notePlainText(json: string, budget: NoteBodyBudget, limit = 8000): string | null {
  const inspected = inspectNoteBody(json, budget)
  if (inspected.kind !== 'editable') return null
  const inline = (item: NoteInline): string =>
    item.type === 'text' ? item.text : item.type === 'hardBreak' ? '\n' : item.attrs.label
  function block(item: NoteBlock): string {
    if (item.type === 'paragraph' || item.type === 'heading')
      return item.content.map(inline).join('')
    if (item.type === 'codeBlock') return item.content.map((x) => x.text).join('')
    if (item.type === 'horizontalRule') return '---'
    if (item.type === 'managedMedia') return item.attrs.alt
    if (item.type === 'table')
      return item.content
        .map((row) => row.content.map((cell) => cell.content.map(block).join('\n')).join('\t'))
        .join('\n')
    if (item.type === 'bulletList' || item.type === 'orderedList')
      return item.content.map((li) => li.content.map(block).join('\n')).join('\n')
    return item.content.map(block).join('\n')
  }
  return Array.from(inspected.body.document.content.map(block).join('\n')).slice(0, limit).join('')
}
