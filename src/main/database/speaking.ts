import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { SpeakingRow, SpeakingStore, SpeakingTransaction } from '../use-cases/speaking'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized speaking_attempts table (format 10, 0089).
export const SPEAKING_FORMAT = 3

const toRow = (row: Record<string, SQLInputValue>): SpeakingRow => ({
  digest: row.recording_digest === null ? null : String(row.recording_digest),
  sourceJson: row.source_json === null ? null : String(row.source_json),
  id: String(row.id),
  text: String(row.target_text),
  language: String(row.language),
  status: String(row.status),
  resultJson: row.result_json === null ? null : String(row.result_json),
  error: row.error === null ? null : String(row.error),
  durationMs: Number(row.duration_ms),
  recording: row.recording === null ? null : String(row.recording),
  engine: String(row.engine),
  createdAt: String(row.created_at)
})

export function createSpeakingStore(engine: DatabaseEngine): SpeakingStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  const COLUMNS =
    'id, target_text, language, status, result_json, error, duration_ms, recording, engine, created_at, source_json, recording_digest'
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const tx: SpeakingTransaction = {
          validSource(source) {
            const row = sql(
              db,
              "SELECT a.resource_id,a.size FROM assets a JOIN resources r ON r.id=a.resource_id AND r.deleted=0 WHERE a.id=? AND r.kind='pdf' AND a.deleted=0"
            ).get(source.assetId)
            return !!row && row.resource_id === source.resourceId && row.size === source.assetSize
          },
          find(id) {
            const row = sql(
              db,
              `SELECT ${COLUMNS} FROM speaking_attempts WHERE id = ? AND deleted = 0`
            ).get(id)
            return row ? toRow(row as Record<string, SQLInputValue>) : null
          },
          insert(row, meta) {
            sql(
              db,
              `INSERT INTO speaking_attempts (${COLUMNS}, server_seq, change_id, dirty, deleted,
               device_id, updated_at, format_version)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`
            ).run(
              row.id,
              row.text,
              row.language,
              row.status,
              row.resultJson,
              row.error,
              row.durationMs,
              row.recording,
              row.engine,
              row.createdAt,
              row.sourceJson ?? null,
              row.digest,
              meta.changeId,
              meta.deviceId,
              meta.at,
              SPEAKING_FORMAT
            )
          },
          update(id, fields, meta) {
            sql(
              db,
              `UPDATE speaking_attempts SET status = ?, result_json = ?, error = ?, engine = ?,
               change_id = ?, dirty = 1, device_id = ?, updated_at = ? WHERE id = ?`
            ).run(
              fields.status,
              fields.resultJson,
              fields.error,
              fields.engine,
              meta.changeId,
              meta.deviceId,
              meta.at,
              id
            )
          },
          listFor(text, language, limit) {
            return sql(
              db,
              `SELECT ${COLUMNS} FROM speaking_attempts
               WHERE target_text = ? AND language = ? AND deleted = 0
               ORDER BY created_at DESC, id DESC LIMIT ?`
            )
              .all(text, language, limit)
              .map((row) => toRow(row as Record<string, SQLInputValue>))
          }
        }
        return work(tx)
      })
    }
  }
}
