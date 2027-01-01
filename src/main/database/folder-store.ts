import { audioHeld, rememberWish, recordingStore } from './recordings'
import { isAttemptId } from '../use-cases/speaking'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DatabaseEngine } from './connection'
import { rememberBranch, makeSql, saveItem } from './folder-stamps'
import { isSimple, SIMPLE, simpleValues, recordTools } from './records'
import { inspectNoteBody } from '../modules/notes'
import { defaultNoteBudgets } from '../use-cases/note-operations'

import {
  signed,
  same,
  decode,
  covers,
  copyOf,
  derived,
  wins,
  validLine,
  validText,
  type NoteFile,
  type Line
} from '../folder/forms'
import { resolveTexts } from '../folder/settle'

export function computerId(engine: DatabaseEngine) {
  return engine.transaction((db) =>
    String(db.prepare('SELECT computer FROM folder_state').get()!.computer)
  )
}
export function newComputer(engine: DatabaseEngine) {
  const computer = randomUUID()
  engine.transaction((db) => {
    db.prepare('UPDATE folder_state SET computer=?').run(computer)
    db.exec(
      'DELETE FROM folder_keys; DELETE FROM folder_images; DELETE FROM recording_files; DELETE FROM file_imports; DELETE FROM former_removed'
    )
    // A restored copy cannot tell how far the original computer got.
    db.exec(
      "UPDATE tasks SET state='failed',error='restored' WHERE state='running' AND kind IN ('dictionary.import','dictionary.purge')"
    )
  })
  return computer
}

export interface Changes {
  notes: Set<string>
  copies: { noteId: string; copyId: string }[]
  other: boolean
}
export type Item = NoteFile | Line
export interface Stored {
  item: Item
  waiting: boolean
  hidden: boolean
}
const TEXT = 'note-file'
const STYLE = 'dictionary-style-version'
const DELETE = 'note-deletion'
const asRecord = (line: Line) => ({
  entity: line.kind,
  id: line.id,
  baseSeq: null,
  changeId: line.change,
  deleted: line.deleted,
  deviceId: line.device,
  updatedAt: line.time,
  formatVersion: line.format,
  data: JSON.stringify(line.data)
})
const unpack = (r: Record<string, unknown>): Stored => ({
  item: JSON.parse(String(r.item)),
  waiting: !!r.waiting,
  hidden: !!r.hidden
})
export type FolderStore = ReturnType<typeof createFolderStore>
export function createFolderStore(
  engine: DatabaseEngine,
  options: { newId: () => string; now: () => Date; understood?: Readonly<Record<string, number>> }
) {
  const tools = recordTools(options)
  const {
    run,
    one,
    sql,
    markPurged,
    insertNote,
    recordChange,
    addHistory,
    replaceReferences,
    logConflict
  } = tools
  // Rule 1: incoming versions have their own stamps. Only consume the queue inside this transaction.
  function receive<T>(work: (db: DatabaseSync) => T) {
    return engine.transaction((db) => {
      const result = work(db)
      // Rule 1. Incoming changes already carry the clock and counts of the writer.
      run(db, 'DELETE FROM folder_changes')
      return result
    })
  }
  function lineHere(db: DatabaseSync, kind: string, id: string): Line | undefined {
    const row = one<{ item: string }>(
      db,
      'SELECT item FROM folder_rows WHERE kind=? AND id=?',
      kind,
      id
    )
    return row && JSON.parse(row.item)
  }
  function noteHere(db: DatabaseSync, id: string): NoteFile | undefined {
    const row = one<{ item: string }>(
      db,
      "SELECT item FROM folder_rows WHERE kind='note-file' AND id=?",
      id
    )
    return row && JSON.parse(row.item)
  }
  function deleted(db: DatabaseSync, id: string) {
    return sql(db, "SELECT item FROM folder_rows WHERE kind='note-deletion' AND id=?")
      .all(id)
      .map((r) => JSON.parse(String(r.item)) as Line)
  }
  function refresh(db: DatabaseSync, file: NoteFile, changes: Changes, waiting: boolean) {
    const { id } = file
    const trash = lineHere(db, 'note', id)
    const revision = trash ? derived(file.revision, trash.change) : file.revision
    const time = trash && trash.time > file.savedAt ? trash.time : file.savedAt
    const old = one<{
      revision: string
      hidden: number
      body_revision: string
      updated_at: string
      deleted: number
    }>(db, 'SELECT revision,hidden,body_revision,updated_at,deleted FROM notes WHERE id=?', id)
    const raw = JSON.stringify(file)
    const before = one<{ item: string }>(
      db,
      "SELECT item FROM folder_rows WHERE kind='note-file' AND id=?",
      id
    )
    if (before?.item !== raw) saveItem(prepare(db), file, waiting)
    if (
      old?.revision === revision &&
      !old.hidden &&
      old.updated_at === time &&
      old.deleted === Number(!!trash?.data.trashed) &&
      before?.item === raw
    )
      return
    const values = [
      revision,
      file.titleRevision,
      file.bodyRevision,
      file.title,
      file.body,
      file.createdAt,
      revision,
      +!!trash?.data.trashed,
      file.device,
      time,
      id
    ]
    if (old)
      run(
        db,
        `UPDATE notes SET revision=?,title_revision=?,body_revision=?,title=?,body_json=?,created_at=?,change_id=?,deleted=?,device_id=?,updated_at=?,dirty=0,hidden=0 WHERE id=?`,
        ...values
      )
    else
      insertNote(
        db,
        id,
        { ...file, revision, bodyJson: file.body },
        {
          at: time,
          device: file.device,
          change: revision,
          dirty: false,
          trashed: !!trash?.data.trashed
        }
      )
    const data = { ...file, bodyJson: file.body }
    addHistory(db, id, data, file.device, file.savedAt)
    if (trash) addHistory(db, id, { ...data, revision }, trash.device, time)
    if (old?.body_revision !== file.bodyRevision || old.hidden)
      replaceReferences(db, id, file.bodyRevision, file.body)
    recordChange(db, id, revision, time)
    changes.notes.add(id)
  }
  function purge(db: DatabaseSync, line: Line, changes: Changes) {
    const id = line.id
    const row = one<{ purged: number }>(db, 'SELECT purged FROM notes WHERE id=?', id)
    if (row?.purged) return

    run(db, "DELETE FROM folder_rows WHERE id=? AND kind IN ('note','note-file')", id)
    run(db, 'UPDATE folder_keys SET current=0 WHERE id=?', id)
    markPurged(db, !!row, {
      id,
      revision: line.change,
      titleRevision: line.change,
      bodyRevision: line.change,
      createdAt: line.time,
      device: line.device,
      time: line.time,
      change: line.change,
      format: 2,
      seq: null,
      syncRevision: null
    })
    if (row) {
      recordChange(db, id, line.change, line.time)
      changes.notes.add(id)
    }
  }
  const prepare = (db: DatabaseSync) => (query: string) => sql(db, query)
  function versions(db: DatabaseSync, id: string) {
    run(
      db,
      `DELETE FROM dictionary_style_versions WHERE dictionary_id=? AND (EXISTS(SELECT 1 FROM dictionaries WHERE id=? AND deleted=1) OR id NOT IN (SELECT id FROM dictionary_style_versions WHERE dictionary_id=? ORDER BY saved_at DESC,id DESC LIMIT 20))`,
      id,
      id,
      id
    )
  }
  function conflictingKind(db: DatabaseSync, line: Line) {
    if (line.kind === 'asset' && line.format === 2) {
      const item = sql(db, 'SELECT kind FROM resources WHERE id=?').get(
        String(line.data.resourceId)
      )
      return !!item && item.kind !== String(line.data.relativePath).split('/')[1]
    }
    return (
      line.kind === 'resource' &&
      !!sql(
        db,
        'SELECT 1 FROM assets WHERE resource_id=? AND format_version=2 AND relative_path NOT LIKE ?'
      ).get(line.id, 'files/' + String(line.data.kind) + '/%')
    )
  }
  function takeLine(db: DatabaseSync, line: Line, changes: Changes) {
    const { kind, id, data } = line
    if (kind === 'recording-keep') rememberWish(db, line)
    if (conflictingKind(db, line)) return
    const old = lineHere(db, kind, id)
    if (old && (line.change === old.change || !wins(line, old))) return
    if (kind === 'recording-keep') {
      saveItem(prepare(db), line, false)
      run(db, 'UPDATE recording_files SET undo=NULL WHERE id=? AND undo IS NOT NULL', id)
      changes.other = true
      return
    }
    if (kind === 'note') {
      if (deleted(db, id).length) return
      saveItem(prepare(db), line, false)
      const file = noteHere(db, id)
      if (file && sql(db, 'SELECT id FROM notes WHERE id=? AND hidden=1').get(id))
        run(db, 'UPDATE notes SET deleted=? WHERE id=?', Number(!!data.trashed), id)
      else if (file) refresh(db, file, changes, false)
      return
    }
    // A received line bypasses local stamping. Defer just this line if it
    // removes a held version, keeping both the old rows and the incoming bytes.
    const dictionary =
      kind === STYLE ? String(data.dictionaryId) : kind === 'dictionary' && line.deleted ? id : null
    if (
      kind === STYLE &&
      sql(db, 'SELECT 1 FROM dictionaries WHERE id=? AND deleted=1').get(dictionary)
    )
      return
    if (dictionary) db.exec('SAVEPOINT style_membership')
    if (isSimple(kind)) {
      const record = asRecord(line)
      const exists = !!sql(db, 'SELECT id FROM ' + SIMPLE[kind].table + ' WHERE id=?').get(id)
      tools.writeSimple(db, kind, record, simpleValues(kind, record), exists, line.time)
    } else if (kind === STYLE) {
      run(
        db,
        'INSERT OR REPLACE INTO dictionary_style_versions VALUES(?,?,?,?,?)',
        id,
        String(data.dictionaryId),
        String(data.revision),
        String(data.style),
        String(data.savedAt)
      )
    } else return
    saveItem(prepare(db), line, false)
    if (dictionary) {
      versions(db, dictionary)
      const removedHeld = sql(
        db,
        'SELECT 1 FROM folder_changes c JOIN folder_newer n USING(kind,id) WHERE c.kind=? LIMIT 1'
      ).get(STYLE)
      if (removedHeld) db.exec('ROLLBACK TO style_membership')
      db.exec('RELEASE style_membership')
      if (removedHeld) return false
    }
    changes.other = true
  }
  function takeNote(
    db: DatabaseSync,
    id: string,
    files: NoteFile[],
    removals: Line[],
    changes: Changes
  ) {
    const local = noteHere(db, id)
    if (!local && !files.length && !removals.length) return
    for (const line of removals) {
      if (
        !sql(db, "SELECT 1 FROM folder_rows WHERE kind='note-deletion' AND id=? AND part=?").get(
          id,
          line.change
        )
      )
        saveItem(prepare(db), line, false)
    }
    const gone = deleted(db, id)
    // Rule 7. Include hidden descendants and deletion markers in the same snapshot.
    const children = sql(db, 'SELECT item FROM folder_rows WHERE parent=?')
      .all(id)
      .map((r) => JSON.parse(String(r.item)) as Item)
    const hidden = !!sql(db, 'SELECT 1 FROM notes WHERE id=? AND hidden=1').get(id)
    const disputed = !!sql(
      db,
      "SELECT 1 FROM folder_rows WHERE kind='note-file' AND id=? AND disputed=1"
    ).get(id)
    const result = resolveTexts(
      local,
      hidden,
      disputed,
      files,
      gone,
      children,
      (copyId) => !!sql(db, 'SELECT 1 FROM notes WHERE id=?').get(copyId)
    )
    for (const copy of result.copies) {
      refresh(db, copy, changes, true)
      if (!gone.length) {
        logConflict(db, id, 'body_conflict_copied', options.now().toISOString(), copy.id)
        changes.copies.push({ noteId: id, copyId: copy.id })
      }
    }
    if (gone.length) purge(db, gone[0], changes)
    else if (result.current && (hidden || JSON.stringify(result.current) !== JSON.stringify(local)))
      refresh(
        db,
        result.current,
        changes,
        !files.some((file) => signed(file) === signed(result.current!))
      )
    else if (!result.current && local && !hidden) {
      run(db, 'UPDATE notes SET hidden=1 WHERE id=?', id)
      run(db, "UPDATE folder_rows SET waiting=0 WHERE kind='note-file' AND id=?", id)
      recordChange(db, id, local.revision, options.now().toISOString())
      changes.notes.add(id)
    }
    // A clone can also be known only through the deletion of its copy.
    const winner = result.current
    if (winner) {
      const conflict = children.some((child) => {
        const counts = 'counts' in child ? child.counts : (child.data.counts as NoteFile['counts'])
        return (
          covers(counts, winner.counts) &&
          covers(winner.counts, counts) &&
          ('counts' in child ? !same(winner, child) : child.id !== copyOf(winner))
        )
      })
      // A new file name can stand for zero. Remember settlement on the
      // winning text so rereading the same clone cannot retire its next name.
      if (
        (result.disputed || conflict) &&
        sql(
          db,
          "UPDATE folder_rows SET disputed=1 WHERE kind='note-file' AND id=? AND disputed=0 RETURNING id"
        ).get(id)
      ) {
        run(db, 'UPDATE folder_keys SET current=0 WHERE id=? AND current=1', id)
      }
    }
    return result.damage
  }
  function validate(item: Item, text: boolean) {
    const kind = text ? TEXT : (item as Line).kind
    const format = isSimple(kind)
      ? SIMPLE[kind].format
      : [TEXT, 'note', DELETE, STYLE, 'recording-keep'].includes(kind)
        ? 1
        : 0
    if (
      item.id.includes('\0') ||
      item.id.length > 200 ||
      !Number.isSafeInteger(item.v) ||
      item.v < 1 ||
      !Number.isSafeInteger(item.format) ||
      item.format < 1
    )
      return 'damaged'
    if (
      item.v > 1 ||
      !format ||
      item.format > Math.min(format, options.understood?.[kind] ?? format)
    )
      return 'newer'

    if (text) {
      if (!('counts' in item)) return 'damaged'
      if (!validText(item)) return 'damaged'
      const body = inspectNoteBody(item.body, defaultNoteBudgets.body)
      if (body.kind !== 'editable') return body.kind === 'invalid' ? 'damaged' : 'newer'
    } else {
      if ('counts' in item || !validLine(item)) return 'damaged'
      if (
        kind === 'recording-keep' &&
        (!isAttemptId(item.id) ||
          !isAttemptId(item.change) ||
          item.deleted ||
          typeof item.data.kept !== 'boolean')
      )
        return 'damaged'
      if (
        kind === 'review-settings' &&
        (Number(item.data.newLimit) < 0 || Number(item.data.newLimit) > 100)
      )
        return 'damaged'
      if (kind === 'word-example' && item.data.edited !== 0 && item.data.edited !== 1)
        return 'damaged'
      if (isSimple(kind)) {
        try {
          simpleValues(kind, asRecord(item))
        } catch {
          return 'damaged'
        }
      }
    }
    return null
  }
  function key(item: Item) {
    return 'counts' in item || item.kind === DELETE ? 'note' : item.kind
  }
  function parentOf(item: Item) {
    return 'counts' in item
      ? typeof item.from === 'string'
        ? item.from
        : null
      : item.kind === DELETE
        ? String(item.data?.from ?? '') || null
        : null
  }
  function blockedIn(db: DatabaseSync, kind: string, id: string) {
    if (kind === 'speaking-attempt' || kind === 'recording-keep') return audioHeld(db, id)
    return !!sql(db, 'SELECT 1 FROM folder_newer WHERE kind=? AND id=?').get(kind, id)
  }
  function familyHeld(db: DatabaseSync, id: string) {
    return (
      blockedIn(db, 'note', id) ||
      !!sql(
        db,
        `SELECT 1 FROM folder_newer WHERE kind='note' AND
      (parent=? OR id IN (SELECT id FROM folder_rows WHERE parent=?)
       OR id IN (SELECT parent FROM folder_rows WHERE id=? AND parent IS NOT NULL))`
      ).get(id, id, id)
    )
  }
  function blocked(kind: string, id: string) {
    return engine.transaction((db) => blockedIn(db, kind, id))
  }
  function activeIn(db: DatabaseSync, item: Item) {
    const kind = 'counts' in item ? TEXT : item.kind
    return (
      !blockedIn(db, key(item), item.id) &&
      !!sql(
        db,
        "SELECT 1 FROM folder_rows WHERE kind=? AND id=? AND part=? AND item=? AND waiting=1 AND NOT EXISTS(SELECT 1 FROM notes WHERE id=? AND hidden=1 AND ?='note-file')"
      ).get(
        kind,
        item.id,
        kind === DELETE ? (item as Line).change : '',
        JSON.stringify(item),
        item.id,
        kind
      )
    )
  }
  function active(items: Item[]) {
    return engine.transaction((db) => items.every((item) => activeIn(db, item)))
  }
  function mark(items: Item[]) {
    return engine.transaction((db) => {
      for (const item of items)
        if (!blockedIn(db, key(item), item.id))
          run(
            db,
            'UPDATE folder_rows SET waiting=1 WHERE kind=? AND id=? AND item=? AND waiting=0',
            'counts' in item ? TEXT : item.kind,
            item.id,
            JSON.stringify(item)
          )
    })
  }
  function intake(
    batch: { item: Item; raw: string; source: string; newer: boolean; text: boolean }[],
    last: string,
    changes: Changes
  ) {
    receive((db) => {
      if (last) run(db, 'UPDATE folder_state SET last=max(last,?) WHERE last<?', last, last)
      for (const { item, raw, source, newer, text } of batch)
        if (newer)
          run(
            db,
            'INSERT OR IGNORE INTO folder_newer VALUES(?,?,?,?,?)',
            text ? 'note' : key(item),
            item.id,
            raw,
            source,
            text
              ? typeof (item as NoteFile).from === 'string'
                ? (item as NoteFile).from
                : null
              : parentOf(item)
          )
      for (const { item, raw, newer } of batch) {
        if (newer) continue
        const kind = key(item)
        if (
          kind === 'note' ||
          blockedIn(db, kind, item.id) ||
          (!('counts' in item) && takeLine(db, item, changes) === false)
        ) {
          run(
            db,
            'INSERT OR IGNORE INTO folder_inputs VALUES(?,?,?,?)',
            kind,
            item.id,
            raw,
            parentOf(item)
          )
        }
      }
    })
  }
  function resume(changes: Changes) {
    return receive((db) => {
      // A note hold is released by settle(), in the commit that consumes all versions.
      const held = sql(db, "SELECT * FROM folder_newer WHERE kind<>'note'").all()
      for (const row of held) {
        const item = decode(String(row.raw)) as Item
        if (!validate(item, false)) {
          run(
            db,
            'INSERT OR IGNORE INTO folder_inputs VALUES(?,?,?,?)',
            row.kind,
            row.id,
            row.raw,
            row.parent
          )
          run(
            db,
            'DELETE FROM folder_newer WHERE kind=? AND id=? AND raw=?',
            row.kind,
            row.id,
            row.raw
          )
        }
      }
      for (const row of sql(
        db,
        "SELECT * FROM folder_inputs i WHERE kind<>'note' AND NOT EXISTS(SELECT 1 FROM folder_newer n WHERE n.kind=i.kind AND n.id=i.id)"
      ).all()) {
        if (blockedIn(db, String(row.kind), String(row.id))) continue
        if (takeLine(db, decode(String(row.raw)), changes) === false) continue
        run(
          db,
          'DELETE FROM folder_inputs WHERE kind=? AND id=? AND raw=?',
          row.kind,
          row.id,
          row.raw
        )
      }
      return sql(
        db,
        "SELECT id,parent FROM folder_inputs WHERE kind='note' UNION SELECT id,parent FROM folder_newer WHERE kind='note'"
      ).all()
    })
  }
  // Upgrades of related groups can be committed in either transaction order.
  // Only a still unsupported relative prevents resolving this group.
  function unsupported(row: Record<string, unknown>) {
    return validate(decode(String(row.raw)), String(row.source).endsWith('.json'))
  }
  function incompatible(db: DatabaseSync, id: string) {
    return sql(db, "SELECT raw,source FROM folder_newer WHERE kind='note' AND id=?")
      .all(id)
      .some(unsupported)
  }
  function settle(id: string, observed: NoteFile[], changes: Changes) {
    return receive((db) => {
      const saved = sql(
        db,
        "SELECT raw,parent,source FROM folder_newer WHERE kind='note' AND id=?"
      ).all(id)
      if (saved.some(unsupported)) return
      const related = sql(
        db,
        `SELECT DISTINCT id FROM folder_newer WHERE kind='note' AND id<>? AND
       (parent=? OR id IN (SELECT id FROM folder_rows WHERE parent=?) OR
       id IN (SELECT parent FROM folder_rows WHERE id=? AND parent IS NOT NULL))`
      ).all(id, id, id, id)
      if (related.some((row) => incompatible(db, String(row.id)))) return
      const files = [...observed]
      const removals: Line[] = []
      const inputs = sql(db, "SELECT raw,parent FROM folder_inputs WHERE kind='note' AND id=?").all(
        id
      )
      const trash: Line[] = []
      for (const row of [...inputs, ...saved]) {
        if (row.parent && incompatible(db, String(row.parent))) return
        const item = decode(String(row.raw)) as Item
        if ('counts' in item) {
          if (incompatible(db, copyOf(item))) return
          if (!observed.some((file) => signed(file) === signed(item))) files.push(item)
        } else if (item.kind === DELETE) removals.push(item)
        else trash.push(item)
      }
      const local = noteHere(db, id)
      if (local && incompatible(db, copyOf(local))) return
      for (const line of trash) takeLine(db, line, changes)
      const damage = takeNote(db, id, files, removals, changes)
      if (saved.length) run(db, "DELETE FROM folder_newer WHERE kind='note' AND id=?", id)
      run(db, "DELETE FROM folder_inputs WHERE kind='note' AND id=?", id)
      return damage
    })
  }
  function keys() {
    return engine.transaction((db) =>
      sql(db, 'SELECT * FROM folder_keys')
        .all()
        .map((row) => ({
          id: String(row.id),
          branch: String(row.branch),
          counts: JSON.parse(String(row.counts)) as NoteFile['counts'],
          current: !!row.current
        }))
    )
  }
  function reserve(file: NoteFile) {
    return engine.transaction((db) => {
      if (!activeIn(db, file)) return
      const key = sql(db, 'SELECT * FROM folder_keys WHERE id=? AND current=1').get(file.id)
      const branch =
        key && covers(file.counts, JSON.parse(String(key.counts)))
          ? String(key.branch)
          : randomUUID()
      rememberBranch(prepare(db), file.id, branch, file.counts)
      return branch
    })
  }
  function retire(id: string, branch: string) {
    engine.transaction((db) =>
      run(db, 'UPDATE folder_keys SET current=0 WHERE id=? AND branch=? AND current=1', id, branch)
    )
  }
  type Branch = ReturnType<typeof keys>[number]
  function removed({ id, branch, counts }: Branch) {
    engine.transaction((db) =>
      run(
        db,
        'DELETE FROM folder_keys WHERE id=? AND branch=? AND current=0 AND counts=?',
        id,
        branch,
        JSON.stringify(counts)
      )
    )
  }
  function canRemove({ id, branch, counts }: Branch, lines: Line[]) {
    return engine.transaction(
      (db) =>
        !!sql(
          db,
          'SELECT 1 FROM folder_keys WHERE id=? AND branch=? AND current=0 AND counts=?'
        ).get(id, branch, JSON.stringify(counts)) &&
        !familyHeld(db, id) &&
        !sql(db, 'SELECT 1 FROM folder_rows WHERE parent=? AND waiting=1').get(id) &&
        !sql(db, "SELECT 1 FROM folder_newer WHERE kind='note' AND (id=? OR parent=?)").get(
          id,
          id
        ) &&
        !sql(db, "SELECT 1 FROM folder_inputs WHERE kind='note' AND (id=? OR parent=?)").get(
          id,
          id
        ) &&
        lines.every(
          (line) =>
            line.id === id &&
            !!sql(
              db,
              "SELECT 1 FROM folder_rows WHERE kind='note-deletion' AND id=? AND part=? AND waiting=0 AND item=?"
            ).get(line.id, line.change, JSON.stringify(line))
        )
    )
  }
  function upperBound() {
    return engine.transaction((db) =>
      Number(sql(db, 'SELECT max(rowid) AS high FROM folder_rows').get()!.high ?? 0)
    )
  }
  function page(waiting: boolean, after: number, until: number) {
    return engine.transaction((db) => {
      const rows = sql(
        db,
        `SELECT f.rowid AS cursor,f.item,f.waiting,n.hidden FROM folder_rows f LEFT JOIN notes n ON f.kind='note-file' AND n.id=f.id WHERE f.rowid>? AND f.rowid<=? ${waiting ? 'AND f.waiting=1' : ''} ORDER BY f.rowid LIMIT 128`
      ).all(after, until)
      return { rows: rows.map(unpack), cursor: Number(rows.at(-1)?.cursor ?? 0) }
    })
  }

  function imageRecords(files: Set<string>) {
    const waiting = new Map<string, { revision: string; mime: string; held: boolean }>()
    if (!files.size) return waiting
    engine.transaction((db) => {
      for (const row of db
        .prepare(`SELECT id, revision, mime FROM managed_assets WHERE deleted=0`)
        .iterate()) {
        const revision = String(row.revision)
        const id = String(row.id)
        for (const file of [revision, revision + '.' + id]) {
          if (!files.has(file)) continue
          const shared = waiting.get(file)
          const mime = shared && shared.mime !== row.mime ? '' : String(row.mime)
          waiting.set(file, {
            revision,
            mime,
            held: shared?.held || blockedIn(db, 'managed-asset', id)
          })
        }
      }
    })
    return waiting
  }

  // The last finding stays on its row when the image returns. This keeps
  // the high water mark even when all the notices have been acknowledged.
  function seenImages(names: ReadonlySet<string>, complete: boolean, former?: ReadonlySet<string>) {
    engine.transaction((db) => {
      if (complete) {
        const rows = db
          .prepare("SELECT name FROM folder_images WHERE state='there' AND name NOT LIKE 'kept/%'")
          .all()
        let last = Number(db.prepare('SELECT max(finding) AS n FROM folder_images').get()!.n)
        const lost = db.prepare("UPDATE folder_images SET state='gone',finding=? WHERE name=?")
        for (const row of rows)
          if (!names.has(String(row.name)) && !former?.has(String(row.name)))
            lost.run(++last, row.name)
      }
      const seen = db.prepare(
        "INSERT INTO folder_images(name,state) VALUES (?,'there') ON CONFLICT(name) DO UPDATE SET state='there' WHERE state!='there'"
      )
      for (const name of names) seen.run(name)
    })
  }
  return {
    disputed(id: string) {
      return engine.transaction(
        (db) =>
          !!sql(db, "SELECT 1 FROM folder_rows WHERE kind='note-file' AND id=? AND disputed=1").get(
            id
          )
      )
    },
    settled(kind: string, id: string) {
      return engine.transaction(
        (db) =>
          !(kind === 'note' ? familyHeld(db, id) : blockedIn(db, kind, id)) &&
          !sql(db, 'SELECT 1 FROM folder_inputs WHERE kind=? AND (id=? OR parent=?)').get(
            kind,
            id,
            id
          )
      )
    },
    current(item: Item) {
      return engine.transaction(
        (db) =>
          !!sql(db, 'SELECT 1 FROM folder_rows WHERE kind=? AND id=? AND item=? AND waiting=0').get(
            'counts' in item ? TEXT : item.kind,
            item.id,
            JSON.stringify(item)
          )
      )
    },
    recordings: recordingStore(engine),
    imageRecords,
    seenImages,
    library: engine.status.libraryId,
    computer: () => computerId(engine),
    root: () => engine.transaction((db) => db.prepare('SELECT root FROM folder_state').get()!.root),
    bind: (root: string) =>
      engine.transaction((db) =>
        db.prepare('UPDATE folder_state SET root=? WHERE root IS NOT ?').run(root, root)
      ),
    waiting: () =>
      engine.transaction((db) =>
        Number(db.prepare('SELECT count(*) AS n FROM folder_rows WHERE waiting=1').get()!.n)
      ),
    upperBound,
    page,
    validate(item: Item, text: boolean) {
      const problem = validate(item, text)
      if (problem || 'counts' in item || (item.kind !== 'asset' && item.kind !== 'resource'))
        return problem
      return engine.transaction((db) => (conflictingKind(db, item) ? ('damaged' as const) : null))
    },
    resetRemovals: (folder: string) =>
      engine.transaction((db) =>
        db.prepare('DELETE FROM former_removed WHERE folder=?').run(folder)
      ),
    wasRemoved: (folder: string, file: string) =>
      engine.transaction(
        (db) =>
          !!db.prepare('SELECT 1 FROM former_removed WHERE folder=? AND path=?').get(folder, file)
      ),
    noteRemoval: (folder: string, file: string) => {
      engine.transaction((db) =>
        db.prepare('INSERT OR IGNORE INTO former_removed VALUES(?,?)').run(folder, file)
      )
      return true
    },
    completedImports: () =>
      engine.transaction(
        (db) =>
          db
            .prepare('SELECT * FROM file_imports WHERE done IS NOT NULL')
            .all() as unknown as import('./material').PendingFile[]
      ),
    forgetImport: (copy: string) =>
      engine.transaction((db) =>
        db.prepare('DELETE FROM file_imports WHERE copy=? AND done IS NOT NULL').run(copy)
      ),
    material: () =>
      engine.transaction((db) => ({
        assets: sql(
          db,
          'SELECT id,relative_path,size FROM assets WHERE format_version=2 AND deleted=0'
        ).all(),
        staged: sql(db, 'SELECT staged FROM file_imports')
          .all()
          .map((r) => String(r.staged))
      })),
    intake,
    resume,
    settle,
    blocked,
    active,
    reserve,
    retire,
    keys,
    canRemove,
    removed,
    mark,
    written(items: Item[]) {
      engine.transaction((db) => {
        for (const item of items)
          if (activeIn(db, item))
            run(
              db,
              'UPDATE folder_rows SET waiting=0 WHERE kind=? AND id=? AND item=? AND waiting=1',
              'counts' in item ? TEXT : item.kind,
              item.id,
              JSON.stringify(item)
            )
      })
    }
  }
}
