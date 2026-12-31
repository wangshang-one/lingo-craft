import type { DatabaseSync, StatementSync, SQLInputValue } from 'node:sqlite'
import type { CatalogStore } from '../use-cases/note-catalog'
import type { DatabaseEngine } from './connection'
import { EMPTY_NOTE_BODY, removeNoteTraces } from './note-purge'
import { PURGED_NOTE_FORMAT } from './notes'
import type { NoteRecord, NoteSummary } from '../../shared/contracts/notes'
export function createCatalogStore(engine: DatabaseEngine): CatalogStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let s = statements.get(text)
    if (!s) statements.set(text, (s = db.prepare(text)))
    return s
  }
  const summary = (r: Record<string, unknown>): NoteSummary => ({
    noteId: String(r.id),
    title: String(r.title),
    revision: String(r.revision),
    updatedAt: String(r.updated_at),
    deleted: r.deleted === 1,
    conflicts: Number(r.conflicts ?? 0)
  })
  const record = (r: Record<string, unknown>): NoteRecord => ({
    libraryId: engine.status.libraryId,
    noteId: String(r.id),
    revision: String(r.revision),
    titleRevision: String(r.title_revision),
    bodyRevision: String(r.body_revision),
    title: String(r.title),
    bodyJson: String(r.body_json)
  })
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const run = (text: string, ...values: SQLInputValue[]) => sql(db, text).run(...values)
        return work({
          browse(o) {
            const cursor = o.cursor
            const rows = sql(
              db,
              `SELECT n.*,(SELECT count(*) FROM sync_conflicts c WHERE (c.entity_id=n.id OR c.copy_id=n.id) AND c.copy_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM note_conflict_seen s WHERE s.conflict_id=c.id)) AS conflicts FROM notes n LEFT JOIN note_search p ON p.note_id=n.id WHERE n.hidden=0 AND n.deleted=? AND n.purged=0 AND (instr(lower(n.title),lower(?))>0 OR instr(lower(coalesce(p.plain_text,'')),lower(?))>0) AND (? IS NULL OR n.updated_at<? OR (n.updated_at=? AND n.id>?)) ORDER BY n.updated_at DESC,n.id LIMIT 51`
            ).all(
              o.trash ? 1 : 0,
              o.query ?? '',
              o.query ?? '',
              cursor?.updatedAt ?? null,
              cursor?.updatedAt ?? null,
              cursor?.updatedAt ?? null,
              cursor?.noteId ?? ''
            )
            const notes = rows.slice(0, 50).map(summary),
              last = notes.at(-1)
            return {
              kind: 'found',
              notes,
              next:
                rows.length > 50 && last ? { updatedAt: last.updatedAt, noteId: last.noteId } : null
            }
          },
          details(id) {
            const r = sql(db, 'SELECT * FROM notes WHERE id=? AND hidden=0 AND purged=0').get(id)
            if (!r) return { kind: 'missing' }
            const backlinks = sql(
              db,
              `SELECT DISTINCT n.* FROM note_references u JOIN notes n ON n.id=u.note_id AND n.hidden=0 AND n.deleted=0 WHERE u.usage='object' AND json_extract(u.reference_json,'$.objectType')='note' AND json_extract(u.reference_json,'$.objectId')=? ORDER BY n.updated_at DESC,n.id LIMIT 100`
            )
              .all(id)
              .map(summary)
            const conflicts = sql(
              db,
              `SELECT c.*,NOT EXISTS(SELECT 1 FROM note_conflict_seen s WHERE s.conflict_id=c.id) AS unread FROM sync_conflicts c WHERE c.entity='note' AND (c.entity_id=? OR c.copy_id=?) AND c.copy_id IS NOT NULL ORDER BY c.created_at DESC,c.id LIMIT 100`
            )
              .all(id, id)
              .map((c) => ({
                id: String(c.id),
                noteId: String(c.entity_id),
                copyId: String(c.copy_id),
                createdAt: String(c.created_at),
                unread: c.unread === 1
              }))
            return {
              kind: 'found',
              note: record(r),
              deleted: r.deleted === 1,
              backlinks,
              conflicts
            }
          },
          receipt(key) {
            const r = sql(
              db,
              'SELECT intent,result_json FROM operation_receipts WHERE request_key=?'
            ).get(key)
            return r ? { intent: String(r.intent), result: String(r.result_json) } : null
          },
          putReceipt(key, intent, result, deviceId, at) {
            run(
              `INSERT INTO operation_receipts (request_key,encoding_version,intent,outcome,result_json,source,device_id,created_at) VALUES (?,1,?,'committed',?,'ui',?,?)`,
              key,
              intent,
              result,
              deviceId,
              at
            )
          },
          // 0115: deleted forever. See note-purge.ts.
          purge(note, revision, deviceId, at) {
            removeNoteTraces(db, note.noteId)
            const result = run(
              `UPDATE notes SET revision=?,title_revision=?,body_revision=?,title='',body_json=?,
               deleted=1,purged=1,change_id=?,dirty=1,device_id=?,updated_at=?,format_version=?
               WHERE id=? AND revision=? AND deleted=1 AND purged=0`,
              revision,
              revision,
              revision,
              EMPTY_NOTE_BODY,
              revision,
              deviceId,
              at,
              PURGED_NOTE_FORMAT,
              note.noteId,
              note.revision
            )
            if (result.changes !== 1) throw new Error('Note changed')
            run(
              `INSERT INTO local_changes (entity,entity_id,revision,created_at) VALUES ('note',?,?,?)`,
              note.noteId,
              revision,
              at
            )
          },
          setDeleted(note, deleted, revision, deviceId, at) {
            const result = run(
              `UPDATE notes SET deleted=?,revision=?,change_id=?,dirty=1,device_id=?,updated_at=? WHERE id=? AND revision=?`,
              deleted ? 1 : 0,
              revision,
              revision,
              deviceId,
              at,
              note.noteId,
              note.revision
            )
            if (result.changes !== 1) throw new Error('Note changed')
            run(
              `INSERT INTO note_revisions (note_id,revision,title_revision,body_revision,title,body_json,source,device_id,created_at) VALUES (?,?,?,?,?,?,'ui',?,?)`,
              note.noteId,
              revision,
              note.titleRevision,
              note.bodyRevision,
              note.title,
              note.bodyJson,
              deviceId,
              at
            )
            run(
              `INSERT INTO local_changes (entity,entity_id,revision,created_at) VALUES ('note',?,?,?)`,
              note.noteId,
              revision,
              at
            )
          },
          seen(id) {
            run(
              `INSERT OR IGNORE INTO note_conflict_seen SELECT id FROM sync_conflicts WHERE entity='note' AND id=? AND copy_id IS NOT NULL`,
              id
            )
          }
        })
      })
    }
  }
}
