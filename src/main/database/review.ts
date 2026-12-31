import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { ReviewRating } from '../modules/review'
import type { ReviewStore, ReviewTransaction } from '../use-cases/review'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized review tables (format 9, 0087).
export const REVIEW_FORMAT = 1
export const REVIEW_EVENT_FORMAT = 2
export const REVIEW_RETRACTION_FORMAT = 1
export const REVIEW_SETTINGS_FORMAT = 1

export function createReviewStore(engine: DatabaseEngine): ReviewStore {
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
        const tx: ReviewTransaction = {
          setting() {
            const n = sql(
              db,
              'SELECT new_limit FROM review_settings WHERE deleted = 0 ORDER BY updated_at DESC, id LIMIT 1'
            ).get()?.new_limit
            return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 100 ? n : 20
          },
          setSetting(id, limit, meta) {
            run(
              `INSERT INTO review_settings (id, new_limit, change_id, dirty, device_id, updated_at, format_version)
              VALUES (?, ?, ?, 1, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET new_limit = excluded.new_limit,
              change_id = excluded.change_id, dirty = 1, deleted = 0, device_id = excluded.device_id, updated_at = excluded.updated_at`,
              id,
              limit,
              meta.changeId,
              meta.deviceId,
              meta.at
            )
          },
          receipt(key) {
            const row = sql(
              db,
              'SELECT intent, result_json FROM operation_receipts WHERE request_key = ?'
            ).get(key)
            return row ? { intent: String(row.intent), result: String(row.result_json) } : null
          },
          putReceipt(key, intent, result, meta) {
            run(
              `INSERT INTO operation_receipts (request_key, encoding_version, intent, outcome, result_json, source, device_id, created_at)
              VALUES (?, 1, ?, 'committed', ?, 'ui', ?, ?)`,
              key,
              intent,
              result,
              meta.deviceId,
              meta.at
            )
          },
          insertRetraction(id, eventId, meta) {
            run(
              `INSERT OR IGNORE INTO review_retractions (id, event_id, created_at, change_id, dirty, device_id, updated_at, format_version)
              VALUES (?, ?, ?, ?, 1, ?, ?, 1)`,
              id,
              eventId,
              meta.at,
              meta.changeId,
              meta.deviceId,
              meta.at
            )
          },
          allAnswers() {
            return sql(
              db,
              `SELECT a.*, e.entry_id, e.kind,
              EXISTS(SELECT 1 FROM review_retractions r WHERE r.event_id = a.id AND r.deleted = 0 AND r.device_id = a.device_id) AS retracted
              FROM review_events a JOIN exercises e ON e.id = a.exercise_id AND e.deleted = 0
              WHERE a.deleted = 0 AND a.rating BETWEEN 1 AND 4 ORDER BY a.reviewed_at, a.id`
            )
              .all()
              .flatMap((row) => {
                if (
                  !['recognition', 'recall', 'listening'].includes(String(row.kind)) ||
                  !Number.isFinite(Date.parse(String(row.reviewed_at)))
                )
                  return []
                return [
                  {
                    id: String(row.id),
                    exerciseId: String(row.exercise_id),
                    entryId: String(row.entry_id),
                    kind: row.kind as 'recognition' | 'recall' | 'listening',
                    rating: row.rating as ReviewRating,
                    reviewedAt: String(row.reviewed_at),
                    deviceId: String(row.device_id),
                    responseJson: row.response_json == null ? null : String(row.response_json),
                    retracted: row.retracted === 1
                  }
                ]
              })
          },
          savedEntries: (limit) =>
            sql(
              db,
              `SELECT e.id, e.headword, e.reading, e.source_json, s.saved_at FROM entry_saves s
               JOIN language_entries e ON e.id = s.entry_id AND e.deleted = 0
               WHERE s.deleted = 0 ORDER BY s.saved_at, e.id LIMIT ?`
            )
              .all(limit)
              .map((row) => ({
                entryId: String(row.id),
                headword: String(row.headword),
                reading: String(row.reading),
                sourceJson: row.source_json === null ? null : String(row.source_json),
                savedAt: String(row.saved_at)
              })),
          latestExcerpts(entryIds) {
            if (!entryIds.length) return new Map()
            const result = new Map<string, string>()
            for (const row of sql(
              db,
              `SELECT c.entry_id, x.text FROM encounters c
               JOIN excerpts x ON x.id = c.excerpt_id AND x.deleted = 0
               WHERE c.deleted = 0 AND c.entry_id IN (SELECT value FROM json_each(?))
               ORDER BY c.created_at DESC, c.id`
            ).all(JSON.stringify(entryIds)))
              if (!result.has(String(row.entry_id)))
                result.set(String(row.entry_id), String(row.text))
            return result
          },
          exercisesFor(entryIds, kind = 'recognition') {
            if (!entryIds.length) return new Map()
            return new Map(
              sql(
                db,
                `SELECT id, entry_id, prompt_json FROM exercises WHERE deleted = 0
                 AND kind = ? AND entry_id IN (SELECT value FROM json_each(?))`
              )
                .all(kind, JSON.stringify(entryIds))
                .map((row) => [
                  String(row.entry_id),
                  { id: String(row.id), promptJson: String(row.prompt_json) }
                ])
            )
          },
          answersFor(exerciseIds) {
            const result = new Map<
              string,
              { id: string; rating: ReviewRating; reviewedAt: string }[]
            >()
            if (!exerciseIds.length) return result
            // Time order, then ID, so every computer replays the same sequence.
            for (const row of sql(
              db,
              `SELECT id, exercise_id, rating, reviewed_at FROM review_events a WHERE deleted = 0
               AND NOT EXISTS(SELECT 1 FROM review_retractions r WHERE r.event_id = a.id AND r.deleted = 0 AND r.device_id = a.device_id)
               AND exercise_id IN (SELECT value FROM json_each(?)) ORDER BY reviewed_at, id`
            ).all(JSON.stringify(exerciseIds))) {
              const key = String(row.exercise_id)
              const list = result.get(key) ?? []
              list.push({
                id: String(row.id),
                rating: Number(row.rating) as ReviewRating,
                reviewedAt: String(row.reviewed_at)
              })
              result.set(key, list)
            }
            return result
          },
          findExercise(id) {
            const row = sql(
              db,
              'SELECT entry_id, kind, prompt_json FROM exercises WHERE id = ? AND deleted = 0'
            ).get(id)
            return row
              ? {
                  entryId: String(row.entry_id),
                  kind: String(row.kind),
                  promptJson: String(row.prompt_json)
                }
              : null
          },
          insertExercise(row, meta) {
            run(
              `INSERT OR IGNORE INTO exercises (id, entry_id, kind, prompt_json, created_at, server_seq,
               change_id, dirty, deleted, device_id, updated_at, format_version)
               VALUES (?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
              row.id,
              row.entryId,
              row.kind,
              row.promptJson,
              row.createdAt,
              meta.changeId,
              meta.deviceId,
              meta.at,
              REVIEW_FORMAT
            )
          },
          insertAnswer(row, meta) {
            return (
              Number(
                run(
                  `INSERT OR IGNORE INTO review_events (id, exercise_id, rating, reviewed_at, scheduler, response_json,
                   server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
                   VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
                  row.id,
                  row.exerciseId,
                  row.rating,
                  row.reviewedAt,
                  row.scheduler,
                  row.responseJson ?? null,
                  meta.changeId,
                  meta.deviceId,
                  meta.at,
                  REVIEW_EVENT_FORMAT
                ).changes
              ) > 0
            )
          }
        }
        return work(tx)
      })
    }
  }
}
