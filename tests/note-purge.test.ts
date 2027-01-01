import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { lineText, placeOf, put } from './folder-support'
import { sharedFolder } from './shared-folder'
import { openEngine, type DatabaseEngine } from '../src/main/database/connection'
import { connectDatabase, DatabaseError, type DatabaseClient } from '../src/main/database'
import { serveDatabase, type ServerPort } from '../src/main/database/worker'
import type { PassReport } from '../src/shared/contracts/folder'

interface Computer {
  engine: DatabaseEngine
  client: DatabaseClient
  pass(): Promise<PassReport>
}

async function computer(
  root: string,
  name: string,
  drive: ReturnType<typeof sharedFolder>,
  library?: string
): Promise<Computer> {
  const engine = await openEngine({
    file: path.join(root, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(root, name, 'backups'),
    ...(library ? { newLibraryId: library } : {})
  })
  const { port1, port2 } = new MessageChannel()
  serveDatabase(port2 as unknown as ServerPort, engine, await drive.folder(engine))
  const client = connectDatabase(port1, engine.status, once(port1, 'close'))
  return {
    engine,
    client,
    pass: () => client.call('folder.pass', { full: true })
  }
}

const body = (text: string) =>
  JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text }] }
      ]
    }
  })

async function create(c: Computer, title: string, text = '正文') {
  const libraryId = c.client.status.libraryId
  const saved = await c.client.call('notes.submit', {
    source: 'ui',
    request: {
      contractVersion: 1,
      libraryId,
      requestId: randomUUID(),
      useCase: 'notes.create',
      useCaseVersion: 1,
      input: { contractVersion: 1, libraryId, title, bodyJson: body(text) }
    }
  })
  assert.equal(saved.kind, 'committed')
  return (saved as { noteId: string }).noteId
}

async function edit(c: Computer, noteId: string, text: string) {
  const libraryId = c.client.status.libraryId
  const current = await c.client.call('notes.read', { noteId })
  assert.equal(current.kind, 'found')
  const note = (current as { note: { bodyRevision: string } }).note
  const saved = await c.client.call('notes.submit', {
    source: 'ui',
    request: {
      contractVersion: 1,
      libraryId,
      requestId: randomUUID(),
      useCase: 'notes.update',
      useCaseVersion: 1,
      input: {
        contractVersion: 1,
        libraryId,
        noteId,
        changes: { body: { expectedRevision: note.bodyRevision, json: body(text) } }
      }
    }
  })
  assert.equal(saved.kind, 'committed')
}

async function revisionOf(c: Computer, noteId: string) {
  const found = await c.client.call('notes.details', { noteId })
  assert.equal(found.kind, 'found')
  return (found as { note: { revision: string } }).note.revision
}

async function life(c: Computer, noteId: string, deleted: boolean) {
  const result = await c.client.call('notes.life', {
    requestId: randomUUID(),
    noteId,
    revision: await revisionOf(c, noteId),
    deleted
  })
  assert.ok(result.ok, JSON.stringify(result))
}

const purge = async (c: Computer, noteId: string, requestId = randomUUID()) =>
  c.client.call('notes.purge', { requestId, noteId, revision: await revisionOf(c, noteId) })

const count = (c: Computer, sql: string, ...params: string[]) =>
  c.engine.transaction((db) => (db.prepare(sql).get(...params) as { n: number }).n)

const titles = async (c: Computer, trash = false) => {
  const found = await c.client.call('notes.browse', { trash })
  return found.kind === 'found' ? found.notes.map((n) => n.title).sort() : []
}

async function world(run: (root: string, drive: ReturnType<typeof sharedFolder>) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-purge-'))
  try {
    await run(root, sharedFolder(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('only a note in the trash is deleted forever; its history and records go, a marker stays', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    try {
      const id = await create(a, '要删的笔记')
      await edit(a, id, '改过一次')
      // Records that name it: a conflict (read once) and the receipts of its saves.
      a.engine.transaction((db) => {
        db.prepare(
          "INSERT INTO sync_conflicts (id, entity, entity_id, kind, copy_id, created_at) VALUES ('c1', 'note', ?, 'body', 'other-copy', 'now')"
        ).run(id)
        db.prepare("INSERT INTO note_conflict_seen (conflict_id) VALUES ('c1')").run()
      })
      const receipts = () =>
        count(
          a,
          "SELECT count(*) AS n FROM operation_receipts WHERE (instr(intent, ?) > 0 OR instr(result_json, ?) > 0) AND request_key NOT LIKE 'note-purge:%'",
          id,
          id
        )
      assert.ok(receipts() > 0, 'saves left receipts holding the text')
      const notInTrash = await purge(a, id)
      assert.deepEqual(notInTrash, { ok: false, code: 'not_in_trash' })
      await life(a, id, true)
      const stale = await a.client.call('notes.purge', {
        requestId: randomUUID(),
        noteId: id,
        revision: 'not-the-current-one'
      })
      assert.deepEqual(stale, { ok: false, code: 'conflict' })
      const requestId = randomUUID()
      const revision = await revisionOf(a, id)
      const done = await a.client.call('notes.purge', { requestId, noteId: id, revision })
      assert.deepEqual(done, { ok: true, noteId: id })
      // The same request again (an answer lost on the way): the same answer.
      assert.deepEqual(
        await a.client.call('notes.purge', { requestId, noteId: id, revision }),
        done
      )
      // The same id for another request is refused.
      assert.deepEqual(
        await a.client.call('notes.purge', { requestId, noteId: id, revision: 'other' }),
        { ok: false, code: 'invalid_request' }
      )
      assert.equal(count(a, 'SELECT count(*) AS n FROM note_revisions WHERE note_id = ?', id), 0)
      assert.equal(count(a, 'SELECT count(*) AS n FROM sync_conflicts WHERE entity_id = ?', id), 0)
      assert.equal(
        count(a, "SELECT count(*) AS n FROM note_conflict_seen WHERE conflict_id = 'c1'"),
        0
      )
      assert.equal(receipts(), 0, 'no receipt keeps its text')
      assert.equal(
        count(
          a,
          "SELECT count(*) AS n FROM operation_receipts WHERE instr(intent, '改过一次') > 0"
        ),
        0
      )
      assert.deepEqual(await titles(a, true), [], 'gone from the trash')
      assert.equal((await a.client.call('notes.details', { noteId: id })).kind, 'missing')
      const marker = a.engine.transaction(
        (db) =>
          db
            .prepare('SELECT title, deleted, purged, dirty, format_version FROM notes WHERE id = ?')
            .get(id) as Record<string, unknown>
      )
      assert.deepEqual(
        [marker.title, marker.deleted, marker.purged, marker.dirty, marker.format_version],
        ['', 1, 1, 1, 2]
      )
    } finally {
      await a.client.close()
    }
  }))

test('the database thread reports waiting and held changes without writing; an invalid pass sends nothing', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    try {
      await create(a, 'offline')
      const changes = () => count(a, 'SELECT total_changes() AS n')
      const before = changes()
      assert.deepEqual(await a.client.call('folder.counts', null), {
        waiting: 1,
        held: 0,
        gone: null
      })
      assert.equal(changes(), before, 'reading the counts writes nothing')
      await assert.rejects(
        a.client.call('folder.pass', { full: 0 } as never),
        (error: unknown) => error instanceof DatabaseError && error.code === 'invalid_request'
      )
      assert.deepEqual(await a.client.call('folder.counts', null), {
        waiting: 1,
        held: 0,
        gone: null
      })
      assert.equal(changes(), before, 'the rejected command left every change waiting')
      const sent = await a.pass()
      assert.deepEqual(
        [sent.state, sent.waiting, sent.notes, sent.copies, sent.other],
        ['ours', 0, [], [], false]
      )
      const future = lineText({
        library: a.client.status.libraryId,
        kind: 'dictionary',
        id: randomUUID(),
        change: randomUUID(),
        time: new Date().toISOString(),
        format: 99,
        data: { title: 'newer' }
      })
      await put(
        path.join(drive.root, placeOf(a.client.status.libraryId, 'notes/index/foreign-1.jsonl')),
        future + '\n'
      )
      const report = await a.pass()
      assert.deepEqual(
        report.skipped.map((item) => item.reason),
        ['newer']
      )
      const after = changes()
      assert.deepEqual(await a.client.call('folder.counts', null), {
        waiting: 0,
        held: 1,
        gone: null
      })
      assert.equal(changes(), after)
    } finally {
      await a.client.close()
    }
  }))

test('deleted forever on one computer: deleted on the other too, which is told which note', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    const b = await computer(root, 'B', drive, a.client.status.libraryId)
    try {
      const id = await create(a, '两边都有')
      await a.pass()
      const imported = await b.pass()
      assert.deepEqual(imported.notes, [id])
      assert.deepEqual(await titles(b), ['两边都有'])
      await life(a, id, true)
      await purge(a, id)
      await a.pass()
      const report = await b.pass()
      assert.deepEqual(report.notes, [id])
      assert.deepEqual(report.copies, [])
      assert.deepEqual([await titles(b), await titles(b, true)], [[], []])
      assert.equal(count(b, 'SELECT count(*) AS n FROM note_revisions WHERE note_id = ?', id), 0)
      assert.equal(count(b, 'SELECT purged AS n FROM notes WHERE id = ?', id), 1)
      assert.equal((await b.client.call('notes.read', { noteId: id })).kind, 'missing')
    } finally {
      await a.client.close()
      await b.client.close()
    }
  }))

test('restored and changed elsewhere meanwhile: those changes are kept as a new note', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    const b = await computer(root, 'B', drive, a.client.status.libraryId)
    try {
      const id = await create(a, '有争议的笔记')
      await life(a, id, true)
      await a.pass()
      await b.pass()
      // B restores and edits (still local); A deletes it forever and writes the change.
      await life(b, id, false)
      await edit(b, id, 'B 恢复后写的')
      await purge(a, id)
      await a.pass()
      await b.pass()
      assert.deepEqual(await titles(b), ['有争议的笔记'], 'B kept its edit as a new note')
      const copies = await b.client.call('notes.browse', { trash: false })
      assert.ok(copies.kind === 'found')
      const copy = copies.notes[0]
      assert.notEqual(copy.noteId, id)
      const read = await b.client.call('notes.read', { noteId: copy.noteId })
      assert.ok(read.kind === 'found' && read.note.bodyJson.includes('B 恢复后写的'))
      assert.equal(count(b, 'SELECT purged AS n FROM notes WHERE id = ?', id), 1)
      // The copy reaches A as an ordinary note.
      await b.pass()
      await a.pass()
      assert.deepEqual(await titles(a), ['有争议的笔记'])
    } finally {
      await a.client.close()
      await b.client.close()
    }
  }))

test('deleted forever here, changed elsewhere first: that version is kept, the deletion is sent again', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    const b = await computer(root, 'B', drive, a.client.status.libraryId)
    try {
      const id = await create(a, '先改后删')
      await life(a, id, true)
      await a.pass()
      await b.pass()
      // B restores and edits, and writes first; A deletes forever without having seen it.
      await life(b, id, false)
      await edit(b, id, 'B 抢先改的')
      await b.pass()
      await purge(a, id)
      const report = await a.pass()
      await a.pass()
      const kept = await a.client.call('notes.browse', { trash: false })
      assert.ok(kept.kind === 'found' && kept.notes.length === 1)
      assert.ok(report.notes.includes(kept.notes[0].noteId), 'the page is told about the copy')
      assert.deepEqual(report.copies, [])
      assert.deepEqual(await titles(a, true), [])
      const read = await a.client.call('notes.read', { noteId: kept.notes[0].noteId })
      assert.ok(read.kind === 'found' && read.note.bodyJson.includes('B 抢先改的'))
      assert.equal(
        count(
          a,
          "SELECT count(*) AS n FROM folder_rows WHERE kind='note-deletion' AND waiting=0 AND id = ?",
          id
        ),
        1,
        'the deletion is in the folder'
      )
      await b.pass()
      assert.equal(count(b, 'SELECT purged AS n FROM notes WHERE id = ?', id), 1)
      assert.deepEqual(await titles(b), ['先改后删'], 'and B has the kept version as a note')
    } finally {
      await a.client.close()
      await b.client.close()
    }
  }))

test('only moved to the trash elsewhere: what was deleted forever here does not come back', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    const b = await computer(root, 'B', drive, a.client.status.libraryId)
    try {
      const id = await create(a, '不该回来')
      await a.pass()
      await b.pass()
      // A deletes it forever (still local); B only moves it to the trash and writes the change.
      await life(a, id, true)
      await purge(a, id)
      await life(b, id, true)
      await b.pass()
      await a.pass()
      await a.pass()
      assert.deepEqual([await titles(a), await titles(a, true)], [[], []])
      await b.pass()
      assert.deepEqual([await titles(b), await titles(b, true)], [[], []], 'deleted on B too')
    } finally {
      await a.client.close()
      await b.client.close()
    }
  }))

test('restored, changed and put back in the trash elsewhere: the unseen edit becomes an active note (0136 rule 8)', () =>
  world(async (root, drive) => {
    const a = await computer(root, 'A', drive)
    const b = await computer(root, 'B', drive, a.client.status.libraryId)
    try {
      const id = await create(a, '改了又扔')
      await life(a, id, true)
      await a.pass()
      await b.pass()
      await life(b, id, false)
      await edit(b, id, 'B 改完又扔回去')
      await life(b, id, true)
      await purge(a, id)
      await a.pass()
      const report = await b.pass()
      assert.deepEqual(await titles(b, true), [])
      const active = await b.client.call('notes.browse', { trash: false })
      assert.ok(active.kind === 'found' && active.notes.length === 1, 'one active copy')
      const copyId = active.notes[0].noteId
      assert.notEqual(copyId, id)
      assert.deepEqual([...report.notes].sort(), [copyId, id].sort())
      assert.equal(count(b, 'SELECT purged AS n FROM notes WHERE id = ?', id), 1)
      assert.deepEqual(
        report.copies,
        [],
        'permanent deletion creates an active note without a conflict notice'
      )
      const details = await b.client.call('notes.details', { noteId: copyId })
      assert.ok(details.kind === 'found' && details.note.bodyJson.includes('B 改完又扔回去'))
      await a.pass()
      assert.deepEqual(await titles(a, true), [])
      assert.deepEqual(await titles(a), await titles(b))
      const back = await a.client.call('notes.details', { noteId: copyId })
      assert.ok(back.kind === 'found' && back.note.bodyJson === details.note.bodyJson)
    } finally {
      await a.client.close()
      await b.client.close()
    }
  }))
