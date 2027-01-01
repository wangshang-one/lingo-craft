import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { EntryRow, ExcerptRow, WordsStore, WordsTransaction } from '../use-cases/words'
import type { DatabaseEngine } from './connection'
import { parseStoredExample } from '../modules/words'

// Row format of the synchronized word tables (format 8, 0086).
export const WORDS_FORMAT = 1
export const EXAMPLES_FORMAT = 1

const entryRow = (row: Record<string, unknown>): EntryRow => ({
  id: String(row.id),
  language: String(row.language),
  headword: String(row.headword),
  reading: String(row.reading),
  sourceJson: row.source_json === null ? null : String(row.source_json),
  createdAt: String(row.created_at)
})

const excerptRow = (row: Record<string, unknown>, prefix = ''): ExcerptRow => ({
  id: String(row[`${prefix}id`]),
  resourceId: String(row[`${prefix}resource_id`]),
  assetId: String(row[`${prefix}asset_id`]),
  edition: String(row[prefix + 'edition']),
  anchorJson: String(row[`${prefix}anchor_json`]),
  text: String(row[`${prefix}text`]),
  createdAt: String(row[`${prefix}created_at`])
})

export function createWordsStore(engine: DatabaseEngine): WordsStore {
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
        const sync = (meta: { changeId: string; deviceId: string; at: string }) => [
          meta.changeId,
          meta.deviceId,
          meta.at,
          WORDS_FORMAT
        ]
        const tx: WordsTransaction = {
          listExamples(entryId) {
            return sql(
              db,
              'SELECT * FROM word_examples WHERE entry_id = ? AND deleted = 0 ORDER BY created_at, id'
            )
              .all(entryId)
              .map((row) =>
                parseStoredExample({
                  id: row.id,
                  entryId: row.entry_id,
                  ja: row.ja,
                  reading: row.reading,
                  zh: row.zh,
                  source: row.source,
                  model: row.model,
                  edited: row.edited === 1,
                  createdAt: row.created_at
                })
              )
              .filter((row) => row !== null)
          },
          insertExample(row, meta) {
            run(
              `INSERT INTO word_examples (id, entry_id, ja, reading, zh, source, model, edited, created_at,
                 server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
              row.id,
              row.entryId,
              row.ja,
              row.reading,
              row.zh,
              row.source,
              row.model,
              row.edited ? 1 : 0,
              row.createdAt,
              meta.changeId,
              meta.deviceId,
              meta.at,
              EXAMPLES_FORMAT
            )
          },
          deleteExample(id, meta) {
            const row = get('SELECT deleted FROM word_examples WHERE id = ?', id)
            if (!row) return false
            if (row.deleted !== 1)
              run(
                'UPDATE word_examples SET deleted = 1, dirty = 1, change_id = ?, device_id = ?, updated_at = ? WHERE id = ?',
                meta.changeId,
                meta.deviceId,
                meta.at,
                id
              )
            return true
          },
          exampleReceipt(key) {
            const row = get(
              'SELECT intent, result_json FROM operation_receipts WHERE request_key = ?',
              key
            )
            return row ? { intent: String(row.intent), result: String(row.result_json) } : null
          },
          putExampleReceipt(key, intent, result, meta) {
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
          findEntry(id) {
            const row = get('SELECT * FROM language_entries WHERE id = ? AND deleted = 0', id)
            return row ? entryRow(row) : null
          },
          insertEntry(row, meta) {
            run(
              `INSERT INTO language_entries (id, language, headword, reading, source_json, created_at,
               server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
               VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
              row.id,
              row.language,
              row.headword,
              row.reading,
              row.sourceJson,
              row.createdAt,
              ...sync(meta)
            )
          },
          findSave(id) {
            const row = get('SELECT deleted FROM entry_saves WHERE id = ?', id)
            return row ? { deleted: row.deleted === 1 } : null
          },
          putSave(id, entryId, savedAt, deleted, meta) {
            run(
              `INSERT INTO entry_saves (id, entry_id, saved_at, server_seq, change_id, dirty, deleted,
               device_id, updated_at, format_version)
               VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET saved_at = excluded.saved_at,
               change_id = excluded.change_id, dirty = 1, deleted = excluded.deleted,
               device_id = excluded.device_id, updated_at = excluded.updated_at`,
              id,
              entryId,
              savedAt,
              meta.changeId,
              deleted ? 1 : 0,
              meta.deviceId,
              meta.at,
              WORDS_FORMAT
            )
          },
          insertExcerpt(row, meta) {
            return (
              Number(
                run(
                  `INSERT OR IGNORE INTO excerpts (id, resource_id, asset_id,edition, anchor_json,
                   text, created_at, server_seq, change_id, dirty, deleted, device_id, updated_at,
                   format_version) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
                  row.id,
                  row.resourceId,
                  row.assetId,
                  row.edition,
                  row.anchorJson,
                  row.text,
                  row.createdAt,
                  meta.changeId,
                  meta.deviceId,
                  meta.at,
                  2
                ).changes
              ) > 0
            )
          },
          insertEncounter(row, meta) {
            return (
              Number(
                run(
                  `INSERT OR IGNORE INTO encounters (id, entry_id, excerpt_id, created_at, server_seq,
                   change_id, dirty, deleted, device_id, updated_at, format_version)
                   VALUES (?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
                  row.id,
                  row.entryId,
                  row.excerptId,
                  row.createdAt,
                  ...sync(meta)
                ).changes
              ) > 0
            )
          },
          listSaved(limit, query = '') {
            return sql(
              db,
              `SELECT e.*, s.saved_at,
                 (SELECT count(*) FROM encounters c WHERE c.entry_id = e.id AND c.deleted = 0) AS encounters
               FROM entry_saves s JOIN language_entries e ON e.id = s.entry_id AND e.deleted = 0
               WHERE s.deleted = 0 AND (instr(lower(e.headword), lower(?)) > 0 OR instr(lower(e.reading), lower(?)) > 0)
               ORDER BY s.saved_at DESC, e.id LIMIT ?`
            )
              .all(query, query, limit)
              .map((row) => ({
                entry: entryRow(row),
                savedAt: String(row.saved_at),
                encounters: Number(row.encounters)
              }))
          },
          encountersOf(entryId, limit) {
            return sql(
              db,
              `SELECT c.id AS encounter_id, c.created_at AS encounter_at, x.id AS x_id,
                 x.resource_id AS x_resource_id, x.asset_id AS x_asset_id,
                 x.edition AS x_edition, x.anchor_json AS x_anchor_json, x.text AS x_text,
                 x.created_at AS x_created_at
               FROM encounters c JOIN excerpts x ON x.id = c.excerpt_id AND x.deleted = 0
               WHERE c.entry_id = ? AND c.deleted = 0 ORDER BY c.created_at DESC, c.id LIMIT ?`
            )
              .all(entryId, limit)
              .map((row) => ({
                encounterId: String(row.encounter_id),
                createdAt: String(row.encounter_at),
                excerpt: excerptRow(row, 'x_')
              }))
          },
          listExcerpts(limit) {
            return sql(
              db,
              'SELECT * FROM excerpts WHERE deleted = 0 ORDER BY created_at DESC, id LIMIT ?'
            )
              .all(limit)
              .map((row) => excerptRow(row))
          },
          activeSaves(ids) {
            if (!ids.length) return []
            return sql(
              db,
              `SELECT id FROM entry_saves WHERE deleted = 0 AND id IN (SELECT value FROM json_each(?))`
            )
              .all(JSON.stringify(ids))
              .map((row) => String(row.id))
          }
        }
        return work(tx)
      })
    }
  }
}
