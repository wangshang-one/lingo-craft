import { isEdition } from '../modules/resources'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { NoteRecord } from '../../shared/contracts/notes'
import type { NoteStore, NoteTransaction, StoredNoteReceipt } from '../use-cases/note-operations'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized `notes` table (the body has its own schemaVersion).
// Notes are written in format 1. Format 2 (0115) adds the "deleted forever" marker
// and is used only for that; an older app keeps such a record aside, unapplied.
export const NOTE_FORMAT = 1
export const PURGED_NOTE_FORMAT = 2

const SQL = {
  findReceipt:
    'SELECT encoding_version, intent, outcome, result_json FROM operation_receipts WHERE request_key = ?',
  saveReceipt: `INSERT INTO operation_receipts
    (request_key, encoding_version, intent, outcome, result_json, source, device_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  findCurrent: `SELECT id, revision, title_revision, body_revision, title, body_json
    FROM notes WHERE id = ? AND ((hidden=0 AND deleted=0) OR (hidden=1 AND ? AND purged=0))`,
  findRevision: `SELECT note_id AS id, revision, title_revision, body_revision, title, body_json
    FROM note_revisions WHERE note_id = ? AND revision = ? AND EXISTS(SELECT 1 FROM notes WHERE id=note_id AND hidden=0)`,
  insertNote: `INSERT INTO notes
    (id, revision, title_revision, body_revision, title, body_json, created_at,
     server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
  updateNote: `UPDATE notes SET revision = ?, title_revision = ?, body_revision = ?, title = ?,
    body_json = ?, change_id = ?, dirty = 1, device_id = ?, updated_at = ?
    WHERE id = ? AND revision = ? AND (deleted=0 OR (hidden=1 AND purged=0))`,
  insertRevision: `INSERT INTO note_revisions
    (note_id, revision, title_revision, body_revision, title, body_json, source, device_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  clearReferences: 'DELETE FROM note_references WHERE note_id = ?',
  insertReference:
    'INSERT INTO note_references (note_id, usage, use_id, reference_json) VALUES (?, ?, ?, ?)',
  insertRevisionReference: `INSERT INTO note_revision_references
    (note_id, body_revision, usage, use_id, reference_json) VALUES (?, ?, ?, ?, ?)`,
  recordChange:
    "INSERT INTO local_changes (entity, entity_id, revision, created_at) VALUES ('note', ?, ?, ?)",
  changeCursor: "SELECT seq FROM sqlite_sequence WHERE name = 'local_changes'",
  listNotes: `SELECT id, title, revision, updated_at FROM notes WHERE hidden=0 AND deleted = 0
    AND instr(lower(title), lower(?)) > 0 ORDER BY updated_at DESC, id LIMIT ?`,
  mediaAsset: 'SELECT revision FROM managed_assets WHERE id=? AND deleted=0',
  sourceAsset: `SELECT 1 FROM assets a JOIN resources r ON r.id = a.resource_id
    WHERE a.id = ? AND a.resource_id = ? AND a.deleted = 0 AND r.deleted = 0 AND r.kind = 'pdf'`
} as const

type Statements = { [K in keyof typeof SQL]: StatementSync }

export function createNoteStore(engine: DatabaseEngine): NoteStore {
  const libraryId = engine.status.libraryId
  let statements: Statements | null = null
  function prepare(db: DatabaseSync): Statements {
    statements ??= Object.fromEntries(
      Object.entries(SQL).map(([name, sql]) => [name, db.prepare(sql)])
    ) as Statements
    return statements
  }
  function toRecord(row: Record<string, unknown> | undefined): NoteRecord | null {
    if (!row) return null
    return {
      libraryId,
      noteId: String(row.id),
      revision: String(row.revision),
      titleRevision: String(row.title_revision),
      bodyRevision: String(row.body_revision),
      title: String(row.title),
      bodyJson: String(row.body_json)
    }
  }
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const s = prepare(db)
        const tx: NoteTransaction = {
          findReceipt(key) {
            const row = s.findReceipt.get(key)
            if (!row) return null
            const result = JSON.parse(String(row.result_json)) as StoredNoteReceipt['result']
            if (result.kind !== row.outcome || row.encoding_version !== 1)
              throw new Error('Corrupt operation receipt')
            return { binding: { encodingVersion: 1, key, intent: String(row.intent) }, result }
          },
          saveReceipt({ binding, result }, meta) {
            s.saveReceipt.run(
              binding.key,
              binding.encodingVersion,
              binding.intent,
              result.kind,
              JSON.stringify(result),
              meta.source,
              meta.deviceId,
              meta.at
            )
          },
          findNote(noteId, revision, saving = false) {
            return toRecord(
              revision === undefined
                ? s.findCurrent.get(noteId, +saving)
                : s.findRevision.get(noteId, revision)
            )
          },
          saveNote(record, previous, meta) {
            if (record.libraryId !== libraryId) throw new Error('Note belongs to another library')
            if (!previous)
              s.insertNote.run(
                record.noteId,
                record.revision,
                record.titleRevision,
                record.bodyRevision,
                record.title,
                record.bodyJson,
                meta.at,
                meta.changeId,
                meta.deviceId,
                meta.at,
                NOTE_FORMAT
              )
            else {
              // Optimistic guard: the row must still be the version the domain checked.
              const changed = s.updateNote.run(
                record.revision,
                record.titleRevision,
                record.bodyRevision,
                record.title,
                record.bodyJson,
                meta.changeId,
                meta.deviceId,
                meta.at,
                record.noteId,
                previous.revision
              ).changes
              if (changed !== 1) throw new Error('Note changed during its own transaction')
            }
            s.insertRevision.run(
              record.noteId,
              record.revision,
              record.titleRevision,
              record.bodyRevision,
              record.title,
              record.bodyJson,
              meta.source,
              meta.deviceId,
              meta.at
            )
          },
          replaceReferences(noteId, bodyRevision, uses) {
            s.clearReferences.run(noteId)
            for (const use of uses) {
              const json = JSON.stringify(use.reference)
              s.insertReference.run(noteId, use.usage, use.useId, json)
              s.insertRevisionReference.run(noteId, bodyRevision, use.usage, use.useId, json)
            }
          },
          recordChange(noteId, revision, at) {
            return Number(s.recordChange.run(noteId, revision, at).lastInsertRowid)
          },
          changeCursor() {
            return Number(s.changeCursor.get()?.seq ?? 0)
          },
          validSource(source) {
            const ref = source.target
            if (
              ref.libraryId !== libraryId ||
              ref.objectType !== 'resource' ||
              source.locator.kind !== 'pdf'
            )
              return false
            const asset = s.sourceAsset.get(ref.revision, ref.objectId)
            return (
              !!asset &&
              source.carrierRevision.startsWith('sha256:') &&
              isEdition(source.carrierRevision.slice(7))
            )
          },
          validMedia(ref) {
            return (
              ref.libraryId === libraryId &&
              s.mediaAsset.get(ref.assetId)?.revision === ref.revision
            )
          },
          listNotes(limit, query = '') {
            return s.listNotes.all(query, limit).map((row) => ({
              noteId: String(row.id),
              title: String(row.title),
              revision: String(row.revision),
              updatedAt: String(row.updated_at)
            }))
          }
        }
        return work(tx)
      })
    }
  }
}
