import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openEngine } from '../src/main/database/connection'
import type { DatabaseEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { createNoteStore } from '../src/main/database/notes'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { connectDatabase, DatabaseError } from '../src/main/database'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import type { NoteCaller, NoteStore } from '../src/main/use-cases/note-operations'
import type { NoteSaveResult } from '../src/shared/contracts/notes'
import { noteParagraph, fullNoteBody } from './note-fixtures'

// M2 (0075): one transaction per save, on a real SQLite file, in plain Node (0076).
const DEVICE = '00000000-0000-4000-8000-0000000000aa'

interface Context {
  engine: DatabaseEngine
  ops: ReturnType<typeof createNoteOperations>
  caller: NoteCaller
  libraryId: string
  directory: string
  sql<T = Record<string, unknown>>(query: string, ...params: (string | number)[]): T[]
}

function operations(store: NoteStore) {
  let next = 0
  return createNoteOperations({
    store,
    newId: () => `id-${++next}-${Math.random().toString(16).slice(2, 8)}`,
    now: () => new Date('2026-11-13T00:00:00Z'),
    requestBudget: defaultNoteBudgets.request,
    bodyBudget: defaultNoteBudgets.body
  })
}

async function withNotes(
  run: (context: Context) => Promise<void> | void,
  setup?: (file: string, backupDirectory: string) => Promise<void>
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-notes-'))
  const file = path.join(directory, 'library.sqlite')
  const backupDirectory = path.join(directory, 'backups')
  let engine: DatabaseEngine | undefined
  try {
    await setup?.(file, backupDirectory)
    engine = await openEngine({ file, deviceId: DEVICE, backupDirectory })
    const opened = engine
    const libraryId = opened.status.libraryId
    await run({
      engine: opened,
      ops: operations(createNoteStore(opened)),
      caller: { source: 'ui', libraryId, deviceId: DEVICE },
      libraryId,
      directory,
      sql: (query, ...params) =>
        opened.transaction((db) => db.prepare(query).all(...params)) as never
    })
  } finally {
    engine?.close()
    await rm(directory, { recursive: true, force: true })
  }
}

const doc = (...blocks: unknown[]) =>
  JSON.stringify({ schemaVersion: 1, document: { type: 'doc', content: blocks } })
const text = (...paragraphs: string[]) =>
  doc(...paragraphs.map((value, i) => noteParagraph(`b${i}`, value)))
const noteLink = (libraryId: string, objectId: string, refId = 'link-1', extra = {}) =>
  doc({
    type: 'paragraph',
    attrs: { blockId: 'p-link' },
    content: [
      { type: 'text', text: '参见 ' },
      {
        type: 'objectLink',
        attrs: {
          refId,
          label: '另一篇',
          target: { libraryId, objectType: 'note', objectId, mode: 'current', ...extra }
        }
      }
    ]
  })

function create(
  libraryId: string,
  requestId: string,
  title = '第一课',
  bodyJson = text('こんにちは')
) {
  return {
    contractVersion: 1,
    libraryId,
    requestId,
    useCase: 'notes.create',
    useCaseVersion: 1,
    input: { contractVersion: 1, libraryId, title, bodyJson }
  }
}

function update(libraryId: string, requestId: string, noteId: string, changes: object) {
  return {
    contractVersion: 1,
    libraryId,
    requestId,
    useCase: 'notes.update',
    useCaseVersion: 1,
    input: { contractVersion: 1, libraryId, noteId, changes }
  }
}

function committed(result: unknown): Extract<NoteSaveResult, { kind: 'committed' }> {
  assert.equal((result as NoteSaveResult).kind, 'committed', JSON.stringify(result))
  return result as Extract<NoteSaveResult, { kind: 'committed' }>
}

test('creating a note commits the note, history, receipt, sync marker and change cursor together', () =>
  withNotes(({ ops, caller, libraryId, sql }) => {
    const result = committed(ops.submit(caller, create(libraryId, 'r1')))
    assert.equal(result.requestId, 'r1')
    assert.equal(result.titleRevision, result.revision)
    assert.equal(result.bodyRevision, result.revision)
    assert.equal(result.changeCursor, 1)
    const read = ops.read(result.noteId)
    assert.equal(read.kind, 'found')
    if (read.kind === 'found') {
      assert.equal(read.note.title, '第一课')
      assert.equal(read.note.libraryId, libraryId)
      assert.equal(read.changeCursor, 1)
    }
    const [row] = sql('SELECT * FROM notes')
    assert.equal(row.dirty, 1)
    assert.equal(row.server_seq, null)
    assert.equal(row.deleted, 0)
    assert.equal(row.device_id, DEVICE)
    assert.equal(row.format_version, 1)
    assert.ok(typeof row.change_id === 'string' && row.change_id)
    assert.equal(sql('SELECT count(*) AS n FROM note_revisions')[0].n, 1)
    const [receipt] = sql('SELECT outcome, source FROM operation_receipts')
    assert.deepEqual({ ...receipt }, { outcome: 'committed', source: 'ui' })
  }))

test('a resent request returns the original result; a changed payload is refused', () =>
  withNotes(({ ops, caller, libraryId, sql }) => {
    const first = committed(ops.submit(caller, create(libraryId, 'r1')))
    assert.deepEqual(ops.submit(caller, create(libraryId, 'r1')), first)
    assert.deepEqual(ops.submit(caller, create(libraryId, 'r1', '改了标题')), {
      kind: 'rejected',
      reason: 'request_conflict'
    })
    assert.equal(sql('SELECT count(*) AS n FROM notes')[0].n, 1)
    assert.equal(sql('SELECT count(*) AS n FROM local_changes')[0].n, 1)
    // Another entry (MCP) using the same request number is a different request.
    const fromMcp = committed(ops.submit({ ...caller, source: 'mcp' }, create(libraryId, 'r1')))
    assert.notEqual(fromMcp.noteId, first.noteId)
    // Requests for another library are refused before touching the database.
    assert.equal(ops.submit(caller, create('other-library', 'r2')).kind, 'rejected')
  }))

test('title and body have separate revisions; stale edits conflict without overwriting', () =>
  withNotes(({ ops, caller, libraryId, sql }) => {
    const note = committed(ops.submit(caller, create(libraryId, 'c')))
    const retitled = committed(
      ops.submit(
        caller,
        update(libraryId, 'u1', note.noteId, {
          title: { expectedRevision: note.titleRevision, value: '第一课（复习）' }
        })
      )
    )
    assert.equal(retitled.bodyRevision, note.bodyRevision)
    assert.notEqual(retitled.titleRevision, note.titleRevision)
    // A body edit based on the unchanged body revision still succeeds and keeps the new title.
    const rebodied = committed(
      ops.submit(
        caller,
        update(libraryId, 'u2', note.noteId, {
          body: { expectedRevision: note.bodyRevision, json: text('こんにちは', '新しい段落') }
        })
      )
    )
    const current = ops.read(note.noteId)
    assert.ok(current.kind === 'found')
    assert.equal(current.note.title, '第一课（复习）')
    assert.equal(current.note.bodyRevision, rebodied.revision)
    // A second title edit based on the original title revision conflicts.
    const stale = ops.submit(
      caller,
      update(libraryId, 'u3', note.noteId, {
        title: { expectedRevision: note.titleRevision, value: '旧的修改' }
      })
    )
    assert.equal(stale.kind, 'not_committed')
    if (stale.kind === 'not_committed') {
      assert.equal(stale.reason, 'revision_conflict')
      assert.deepEqual(stale.conflicts, [
        { part: 'title', expected: note.titleRevision, current: retitled.titleRevision }
      ])
    }
    assert.deepEqual(ops.read(note.noteId), current, 'the conflict changed nothing')
    // Every committed version stays readable.
    const old = ops.read(note.noteId, note.revision)
    assert.ok(old.kind === 'found')
    assert.equal(old.note.title, '第一课')
    assert.equal(sql('SELECT count(*) AS n FROM note_revisions')[0].n, 3)
    assert.equal(
      sql("SELECT outcome FROM operation_receipts WHERE intent LIKE '%u3%'")[0].outcome,
      'not_committed'
    )
  }))

test('a rejected change stores only a not-committed receipt and returns it again', () =>
  withNotes(({ ops, caller, libraryId, sql }) => {
    const bad = ops.submit(caller, create(libraryId, 'bad', '标题', '{not json'))
    assert.equal(bad.kind, 'not_committed')
    assert.deepEqual(ops.submit(caller, create(libraryId, 'bad', '标题', '{not json')), bad)
    assert.equal(sql('SELECT count(*) AS n FROM notes')[0].n, 0)
    assert.equal(sql('SELECT count(*) AS n FROM local_changes')[0].n, 0)
    const missing = ops.submit(
      caller,
      update(libraryId, 'gone', 'no-such-note', {
        title: { expectedRevision: 'x', value: 'y' }
      })
    )
    assert.equal(missing.kind, 'not_committed')
  }))

test('content from a newer app is preserved by title edits and protected from body edits', () =>
  withNotes(({ ops, caller, libraryId, sql, engine }) => {
    const future = fullNoteBody()
    future.schemaVersion = 100
    const futureJson = JSON.stringify(future, null, 2)
    // Simulates a note that arrived from a newer version of the app.
    engine.transaction((db) =>
      db
        .prepare(
          `INSERT INTO notes (id, revision, title_revision, body_revision, title, body_json, created_at,
             server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
           VALUES ('future', 'r0', 'r0', 'r0', '新版笔记', ?, 'then', 7, 'c0', 0, 0, 'other', 'then', 1)`
        )
        .run(futureJson)
    )
    committed(
      ops.submit(
        caller,
        update(libraryId, 't', 'future', { title: { expectedRevision: 'r0', value: '改了标题' } })
      )
    )
    assert.equal(sql("SELECT body_json FROM notes WHERE id = 'future'")[0].body_json, futureJson)
    assert.equal(sql("SELECT dirty FROM notes WHERE id = 'future'")[0].dirty, 1)
    const body = ops.submit(
      caller,
      update(libraryId, 'b', 'future', { body: { expectedRevision: 'r0', json: text('覆盖') } })
    )
    assert.equal(body.kind === 'not_committed' && body.reason, 'unsupported_schema')
    assert.equal(sql("SELECT body_json FROM notes WHERE id = 'future'")[0].body_json, futureJson)
  }))

test('a storage failure rolls everything back; the request can be reconciled and resent', () =>
  withNotes(({ engine, caller, libraryId, ops, sql }) => {
    const real = createNoteStore(engine)
    const failing = operations({
      transaction: (work) =>
        real.transaction((tx) =>
          work({
            ...tx,
            recordChange() {
              throw new Error('disk failure after the note was written')
            }
          })
        )
    })
    assert.deepEqual(failing.submit(caller, create(libraryId, 'r1')), {
      kind: 'unresolved',
      reason: 'storage_error'
    })
    for (const table of ['notes', 'note_revisions', 'operation_receipts', 'local_changes'])
      assert.equal(sql(`SELECT count(*) AS n FROM ${table}`)[0].n, 0, table)
    assert.deepEqual(ops.reconcile(caller, create(libraryId, 'r1')), {
      kind: 'not_found',
      requestId: 'r1'
    })
    const saved = committed(ops.submit(caller, create(libraryId, 'r1')))
    assert.deepEqual(ops.reconcile(caller, create(libraryId, 'r1')), saved)
    assert.deepEqual(ops.reconcile(caller, create(libraryId, 'r1', '别的')), {
      kind: 'rejected',
      reason: 'request_conflict'
    })
  }))

test('new links must point at existing notes; unsupported targets are refused honestly', () =>
  withNotes(({ ops, caller, libraryId, sql }) => {
    const a = committed(ops.submit(caller, create(libraryId, 'a', 'A')))
    const b = committed(
      ops.submit(caller, create(libraryId, 'b', 'B', noteLink(libraryId, a.noteId)))
    )
    assert.deepEqual(
      sql('SELECT usage, use_id FROM note_references WHERE note_id = ?', b.noteId).map((r) => ({
        ...r
      })),
      [{ usage: 'object', use_id: 'link-1' }]
    )
    const missing = ops.submit(caller, create(libraryId, 'c', 'C', noteLink(libraryId, 'nobody')))
    assert.equal(missing.kind === 'not_committed' && missing.reason, 'reference_target_missing')
    const fixed = ops.submit(
      caller,
      create(
        libraryId,
        'd',
        'D',
        noteLink(libraryId, a.noteId, 'link-1', { mode: 'fixed', revision: a.revision })
      )
    )
    assert.equal(fixed.kind, 'committed')
    const badRevision = ops.submit(
      caller,
      create(
        libraryId,
        'e',
        'E',
        noteLink(libraryId, a.noteId, 'link-1', { mode: 'fixed', revision: 'nope' })
      )
    )
    assert.equal(
      badRevision.kind === 'not_committed' && badRevision.reason,
      'reference_target_missing'
    )
    const resource = ops.submit(
      caller,
      create(
        libraryId,
        'f',
        'F',
        doc({
          type: 'paragraph',
          attrs: { blockId: 'p' },
          content: [
            {
              type: 'objectLink',
              attrs: {
                refId: 'r',
                label: '教材',
                target: { libraryId, objectType: 'resource', objectId: 'book', mode: 'current' }
              }
            }
          ]
        })
      )
    )
    assert.equal(
      resource.kind === 'not_committed' && resource.reason,
      'reference_target_unsupported'
    )
    // Removing the link clears current references but keeps what the old revision used.
    committed(
      ops.submit(
        caller,
        update(libraryId, 'b2', b.noteId, {
          body: { expectedRevision: b.bodyRevision, json: text('没有链接') }
        })
      )
    )
    assert.equal(
      sql('SELECT count(*) AS n FROM note_references WHERE note_id = ?', b.noteId)[0].n,
      0
    )
    assert.equal(
      sql(
        'SELECT count(*) AS n FROM note_revision_references WHERE note_id = ? AND body_revision = ?',
        b.noteId,
        b.bodyRevision
      )[0].n,
      1
    )
  }))

test('a format 1 library is upgraded to the notes format and keeps its identity', () =>
  withNotes(
    async ({ engine, ops, caller, libraryId, directory }) => {
      assert.equal(engine.status.formatVersion, migrations.length)
      committed(ops.submit(caller, create(libraryId, 'after-upgrade')))
      const backups = await readdir(path.join(directory, 'backups'))
      assert.equal(backups.length, 1)
      assert.ok(backups[0].startsWith('before-format-2-'), backups[0])
    },
    async (file, backupDirectory) => {
      const v1 = await openEngine({
        file,
        deviceId: DEVICE,
        backupDirectory,
        migrations: migrations.slice(0, 1)
      })
      v1.close()
    }
  ))

test('reads validate input and report the change cursor', () =>
  withNotes(({ ops }) => {
    assert.deepEqual(ops.read(''), { kind: 'rejected', reason: 'invalid_request' })
    assert.deepEqual(ops.read('missing'), { kind: 'missing', changeCursor: 0 })
    assert.equal(ops.read('missing', '').kind, 'rejected')
  }))

test('note commands run through the database thread protocol', () =>
  withNotes(async ({ engine, libraryId }) => {
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const saved = committed(
      await client.call('notes.submit', { source: 'ui', request: create(libraryId, 'p') })
    )
    const read = await client.call('notes.read', { noteId: saved.noteId })
    assert.equal(read.kind === 'found' && read.note.title, '第一课')
    assert.deepEqual(
      await client.call('notes.reconcile', { source: 'ui', request: create(libraryId, 'p') }),
      saved
    )
    await assert.rejects(
      client.call('notes.submit', { source: 'renderer' as 'ui', request: create(libraryId, 'q') }),
      (error: unknown) => error instanceof DatabaseError && error.code === 'invalid_request'
    )
    await client.call('status', null)
    port1.close()
  }))
