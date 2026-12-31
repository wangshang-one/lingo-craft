import { isNewerRecord } from './refusal'
import type {
  NoteChangeSource,
  NoteListResult,
  NoteReadResult,
  NoteReconcileResult,
  NoteRecord,
  NoteSaveResult,
  NoteSummary
} from '../../shared/contracts/notes'
import type { OperationRequest } from '../../shared/contracts/operations'
import {
  bindRequest,
  compareRequest,
  requestKey,
  RequestEncodingError
} from '../modules/operations'
import type { EncodingBudget, RequestBinding } from '../modules/operations'
import {
  inspectNoteBody,
  prepareCreateNote,
  prepareUpdateNote,
  prepareAppendNote
} from '../modules/notes'
import type { NoteBodyBudget, NoteReferenceUse } from '../modules/notes'

// Trusted context set by the host, never read from renderer or model fields.
// AI/MCP permissions are checked by their entry adapters before calling (0075).
export interface NoteCaller {
  readonly source: NoteChangeSource
  readonly libraryId: string
  readonly deviceId: string
}

export interface NoteChangeMeta {
  readonly source: NoteChangeSource
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

export interface StoredNoteReceipt {
  readonly binding: RequestBinding
  readonly result: Extract<NoteSaveResult, { kind: 'committed' | 'not_committed' }>
}

// Everything below runs inside ONE synchronous transaction owned by the single
// database thread (0075). Throwing rolls the whole transaction back.
export interface NoteTransaction {
  findReceipt(key: string): StoredNoteReceipt | null
  saveReceipt(receipt: StoredNoteReceipt, meta: NoteChangeMeta): void
  findNote(noteId: string, revision?: string, saving?: boolean): NoteRecord | null
  // Writes the current row with sync fields (dirty, change_id) and a history row.
  saveNote(record: NoteRecord, previous: NoteRecord | null, meta: NoteChangeMeta): void
  replaceReferences(noteId: string, bodyRevision: string, uses: readonly NoteReferenceUse[]): void
  recordChange(noteId: string, revision: string, at: string): number
  changeCursor(): number
  // Most recently updated first; at most `limit` rows.
  listNotes(limit: number, query?: string): readonly NoteSummary[]
  validSource?(source: import('../../shared/contracts/notes').NoteSourceReference): boolean
  validMedia?(ref: import('../../shared/contracts/notes').NoteAssetReference): boolean
}

// Bounded list for the notes page; search and paging come with larger libraries.
export const NOTE_LIST_LIMIT = 500

export interface NoteStore {
  transaction<T>(work: (tx: NoteTransaction) => T): T
}

export interface NoteOperationDependencies {
  readonly store: NoteStore
  readonly newId: () => string
  readonly now: () => Date
  readonly requestBudget: EncodingBudget
  readonly bodyBudget: NoteBodyBudget
}

export const defaultNoteBudgets: {
  readonly request: EncodingBudget
  readonly body: NoteBodyBudget
} = {
  request: { maxDepth: 16, maxCodeUnits: 2_200_000 },
  body: { maxCodeUnits: 2_000_000, maxDepth: 64, maxNodes: 50_000, maxTableColumns: 64 }
}

const SOURCES: readonly string[] = ['ui', 'ai', 'mcp']

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function createNoteOperations(deps: NoteOperationDependencies) {
  const { store, requestBudget, bodyBudget } = deps
  const editors = new Map<string, string>()
  function editing(sessionId: string, noteId: string | null): void {
    if (
      typeof sessionId !== 'string' ||
      !/^[\w-]{1,100}$/.test(sessionId) ||
      (noteId !== null && (typeof noteId !== 'string' || !noteId || noteId.length > 200))
    )
      return
    if (noteId === null) editors.delete(sessionId)
    else editors.set(sessionId, noteId)
  }
  function newId(): string {
    const value = deps.newId()
    if (typeof value !== 'string' || !value) throw new Error('Invalid host identity')
    return value
  }
  function parse(caller: NoteCaller, value: unknown) {
    if (
      !SOURCES.includes(caller.source) ||
      typeof caller.libraryId !== 'string' ||
      !caller.libraryId ||
      typeof caller.deviceId !== 'string' ||
      !caller.deviceId
    )
      throw new Error('Trusted caller context required')
    const binding = bindRequest(caller.source, value, requestBudget)
    const request = JSON.parse(binding.intent) as OperationRequest
    if (request.libraryId !== caller.libraryId) throw new RequestEncodingError('invalid_request')
    if (
      !['notes.create', 'notes.update', 'notes.append'].includes(request.useCase) ||
      request.useCaseVersion !== 1
    )
      throw new RequestEncodingError('unsupported_contract')
    return { binding, request }
  }
  function rejected(error: unknown): { kind: 'rejected'; reason: string } {
    return {
      kind: 'rejected',
      reason: error instanceof RequestEncodingError ? error.code : 'invalid_caller'
    }
  }

  // New references must resolve: note links or registered PDF source carriers.
  // Other target kinds remain unsupported until their business modules exist.
  // Links already in the note (retained) are kept even if their target is gone.
  function referenceProblem(
    tx: NoteTransaction,
    libraryId: string,
    added: readonly NoteReferenceUse[]
  ): string | null {
    for (const use of added) {
      if (use.usage === 'media') {
        if (use.reference.libraryId !== libraryId) return 'reference_library_mismatch'
        if (!tx.validMedia?.(use.reference)) return 'reference_target_missing'
        continue
      }
      if (use.usage === 'source') {
        if (use.reference.target.libraryId !== libraryId) return 'reference_library_mismatch'
        if (!tx.validSource?.(use.reference)) return 'reference_target_missing'
        continue
      }
      if (use.usage !== 'object' || use.reference.objectType !== 'note')
        return 'reference_target_unsupported'
      const target = use.reference
      if (target.libraryId !== libraryId) return 'reference_library_mismatch'
      if (!tx.findNote(target.objectId, target.mode === 'fixed' ? target.revision : undefined))
        return 'reference_target_missing'
    }
    return null
  }

  // Duplicate check, domain validation, business write, receipt, sync marker and
  // change cursor all commit together, or not at all (0075).
  function submit(caller: NoteCaller, value: unknown): NoteSaveResult {
    let parsed: ReturnType<typeof parse>
    try {
      parsed = parse(caller, value)
    } catch (error) {
      return rejected(error)
    }
    const { binding, request } = parsed
    try {
      return store.transaction((tx): NoteSaveResult => {
        const previous = tx.findReceipt(binding.key)
        if (previous)
          return compareRequest(previous.binding, binding) === 'same_request'
            ? previous.result
            : { kind: 'rejected', reason: 'request_conflict' }
        const at = deps.now().toISOString()
        const meta: NoteChangeMeta = {
          source: caller.source,
          deviceId: caller.deviceId,
          changeId: newId(),
          at
        }
        const finish = (result: StoredNoteReceipt['result']): NoteSaveResult => {
          tx.saveReceipt({ binding, result }, meta)
          return result
        }
        const notCommitted = (
          reason: string,
          conflicts?: Extract<NoteSaveResult, { kind: 'not_committed' }>['conflicts']
        ) =>
          finish({
            kind: 'not_committed',
            requestId: request.requestId,
            reason,
            ...(conflicts ? { conflicts } : {})
          })
        const input = request.input as unknown
        const target = isRecord(input) ? input : null
        if (target?.libraryId !== caller.libraryId) return notCommitted('library_mismatch')
        const current =
          request.useCase !== 'notes.create' && typeof target.noteId === 'string'
            ? tx.findNote(target.noteId, undefined, request.useCase === 'notes.update')
            : null
        // A busy editor is temporary, so do not persist a rejection receipt.
        if (
          request.useCase === 'notes.append' &&
          current &&
          [...editors.values()].includes(current.noteId)
        )
          return { kind: 'rejected', reason: 'target_editing' }
        const prepared =
          request.useCase === 'notes.create'
            ? prepareCreateNote(input, bodyBudget)
            : request.useCase === 'notes.append'
              ? prepareAppendNote(current, input, bodyBudget)
              : prepareUpdateNote(current, input, bodyBudget)
        if (prepared.kind === 'conflict')
          return notCommitted('revision_conflict', prepared.conflicts)
        if (prepared.kind === 'rejected') return notCommitted(prepared.code)
        const candidate = prepared.candidate
        const problem = referenceProblem(tx, caller.libraryId, candidate.references.added)
        if (problem) return notCommitted(problem)
        const revision = newId()
        const noteId = candidate.action === 'create' ? newId() : candidate.noteId
        const record: NoteRecord = {
          libraryId: caller.libraryId,
          noteId,
          revision,
          titleRevision: candidate.changed.includes('title') ? revision : current!.titleRevision,
          bodyRevision: candidate.changed.includes('body') ? revision : current!.bodyRevision,
          title: candidate.title ?? current!.title,
          bodyJson: candidate.bodyJson ?? current!.bodyJson
        }
        tx.saveNote(record, current, meta)
        if (candidate.changed.includes('body'))
          tx.replaceReferences(noteId, record.bodyRevision, [
            ...candidate.references.added,
            ...candidate.references.retained
          ])
        const changeCursor = tx.recordChange(noteId, revision, at)
        if (!Number.isSafeInteger(changeCursor) || changeCursor < 1)
          throw new Error('Invalid change cursor')
        return finish({
          kind: 'committed',
          requestId: request.requestId,
          noteId,
          revision,
          titleRevision: record.titleRevision,
          bodyRevision: record.bodyRevision,
          changeCursor
        })
      })
    } catch (error) {
      if (isNewerRecord(error))
        return { kind: 'not_committed', requestId: request.requestId, reason: 'record_newer' }
      // The transaction rolled back. Reconcile by requestId, or resend it as is.
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  // Commands run one at a time on the database thread, so a missing receipt here
  // means the request never committed and can be resent with the same requestId.
  function reconcile(caller: NoteCaller, value: unknown): NoteReconcileResult {
    let parsed: ReturnType<typeof parse>
    try {
      parsed = parse(caller, value)
    } catch (error) {
      return rejected(error)
    }
    try {
      return store.transaction((tx): NoteReconcileResult => {
        const previous = tx.findReceipt(parsed.binding.key)
        if (!previous) return { kind: 'not_found', requestId: parsed.request.requestId }
        return compareRequest(previous.binding, parsed.binding) === 'same_request'
          ? previous.result
          : { kind: 'rejected', reason: 'request_conflict' }
      })
    } catch {
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  // A11: the stored result of a request found by its fixed identity alone (use
  // case and request ID), for a conversation reopened after the reply was lost.
  // Read only: it never writes, and a missing receipt means the request never
  // committed (receipts are removed only with a note deleted forever).
  function outcome(caller: NoteCaller, value: unknown): NoteReconcileResult {
    const lookup = isRecord(value) ? value : null
    const useCase = lookup?.useCase
    const requestId = lookup?.requestId
    if (
      !SOURCES.includes(caller.source) ||
      typeof caller.libraryId !== 'string' ||
      !caller.libraryId ||
      typeof useCase !== 'string' ||
      !['notes.create', 'notes.update', 'notes.append'].includes(useCase) ||
      typeof requestId !== 'string' ||
      !requestId ||
      requestId.length > 200
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      const key = requestKey(caller.source, caller.libraryId, useCase, requestId, requestBudget)
      return store.transaction(
        (tx): NoteReconcileResult => tx.findReceipt(key)?.result ?? { kind: 'not_found', requestId }
      )
    } catch {
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  function read(noteId: string, revision?: string): NoteReadResult {
    if (
      typeof noteId !== 'string' ||
      !noteId ||
      (revision !== undefined && (typeof revision !== 'string' || !revision))
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      return store.transaction((tx): NoteReadResult => {
        const note = tx.findNote(noteId, revision)
        const changeCursor = tx.changeCursor()
        if (!note) return { kind: 'missing', changeCursor }
        // A body this version cannot edit (e.g. a newer schema) is shown read-only.
        const editable = inspectNoteBody(note.bodyJson, bodyBudget).kind === 'editable'
        return { kind: 'found', note, editable, changeCursor }
      })
    } catch {
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  function list(query = ''): NoteListResult {
    if (typeof query !== 'string' || query.length > 200)
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      return store.transaction((tx): NoteListResult => {
        const rows = tx.listNotes(NOTE_LIST_LIMIT + 1, query.trim())
        return {
          kind: 'found',
          notes: rows.slice(0, NOTE_LIST_LIMIT),
          truncated: rows.length > NOTE_LIST_LIMIT,
          changeCursor: tx.changeCursor()
        }
      })
    } catch {
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  return {
    submit,
    reconcile,
    outcome,
    read,
    list,
    editing,
    clearEditors: () => editors.clear(),
    isEditing: (id: string, except?: string) =>
      [...editors].some(([session, note]) => note === id && session !== except)
  }
}
