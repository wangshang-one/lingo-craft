import { isNewerRecord } from './refusal'
import type {
  NoteBrowse,
  NoteBrowseResult,
  NoteDetailsResult,
  NoteLifeOutcome,
  NoteLifeRequest,
  NoteLifeResult,
  NotePurgeRequest,
  NotePurgeResult,
  NoteRecord
} from '../../shared/contracts/notes'
export interface CatalogTx {
  browse(options: NoteBrowse): Extract<NoteBrowseResult, { kind: 'found' }>
  details(id: string): NoteDetailsResult
  receipt(key: string): { intent: string; result: string } | null
  putReceipt(key: string, intent: string, result: string, deviceId: string, at: string): void
  setDeleted(
    note: NoteRecord,
    deleted: boolean,
    revision: string,
    deviceId: string,
    at: string
  ): void
  seen(id: string): void
  purge(note: NoteRecord, revision: string, deviceId: string, at: string): void
}
export interface CatalogStore {
  transaction<T>(work: (tx: CatalogTx) => T): T
}
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200
export function createNoteCatalog(deps: {
  store: CatalogStore
  newId: () => string
  now: () => Date
  isEditing: (noteId: string, except?: string) => boolean
}) {
  return {
    browse(value: unknown): NoteBrowseResult {
      const v = (value ?? {}) as NoteBrowse
      if (
        !v ||
        typeof v !== 'object' ||
        (v.query !== undefined && (typeof v.query !== 'string' || v.query.length > 200)) ||
        (v.trash !== undefined && typeof v.trash !== 'boolean') ||
        (v.cursor &&
          (!id(v.cursor.noteId) ||
            typeof v.cursor.updatedAt !== 'string' ||
            v.cursor.updatedAt.length > 40))
      )
        return { kind: 'rejected', reason: 'invalid_request' }
      try {
        return deps.store.transaction((tx) =>
          tx.browse({ ...v, query: v.query?.normalize('NFC').trim() })
        )
      } catch {
        return { kind: 'unresolved', reason: 'storage_error' }
      }
    },
    details(value: unknown): NoteDetailsResult {
      if (!id(value)) return { kind: 'missing' }
      try {
        return deps.store.transaction((tx) => tx.details(value))
      } catch {
        return { kind: 'unresolved', reason: 'storage_error' }
      }
    },
    life(deviceId: string, value: unknown): NoteLifeResult {
      const v = value as NoteLifeRequest
      if (
        !v ||
        !id(v.requestId) ||
        !id(v.noteId) ||
        !id(v.revision) ||
        typeof v.deleted !== 'boolean' ||
        (v.sessionId !== undefined && !id(v.sessionId))
      )
        return { ok: false, code: 'invalid_request' }
      const key = `note-life:${deviceId}:${v.requestId}`,
        intent = JSON.stringify(v)
      try {
        return deps.store.transaction((tx) => {
          const receipt = tx.receipt(key)
          if (receipt)
            return receipt.intent === intent
              ? JSON.parse(receipt.result)
              : { ok: false, code: 'invalid_request' }
          const found = tx.details(v.noteId)
          if (found.kind !== 'found') return { ok: false, code: 'missing' }
          if (found.note.revision !== v.revision || found.deleted === v.deleted)
            return { ok: false, code: 'conflict' }
          if (deps.isEditing(v.noteId, v.sessionId)) return { ok: false, code: 'editing' }
          const revision = deps.newId(),
            at = deps.now().toISOString()
          tx.setDeleted(found.note, v.deleted, revision, deviceId, at)
          const result = { ok: true, noteId: v.noteId, revision } as const
          tx.putReceipt(key, intent, JSON.stringify(result), deviceId, at)
          return result
        })
      } catch (error) {
        if (isNewerRecord(error)) return { ok: false, code: 'record_newer' }
        return { ok: false, code: 'storage_error' }
      }
    },
    // A11: the receipt `life` stored for this request ID on this computer, for a
    // conversation reopened after the reply was lost. Read only: never writes.
    lifeOutcome(deviceId: string, requestId: unknown): NoteLifeOutcome {
      if (!id(requestId)) return { kind: 'rejected', reason: 'invalid_request' }
      try {
        return deps.store.transaction((tx): NoteLifeOutcome => {
          const receipt = tx.receipt(`note-life:${deviceId}:${requestId}`)
          return receipt
            ? { kind: 'found', result: JSON.parse(receipt.result) as NoteLifeResult }
            : { kind: 'not_found' }
        })
      } catch {
        return { kind: 'unresolved', reason: 'storage_error' }
      }
    },
    // 0115: only a note in the trash, at the version the user saw, not being edited.
    // A repeated request (same id) gets the first answer.
    purge(deviceId: string, value: unknown): NotePurgeResult {
      const v = value as NotePurgeRequest
      if (!v || !id(v.requestId) || !id(v.noteId) || !id(v.revision))
        return { ok: false, code: 'invalid_request' }
      const key = `note-purge:${deviceId}:${v.requestId}`,
        intent = JSON.stringify({ noteId: v.noteId, revision: v.revision })
      try {
        return deps.store.transaction((tx) => {
          const receipt = tx.receipt(key)
          if (receipt)
            return receipt.intent === intent
              ? JSON.parse(receipt.result)
              : { ok: false, code: 'invalid_request' }
          const found = tx.details(v.noteId)
          if (found.kind !== 'found') return { ok: false, code: 'missing' }
          if (!found.deleted) return { ok: false, code: 'not_in_trash' }
          if (found.note.revision !== v.revision) return { ok: false, code: 'conflict' }
          if (deps.isEditing(v.noteId)) return { ok: false, code: 'editing' }
          const at = deps.now().toISOString()
          tx.purge(found.note, deps.newId(), deviceId, at)
          const result = { ok: true, noteId: v.noteId } as const
          tx.putReceipt(key, intent, JSON.stringify(result), deviceId, at)
          return result
        })
      } catch (error) {
        if (isNewerRecord(error)) return { ok: false, code: 'record_newer' }
        return { ok: false, code: 'storage_error' }
      }
    },
    seen(value: unknown) {
      if (id(value)) deps.store.transaction((tx) => tx.seen(value))
    }
  }
}
