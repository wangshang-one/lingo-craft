import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { ReadingStore, ReadingTransaction } from '../use-cases/reading'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized reading_positions table (0083).
export const READING_FORMAT = 2

export function createReadingStore(engine: DatabaseEngine): ReadingStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const get = (text: string, ...params: SQLInputValue[]) => sql(db, text).get(...params)
        const run = (text: string, ...params: SQLInputValue[]) => sql(db, text).run(...params)
        const tx: ReadingTransaction = {
          resourceKind(resourceId) {
            const row = get('SELECT kind FROM resources WHERE id = ? AND deleted = 0', resourceId)
            return row ? String(row.kind) : null
          },
          readPosition(resourceId) {
            const row = get(
              'SELECT position_json,edition FROM reading_positions WHERE id = ? AND deleted = 0',
              resourceId
            )
            return row
              ? {
                  json: String(row.position_json),
                  edition: row.edition === null ? null : String(row.edition)
                }
              : null
          },
          writePosition(resourceId, positionJson, edition, meta) {
            run(
              `INSERT INTO reading_positions (id, position_json,edition, server_seq, change_id, dirty,
               deleted, device_id, updated_at, format_version)
               VALUES (?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET edition=excluded.edition,format_version=excluded.format_version,position_json = excluded.position_json,
               change_id = excluded.change_id, dirty = 1, deleted = 0,
               device_id = excluded.device_id, updated_at = excluded.updated_at`,
              resourceId,
              positionJson,
              edition,
              meta.changeId,
              meta.deviceId,
              meta.at,
              READING_FORMAT
            )
            // Not written to local_changes: positions change on every page turn and
            // the row itself (dirty = 1) is all that sync needs.
          }
        }
        return work(tx)
      })
    }
  }
}
