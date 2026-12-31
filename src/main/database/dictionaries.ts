import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type {
  DictionaryOrganization,
  DictionaryRow,
  DictionaryStyleRow,
  DictionaryStore,
  DictionaryTransaction
} from '../use-cases/dictionaries'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized dictionaries table: 1 = 0085 (files only),
// 2 = 0108 (enabled, position, recycle bin).
export const DICTIONARY_FORMAT = 2
// Row format of the synchronized dictionary_styles table (0108).
export const DICTIONARY_STYLE_FORMAT = 1

const COLUMNS: Record<keyof DictionaryOrganization, string> = {
  title: 'title',
  enabled: 'enabled',
  position: 'position',
  trashedAt: 'trashed_at'
}

const dictionaryRow = (row: Record<string, unknown>): DictionaryRow => ({
  id: String(row.id),
  title: String(row.title),
  filesJson: String(row.files_json),
  createdAt: String(row.created_at),
  enabled: Number(row.enabled),
  position: Number(row.position),
  trashedAt: row.trashed_at === null ? null : String(row.trashed_at)
})

const styleRow = (row: Record<string, unknown>): DictionaryStyleRow => ({
  id: String(row.id),
  revision: String(row.revision),
  styleJson: String(row.style_json),
  updatedAt: String(row.updated_at)
})

export function createDictionaryStore(engine: DatabaseEngine): DictionaryStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const run = (text: string, ...params: SQLInputValue[]) => sql(db, text).run(...params)
        const tx: DictionaryTransaction = {
          held: (id) =>
            engine.status.formatVersion >= 18 &&
            !!sql(db, "SELECT 1 FROM folder_newer WHERE kind='dictionary' AND id=?").get(id),
          removeImportCopies(taskId, id, at) {
            const result = run(
              `UPDATE tasks SET stage='remove',checkpoint_json=NULL,updated_at=?
              WHERE id=? AND kind='dictionary.import' AND state='running' AND json_extract(input_json,'$.id')=?`,
              at,
              taskId,
              id
            )
            if (!result.changes) throw new Error('Missing dictionary import task')
          },
          find: (id) => {
            const row = sql(
              db,
              'SELECT id,title,files_json,created_at,enabled,position,trashed_at FROM dictionaries WHERE id=? AND deleted=0'
            ).get(id)
            return row ? dictionaryRow(row) : null
          },
          list: () =>
            sql(
              db,
              `SELECT id, title, files_json, created_at, enabled, position, trashed_at
               FROM dictionaries WHERE deleted = 0
               ORDER BY position, created_at, id`
            )
              .all()
              .map(dictionaryRow),
          insert(record, meta) {
            run(
              `INSERT INTO dictionaries (id, title, files_json, created_at, enabled, position,
               trashed_at, server_seq, change_id, dirty, deleted, device_id, updated_at,
               format_version)
               VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
              record.id,
              record.title,
              JSON.stringify(record.files),
              record.createdAt,
              record.enabled ? 1 : 0,
              record.position,
              record.trashedAt,
              meta.changeId,
              meta.deviceId,
              meta.at,
              DICTIONARY_FORMAT
            )
          },
          update(id, changes, meta) {
            const keys = (Object.keys(changes) as (keyof DictionaryOrganization)[]).filter(
              (key) => changes[key] !== undefined
            )
            if (!keys.length) return
            const values = keys.map((key): SQLInputValue => {
              const value = changes[key]
              return typeof value === 'boolean' ? (value ? 1 : 0) : (value as SQLInputValue)
            })
            run(
              `UPDATE dictionaries SET ${keys.map((key) => `${COLUMNS[key]} = ?`).join(', ')},
               change_id = ?, dirty = 1, device_id = ?, updated_at = ?, format_version = ?
               WHERE id = ? AND deleted = 0`,
              ...values,
              meta.changeId,
              meta.deviceId,
              meta.at,
              DICTIONARY_FORMAT,
              id
            )
          },
          remove(id, meta) {
            const removed = run(
              `UPDATE dictionaries SET deleted = 1, dirty = 1, change_id = ?, device_id = ?,
               updated_at = ?, format_version = ? WHERE id = ? AND deleted = 0`,
              meta.changeId,
              meta.deviceId,
              meta.at,
              DICTIONARY_FORMAT,
              id
            )
            run(
              `UPDATE dictionary_styles SET deleted = 1, dirty = 1, change_id = ?, device_id = ?,
               updated_at = ? WHERE id = ? AND deleted = 0`,
              meta.changeId,
              meta.deviceId,
              meta.at,
              id
            )
            run('DELETE FROM dictionary_style_versions WHERE dictionary_id = ?', id)
            return Number(removed.changes) > 0
          },
          styles: () =>
            sql(
              db,
              `SELECT s.id, s.revision, s.style_json, s.updated_at FROM dictionary_styles s
               JOIN dictionaries d ON d.id = s.id AND d.deleted = 0
               WHERE s.deleted = 0`
            )
              .all()
              .map(styleRow),
          style(id) {
            const row = sql(
              db,
              `SELECT id, revision, style_json, updated_at FROM dictionary_styles
               WHERE id = ? AND deleted = 0`
            ).get(id)
            return row ? styleRow(row) : null
          },
          putStyle(row, meta) {
            const exists =
              sql(db, 'SELECT 1 FROM dictionary_styles WHERE id = ?').get(row.id) !== undefined
            if (exists)
              run(
                `UPDATE dictionary_styles SET revision = ?, style_json = ?, change_id = ?,
                 dirty = 1, deleted = 0, device_id = ?, updated_at = ?, format_version = ?
                 WHERE id = ?`,
                row.revision,
                row.styleJson,
                meta.changeId,
                meta.deviceId,
                meta.at,
                DICTIONARY_STYLE_FORMAT,
                row.id
              )
            else
              run(
                `INSERT INTO dictionary_styles (id, revision, style_json, server_seq, change_id,
                 dirty, deleted, device_id, updated_at, format_version)
                 VALUES (?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
                row.id,
                row.revision,
                row.styleJson,
                meta.changeId,
                meta.deviceId,
                meta.at,
                DICTIONARY_STYLE_FORMAT
              )
          },
          styleVersions: (dictionaryId, limit) =>
            sql(
              db,
              `SELECT revision, style_json, saved_at FROM dictionary_style_versions
               WHERE dictionary_id = ? ORDER BY saved_at DESC,id DESC LIMIT ?`
            )
              .all(dictionaryId, limit)
              .map((row) => ({
                revision: String(row.revision),
                styleJson: String(row.style_json),
                savedAt: String(row.saved_at)
              })),
          addStyleVersion(dictionaryId, version, id) {
            run(
              `INSERT INTO dictionary_style_versions (id, dictionary_id, revision, style_json, saved_at)
               VALUES (?, ?, ?, ?, max(?, (SELECT coalesce(strftime('%Y-%m-%dT%H:%M:%fZ',last,'+0.001 seconds'),'') FROM folder_state)))`,
              id,
              dictionaryId,
              version.revision,
              version.styleJson,
              version.savedAt
            )
          },
          pruneStyleVersions(dictionaryId, keep) {
            run(
              `DELETE FROM dictionary_style_versions WHERE dictionary_id = ? AND rowid NOT IN (
                 SELECT rowid FROM dictionary_style_versions WHERE dictionary_id = ?
                 ORDER BY saved_at DESC,id DESC LIMIT ?)`,
              dictionaryId,
              dictionaryId,
              keep
            )
          },
          removed: (id) =>
            sql(db, 'SELECT 1 FROM dictionaries WHERE id = ? AND deleted = 1').get(id) !== undefined
        }
        return work(tx)
      })
    }
  }
}
