import type { NoteRecord } from '../../../shared/contracts/notes'
import { inspectNoteBody, noteObject, noteReferenceKey, validNoteBudget } from './body'
import type { NoteBodyBudget, NoteReferenceUse } from './body'
import { freezeNoteValue, NoteFormatError } from './json'

export type PreparedNoteChange = {
  readonly libraryId: string
  readonly changed: readonly ('title' | 'body')[]
  readonly expected: { readonly titleRevision?: string; readonly bodyRevision?: string }
  readonly references: {
    readonly added: readonly NoteReferenceUse[]
    readonly retained: readonly NoteReferenceUse[]
    readonly removed: readonly NoteReferenceUse[]
  }
} & (
  | {
      readonly action: 'create'
      readonly noteId?: never
      readonly title: string
      readonly bodyJson: string
    }
  | {
      readonly action: 'update'
      readonly noteId: string
      readonly title?: string
      readonly bodyJson?: string
    }
)

export type NotePreparation =
  | { readonly kind: 'prepared'; readonly candidate: PreparedNoteChange }
  | {
      readonly kind: 'conflict'
      readonly conflicts: readonly {
        readonly part: 'title' | 'body'
        readonly expected: string
        readonly current: string
      }[]
    }
  | { readonly kind: 'rejected'; readonly code: string; readonly location?: string }

function reject(code: string, location = '$'): never {
  throw new NoteFormatError(code, location)
}
function string(
  value: unknown,
  location: string,
  budget: NoteBodyBudget,
  nonempty = false
): asserts value is string {
  if (typeof value !== 'string' || (nonempty && !value.length)) reject('invalid_string', location)
  if (value.length > budget.maxCodeUnits) reject('size_limit', location)
}
function body(raw: string, libraryId: string, budget: NoteBodyBudget) {
  const inspected = inspectNoteBody(raw, budget)
  if (inspected.kind !== 'editable')
    throw new NoteFormatError(
      inspected.issue.code,
      inspected.issue.location,
      inspected.kind === 'read_only'
    )
  for (const use of inspected.references) {
    const owner = use.usage === 'source' ? use.reference.target.libraryId : use.reference.libraryId
    if (owner !== libraryId) reject('cross_library_reference')
  }
  return inspected
}
function prepare(action: () => NotePreparation): NotePreparation {
  try {
    return freezeNoteValue(action())
  } catch (error) {
    if (!(error instanceof NoteFormatError)) throw error
    return freezeNoteValue({ kind: 'rejected', code: error.code, location: error.location })
  }
}

// Preparation has no write side effects and assigns no final object/revision IDs.
// A commit owner must repeat the relevant bases and reference checks in its tx.
export function prepareCreateNote(value: unknown, budget: NoteBodyBudget): NotePreparation {
  return prepare(() => {
    validNoteBudget(budget)
    const input = noteObject(value, '$', ['contractVersion', 'libraryId', 'title', 'bodyJson'])
    if (input.contractVersion !== 1) reject('unsupported_contract')
    string(input.libraryId, '$.libraryId', budget, true)
    string(input.title, '$.title', budget)
    string(input.bodyJson, '$.bodyJson', budget)
    const inspected = body(input.bodyJson, input.libraryId, budget)
    return {
      kind: 'prepared',
      candidate: {
        action: 'create',
        libraryId: input.libraryId,
        title: input.title,
        bodyJson: input.bodyJson,
        changed: ['title', 'body'],
        expected: {},
        references: { added: inspected.references, retained: [], removed: [] }
      }
    }
  })
}

export function prepareUpdateNote(
  current: NoteRecord | null,
  value: unknown,
  budget: NoteBodyBudget
): NotePreparation {
  return prepare(() => {
    validNoteBudget(budget)
    const input = noteObject(value, '$', ['contractVersion', 'libraryId', 'noteId', 'changes'])
    if (input.contractVersion !== 1) reject('unsupported_contract')
    string(input.libraryId, '$.libraryId', budget, true)
    string(input.noteId, '$.noteId', budget, true)
    if (!current || current.libraryId !== input.libraryId || current.noteId !== input.noteId)
      reject('note_not_found')
    const changes = noteObject(input.changes, '$.changes', [], ['title', 'body'])
    if (Object.keys(changes).length === 0) reject('empty_change')
    const conflicts: { part: 'title' | 'body'; expected: string; current: string }[] = []
    for (const part of ['title', 'body'] as const) {
      if (!Object.hasOwn(changes, part)) continue
      const change = noteObject(changes[part], `$.changes.${part}`, [
        'expectedRevision',
        part === 'title' ? 'value' : 'json'
      ])
      string(change.expectedRevision, `$.changes.${part}.expectedRevision`, budget, true)
      string(change[part === 'title' ? 'value' : 'json'], `$.changes.${part}`, budget)
      const revision = part === 'title' ? current.titleRevision : current.bodyRevision
      if (change.expectedRevision !== revision)
        conflicts.push({ part, expected: change.expectedRevision, current: revision })
    }
    if (conflicts.length) return { kind: 'conflict', conflicts }
    const references: {
      added: NoteReferenceUse[]
      retained: NoteReferenceUse[]
      removed: NoteReferenceUse[]
    } = { added: [], retained: [], removed: [] }
    if (changes.body) {
      // Ordinary edits cannot replace content the current reader cannot interpret.
      // Metadata-only changes preserve the original body byte-for-byte, even for
      // a future schema, without sending it through an editor.
      const previous = body(current.bodyJson, current.libraryId, budget)
      const next = body(changes.body.json, current.libraryId, budget)
      const old = new Set(previous.references.map(noteReferenceKey)),
        incoming = new Set(next.references.map(noteReferenceKey))
      for (const use of next.references)
        (old.has(noteReferenceKey(use)) ? references.retained : references.added).push(use)
      for (const use of previous.references)
        if (!incoming.has(noteReferenceKey(use))) references.removed.push(use)
    }
    return {
      kind: 'prepared',
      candidate: {
        action: 'update',
        libraryId: current.libraryId,
        noteId: current.noteId,
        ...(changes.title ? { title: changes.title.value } : {}),
        ...(changes.body ? { bodyJson: changes.body.json } : {}),
        changed: (['title', 'body'] as const).filter((part) => Object.hasOwn(changes, part)),
        expected: {
          ...(changes.title ? { titleRevision: changes.title.expectedRevision } : {}),
          ...(changes.body ? { bodyRevision: changes.body.expectedRevision } : {})
        },
        references
      }
    }
  })
}

export function copyNoteBody(
  raw: string,
  allocate: (kind: 'block' | 'reference') => string,
  reserved: readonly string[],
  budget: NoteBodyBudget
):
  | {
      readonly kind: 'copied'
      readonly bodyJson: string
      readonly blockIds: Readonly<Record<string, string>>
      readonly referenceIds: Readonly<Record<string, string>>
    }
  | { readonly kind: 'rejected'; readonly code: string } {
  const inspected = inspectNoteBody(raw, budget)
  if (inspected.kind !== 'editable') return { kind: 'rejected', code: inspected.issue.code }
  const used = new Set([
    ...reserved,
    ...inspected.blockIds,
    ...inspected.references.map((use) => use.useId)
  ])
  const blocks = Object.create(null) as Record<string, string>,
    references = Object.create(null) as Record<string, string>
  const value = JSON.parse(JSON.stringify(inspected.body))
  const next = (kind: 'block' | 'reference'): string => {
    const id = allocate(kind)
    if (typeof id !== 'string' || id.length === 0 || used.has(id)) reject('identity_collision')
    used.add(id)
    return id
  }
  const visit = (node: any): void => {
    if (node.attrs?.blockId) {
      const old = node.attrs.blockId
      node.attrs.blockId = next('block')
      blocks[old] = node.attrs.blockId
    }
    if (['objectLink', 'sourceReference'].includes(node.type)) {
      const old = node.attrs.refId
      node.attrs.refId = next('reference')
      references[old] = node.attrs.refId
    }
    // Traverse document content only. Reference targets/Anchors retain original
    // identity; copying text must not silently redirect its historical sources.
    for (const child of node.content ?? []) visit(child)
  }
  try {
    visit(value.document)
    const json = JSON.stringify(value)
    const checked = inspectNoteBody(json, budget)
    if (checked.kind !== 'editable') return { kind: 'rejected', code: checked.issue.code }
    return freezeNoteValue({
      kind: 'copied',
      bodyJson: json,
      blockIds: blocks,
      referenceIds: references
    })
  } catch (error) {
    if (!(error instanceof NoteFormatError)) throw error
    return { kind: 'rejected', code: error.code }
  }
}
