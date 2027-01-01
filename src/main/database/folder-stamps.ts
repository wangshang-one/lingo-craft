import { collisions, held } from '../folder/settle'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { DatabaseError } from './protocol'
import { SIMPLE, isSimple, simpleRecord } from './records'
import { decode, same, covers, ordered, type Line, type NoteFile } from '../folder/forms'
import { parseSpeakingSource } from '../use-cases/speaking'
import { parseStoredResult } from '../modules/speech'

const VERSION = 'dictionary-style-version'
const TEXT = 'note-file'
// 0136. The trigger queue is empty on commit. Its rows are the keys touched by this transaction.
export function installFolder(db: DatabaseSync) {
  db.exec(`
ALTER TABLE notes ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
CREATE TABLE folder_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),computer TEXT NOT NULL,last TEXT NOT NULL DEFAULT '',root TEXT) STRICT;
CREATE TABLE folder_rows(kind TEXT NOT NULL,id TEXT NOT NULL,part TEXT NOT NULL DEFAULT '',change TEXT NOT NULL,item TEXT NOT NULL,waiting INTEGER NOT NULL,parent TEXT,disputed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(kind,id,part)) STRICT;
CREATE INDEX folder_parent ON folder_rows(parent) WHERE parent IS NOT NULL;
CREATE INDEX folder_notes ON folder_rows(kind,id) WHERE kind IN ('note-file','note-deletion');
CREATE INDEX folder_wait ON folder_rows(waiting) WHERE waiting=1;
CREATE INDEX folder_id ON folder_rows(id,kind);
CREATE TABLE folder_keys(id TEXT,branch TEXT,counts TEXT NOT NULL,current INTEGER NOT NULL,PRIMARY KEY(id,branch)) STRICT;
CREATE UNIQUE INDEX current_branch ON folder_keys(id) WHERE current=1;
CREATE TABLE folder_newer(kind TEXT,id TEXT,raw TEXT,source TEXT NOT NULL,parent TEXT,PRIMARY KEY(kind,id,raw)) STRICT;
CREATE TABLE folder_inputs(kind TEXT,id TEXT,raw TEXT,parent TEXT,PRIMARY KEY(kind,id,raw)) STRICT;
CREATE INDEX input_parent ON folder_inputs(parent);
CREATE TABLE folder_changes(kind TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(kind,id)) STRICT;
`)
  db.prepare('INSERT INTO folder_state(singleton,computer) VALUES(1,?)').run(randomUUID())
  for (const [kind, table] of [
    ...Object.entries(SIMPLE).map(([kind, value]) => [kind, value.table]),
    ['note', 'notes'],
    [VERSION, 'dictionary_style_versions']
  ]) {
    // Settings and their triggers arrive together in migration 23.
    if (kind !== 'setting') installTriggers(db, kind, table)
  }
  db.exec(
    "CREATE TRIGGER folder_remove_version AFTER DELETE ON dictionary_style_versions BEGIN DELETE FROM folder_rows WHERE kind='dictionary-style-version' AND id=OLD.id; END;"
  )
}
export function installTriggers(db: DatabaseSync, kind: string, table: string) {
  const guard =
    kind === 'note'
      ? 'NEW.change_id<>OLD.change_id OR NEW.title_revision<>OLD.title_revision OR NEW.body_revision<>OLD.body_revision OR NEW.deleted<>OLD.deleted OR NEW.purged<>OLD.purged'
      : kind === VERSION
        ? 'NEW.revision<>OLD.revision'
        : 'NEW.change_id<>OLD.change_id'
  db.exec(`
INSERT INTO folder_changes SELECT '${kind}',id FROM ${table};
CREATE TRIGGER folder_insert_${table} AFTER INSERT ON ${table} BEGIN
INSERT OR IGNORE INTO folder_changes VALUES('${kind}',NEW.id); END;
CREATE TRIGGER folder_update_${table} AFTER UPDATE ON ${table} WHEN ${guard} BEGIN
INSERT OR IGNORE INTO folder_changes VALUES('${kind}',NEW.id); END;`)
}
export function makeSql(db: DatabaseSync) {
  const statements = new Map<string, ReturnType<typeof db.prepare>>()
  return (query: string) => {
    let statement = statements.get(query)
    if (!statement) {
      statement = db.prepare(query)
      statements.set(query, statement)
    }
    return statement
  }
}
export function saveItem(sql: ReturnType<typeof makeSql>, item: Line | NoteFile, waiting: boolean) {
  const text = 'counts' in item
  const kind = text ? TEXT : item.kind
  const part = !text && kind === 'note-deletion' ? item.change : ''
  const parent = text
    ? item.from
    : kind === 'note-deletion'
      ? String(item.data.from ?? '') || null
      : null
  sql(
    'INSERT OR REPLACE INTO folder_rows(kind,id,part,change,item,waiting,parent) VALUES(?,?,?,?,?,?,?)'
  ).run(
    kind,
    item.id,
    part,
    text ? item.revision : item.change,
    JSON.stringify(item),
    +waiting,
    parent
  )
}
function cleanSpeech(data: Record<string, unknown>) {
  const clean = (value: unknown, parse: (input: unknown) => unknown) => {
    try {
      return JSON.stringify(parse(JSON.parse(String(value)))) || null
    } catch {
      return null
    }
  }
  data.source = clean(data.source, parseSpeakingSource)
  data.result = clean(data.result, parseStoredResult)
  if (data.source === 'null') data.source = null
  if (data.result === 'null') data.result = null
  if (typeof data.recording === 'string') data.recording = data.recording.split(/[\\/]/).pop()
  if (
    ![
      'invalid_request',
      'encryption_unavailable',
      'not_configured',
      'unauthorized',
      'rate_limited',
      'network',
      'service_unavailable',
      'failed'
    ].includes(String(data.error))
  )
    data.error = null
}
export function createStamper(db: DatabaseSync, now: () => Date) {
  // A removed version has no row left to stamp. Queue its key for the guard
  // even in libraries that already have the original cleanup trigger.
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS guard_removed_version
    BEFORE DELETE ON dictionary_style_versions
    WHEN EXISTS (SELECT 1 FROM folder_newer WHERE kind='${VERSION}' AND id=OLD.id)
    BEGIN INSERT OR IGNORE INTO folder_changes VALUES('${VERSION}',OLD.id); END;`)
  const sql = makeSql(db)
  const tables: Record<string, string> = {
    note: 'notes',
    [VERSION]: 'dictionary_style_versions',
    ...Object.fromEntries(Object.entries(SIMPLE).map(([kind, value]) => [kind, value.table]))
  }
  const get = <T>(query: string, ...args: SQLInputValue[]) =>
    sql(query).get(...args) as T | undefined
  const fetch = (kind: string, id: string) =>
    get<{ item: string }>('SELECT item FROM folder_rows WHERE kind=? AND id=?', kind, id)?.item as
      string | undefined
  // Rule 1: the trigger queue is part of this transaction, including rollback.
  function stamp() {
    const changes = sql('SELECT * FROM folder_changes ORDER BY rowid').all()
    if (!changes.length) return
    let last = Date.parse(String(sql('SELECT last FROM folder_state').get()!.last)) || 0
    for (const change of changes) {
      const kind = String(change.kind)
      const id = String(change.id)
      const table = tables[kind]
      const r = sql('SELECT * FROM ' + table + ' WHERE id=?').get(id)
      if (
        (kind === 'speaking-attempt' &&
          sql("SELECT 1 FROM folder_newer WHERE kind='recording-keep' AND id=?").get(id)) ||
        sql('SELECT 1 FROM folder_newer WHERE kind=? AND id=?').get(kind, id)
      )
        throw new DatabaseError('record_newer')
      if (!r) continue
      if (kind === 'note' && r.purged) {
        // A replay of an already seen ancestor needs no new confirmation.
        const raw = fetch(TEXT, id)
        const base: NoteFile | undefined = raw && JSON.parse(raw)
        const inputs = sql("SELECT raw FROM folder_inputs WHERE kind='note' AND id=?")
          .all(id)
          .map((row) => decode(String(row.raw)) as Line | NoteFile)
        const texts = inputs.filter((input) => 'counts' in input)
        const collision = collisions(base ? [base, ...texts] : texts)
        for (const input of inputs) {
          if (
            'counts' in input &&
            base &&
            covers(base.counts, input.counts) &&
            (!covers(input.counts, base.counts) || same(base, input))
          )
            continue
          if (
            !('counts' in input) &&
            input.kind === 'note' &&
            fetch('note', id) === JSON.stringify(input)
          )
            continue
          if ('counts' in input) {
            const children = sql('SELECT item FROM folder_rows WHERE parent=?')
              .all(id)
              .map((row) => JSON.parse(String(row.item)) as NoteFile | Line)
            if (
              held(
                input,
                children,
                (child) => !!sql('SELECT 1 FROM notes WHERE id=?').get(child),
                collision(input)
              )
            )
              continue
          }
          throw Error('Note settlement pending')
        }
      }
      const old = fetch(kind, id)
      if (isSimple(kind) && old && JSON.parse(old).change === r.change_id) continue
      last = Math.max(last + 1, now().getTime())
      const time = new Date(last).toISOString()
      const style =
        kind === VERSION
          ? get<{ device_id: string; revision: string; updated_at: string }>(
              'SELECT device_id,revision,updated_at FROM dictionary_styles WHERE id=?',
              String(r.dictionary_id)
            )
          : null
      const device = String(
        r.device_id ?? style?.device_id ?? sql('SELECT computer FROM folder_state').get()!.computer
      )
      const line = (
        entity: string,
        data: Record<string, unknown>,
        format = 1,
        deleted = false
      ): Line => ({
        v: 1,
        kind: entity,
        id,
        format,
        deleted,
        device,
        change: String(r.change_id ?? id),
        time,
        data
      })
      if (kind === VERSION) {
        const savedAt = style?.revision === r.revision ? style.updated_at : r.saved_at
        sql('UPDATE dictionary_style_versions SET saved_at=? WHERE id=?').run(savedAt, id)
        saveItem(
          sql,
          line(kind, {
            dictionaryId: r.dictionary_id,
            revision: r.revision,
            style: r.style_json,
            savedAt
          }),
          true
        )
        continue
      }
      sql('UPDATE ' + table + ' SET updated_at=? WHERE id=?').run(time, id)
      if (isSimple(kind)) {
        const record = simpleRecord(kind, r)
        const data = JSON.parse(record.data)
        if (kind === 'speaking-attempt') cleanSpeech(data)
        saveItem(sql, line(kind, data, record.formatVersion, record.deleted), true)
        continue
      }
      const raw = fetch(TEXT, id)
      const previous: NoteFile | undefined = raw && JSON.parse(raw)
      if (r.purged) {
        if (sql("SELECT 1 FROM folder_rows WHERE kind='note-deletion' AND id=?").get(id)) continue
        sql("DELETE FROM folder_rows WHERE id=? AND kind IN ('note','note-file')").run(id)
        sql('UPDATE folder_keys SET current=0 WHERE id=?').run(id)
        saveItem(
          sql,
          line('note-deletion', { counts: previous?.counts ?? {}, from: previous?.from ?? null }),
          true
        )
        continue
      }
      if (
        !previous ||
        previous.titleRevision !== r.title_revision ||
        previous.bodyRevision !== r.body_revision
      ) {
        const counts = { ...previous?.counts }
        const key = get<{ branch: string; counts: string }>(
          'SELECT * FROM folder_keys WHERE id=? AND current=1',
          id
        )
        const branch = key && covers(counts, JSON.parse(key.counts)) ? key.branch : randomUUID()
        counts[branch] = (counts[branch] ?? 0) + 1
        rememberBranch(sql, id, branch, counts)
        sql('UPDATE notes SET hidden=0 WHERE id=?').run(id)
        sql('UPDATE note_revisions SET created_at=? WHERE note_id=? AND revision=?').run(
          time,
          id,
          String(r.revision)
        )
        saveItem(
          sql,
          {
            v: 1,
            id,
            format: 1,
            counts: ordered(counts),
            from: previous?.from ?? null,
            savedAt: time,
            createdAt: String(r.created_at),
            device,
            revision: String(r.revision),
            titleRevision: String(r.title_revision),
            bodyRevision: String(r.body_revision),
            title: String(r.title),
            body: String(r.body_json)
          },
          true
        )
      }
      const trash = old ? JSON.parse(old).data.trashed : false
      if (trash !== !!r.deleted) saveItem(sql, line('note', { trashed: !!r.deleted }), true)
    }
    sql('UPDATE folder_state SET last=?').run(new Date(last).toISOString())
    sql('DELETE FROM folder_changes').run()
  }
  return stamp
}

export function rememberBranch(
  sql: ReturnType<typeof makeSql>,
  id: string,
  branch: string,
  counts: Record<string, number>
) {
  sql('UPDATE folder_keys SET current=0 WHERE id=? AND branch<>? AND current=1').run(id, branch)
  sql('INSERT OR REPLACE INTO folder_keys VALUES(?,?,?,1)').run(id, branch, JSON.stringify(counts))
}
