import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder, testClock } from './shared-folder'
import { openEngine } from '../src/main/database/connection'
import { createNoteStore } from '../src/main/database/notes'
import { createCatalogStore } from '../src/main/database/note-catalog'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import { createNoteCatalog } from '../src/main/use-cases/note-catalog'
import type { OperationRequest } from '../src/shared/contracts/operations'
async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-n2-notes-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
async function computer(root: string, name: string, libraryId?: string, now = testClock()) {
  const engine = await openEngine({
    now,
    file: path.join(root, name, 'library.sqlite'),
    backupDirectory: path.join(root, name, 'backups'),
    deviceId: randomUUID(),
    newLibraryId: libraryId
  })
  const notes = createNoteOperations({
    store: createNoteStore(engine),
    newId: randomUUID,
    now,
    requestBudget: defaultNoteBudgets.request,
    bodyBudget: defaultNoteBudgets.body
  })
  const catalog = createNoteCatalog({
    store: createCatalogStore(engine),
    newId: randomUUID,
    now,
    isEditing: notes.isEditing
  })
  const caller = {
    source: 'ui' as const,
    libraryId: engine.status.libraryId,
    deviceId: engine.status.deviceId
  }
  const request = (useCase: string, input: OperationRequest['input']): OperationRequest => ({
    contractVersion: 1,
    libraryId: caller.libraryId,
    requestId: randomUUID(),
    useCase,
    useCaseVersion: 1,
    input
  })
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
  const create = (title: string, text: string) => {
    const r = notes.submit(
      caller,
      request('notes.create', {
        contractVersion: 1,
        libraryId: caller.libraryId,
        title,
        bodyJson: body(text)
      })
    )
    assert.equal(r.kind, 'committed')
    if (r.kind !== 'committed') throw new Error('Create failed')
    return r
  }
  return { engine, notes, catalog, caller, request, body, create, now }
}
test('N2 catalog: literal body search covers older notes and paginates after filtering', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a')
    try {
      const old = a.create('old', '日本語 食べる')
      for (let i = 0; i < 505; i++) a.create('new ' + i, 'nothing')
      const found = a.catalog.browse({ query: '日本語' })
      assert.equal(found.kind, 'found')
      if (found.kind === 'found')
        assert.deepEqual(
          found.notes.map((n) => n.noteId),
          [old.noteId]
        )
      let cursor: undefined | { updatedAt: string; noteId: string }
      const ids: string[] = []
      do {
        const page = a.catalog.browse({ cursor })
        assert.equal(page.kind, 'found')
        if (page.kind !== 'found') return
        ids.push(...page.notes.map((n) => n.noteId))
        cursor = page.next ?? undefined
      } while (cursor)
      assert.equal(ids.length, 506)
      assert.equal(new Set(ids).size, 506)
      const operators = a.catalog.browse({ query: 'OR *' })
      assert.ok(operators.kind === 'found' && !operators.notes.length)
    } finally {
      a.engine.close()
    }
  }))
test('N2 catalog: deletion and restore use version guards, editing leases, receipts and preserve links/history', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a')
    try {
      const n = a.create('target', 'keep body'),
        lease = randomUUID()
      a.notes.editing(lease, n.noteId)
      const op = { requestId: randomUUID(), noteId: n.noteId, revision: n.revision, deleted: true }
      assert.deepEqual(a.catalog.life(a.caller.deviceId, op), { ok: false, code: 'editing' })
      const success = a.catalog.life(a.caller.deviceId, { ...op, sessionId: lease })
      assert.ok(success.ok)
      assert.deepEqual(a.catalog.life(a.caller.deviceId, { ...op, sessionId: lease }), success)
      assert.equal(
        a.catalog.life(a.caller.deviceId, { ...op, sessionId: lease, deleted: false }).ok,
        false
      )
      assert.equal(a.notes.read(n.noteId).kind, 'missing')
      const trash = a.catalog.browse({ trash: true })
      assert.ok(trash.kind === 'found' && trash.notes[0].noteId === n.noteId)
      assert.equal(
        a.catalog.life(a.caller.deviceId, {
          requestId: randomUUID(),
          noteId: n.noteId,
          revision: n.revision,
          deleted: false,
          sessionId: lease
        }).ok,
        false
      )
      if (!success.ok) return
      const restored = a.catalog.life(a.caller.deviceId, {
        requestId: randomUUID(),
        noteId: n.noteId,
        revision: success.revision,
        deleted: false,
        sessionId: lease
      })
      assert.ok(restored.ok)
      const read = a.notes.read(n.noteId)
      assert.ok(read.kind === 'found' && read.note.bodyRevision === n.bodyRevision)
      assert.equal(
        a.engine.transaction(
          (db) => db.prepare('SELECT count(*) AS n FROM note_revisions').get()?.n
        ),
        3
      )
      a.engine.transaction((db) =>
        db.exec(
          "CREATE TRIGGER fail_life BEFORE UPDATE OF deleted ON notes BEGIN SELECT RAISE(ABORT,'fixture'); END;"
        )
      )
      if (restored.ok)
        assert.equal(
          a.catalog.life(a.caller.deviceId, {
            requestId: randomUUID(),
            noteId: n.noteId,
            revision: restored.revision,
            deleted: true,
            sessionId: lease
          }).ok,
          false
        )
      assert.equal(a.notes.read(n.noteId).kind, 'found')
    } finally {
      a.engine.close()
    }
  }))
test('N2 catalog: sync updates search, trash and conflict-copy notifications without losing either body', () =>
  fixture(async (root) => {
    const now = testClock()
    const a = await computer(root, 'a', undefined, now)
    const b = await computer(root, 'b', a.caller.libraryId, now)
    const { pass } = sharedFolder(root)
    try {
      const n = a.create('shared', 'initial')
      await pass(a.engine)
      await pass(b.engine)
      const edit = (c: typeof a, text: string) => {
        const read = c.notes.read(n.noteId)
        assert.ok(read.kind === 'found')
        assert.equal(
          c.notes.submit(
            c.caller,
            c.request('notes.update', {
              contractVersion: 1,
              libraryId: c.caller.libraryId,
              noteId: n.noteId,
              changes: { body: { expectedRevision: read.note.bodyRevision, json: c.body(text) } }
            })
          ).kind,
          'committed'
        )
      }
      edit(b, '中文 local')
      edit(a, '日本語 winner')
      await pass(a.engine)
      const report = await pass(b.engine)
      await pass(a.engine)
      const details = b.catalog.details(n.noteId)
      assert.ok(details.kind === 'found')
      assert.equal(details.conflicts.length, 1)
      const copyId = details.conflicts[0].copyId
      assert.ok(copyId)
      const conflict = b.engine.transaction((db) =>
        db.prepare('SELECT kind,copy_id FROM sync_conflicts WHERE entity_id=?').all(n.noteId)
      )
      assert.deepEqual(
        conflict.map((row) => [row.kind, row.copy_id]),
        [['body_conflict_copied', copyId]]
      )
      assert.deepEqual(report.copies, [{ noteId: n.noteId, copyId }])
      assert.deepEqual([...report.notes].sort(), [n.noteId, copyId].sort())
      for (const c of [a, b]) {
        const active = c.catalog.browse({ trash: false })
        assert.ok(active.kind === 'found')
        assert.deepEqual(active.notes.map((note) => note.noteId).sort(), [n.noteId, copyId].sort())
        const bodies = [n.noteId, copyId].map((id) => {
          const read = c.notes.read(id)
          assert.ok(read.kind === 'found')
          return read.note.bodyJson
        })
        assert.ok(bodies[0].includes('日本語 winner'))
        assert.ok(bodies[1].includes('中文 local'))
      }
      const repeat = await pass(b.engine)
      assert.deepEqual([repeat.notes, repeat.copies, repeat.other], [[], [], false])
      const again = b.catalog.details(n.noteId)
      assert.ok(again.kind === 'found')
      assert.deepEqual(again.conflicts, details.conflicts)
      assert.ok(details.conflicts[0].unread)
      assert.equal(b.catalog.details(details.conflicts[0].copyId).kind, 'found')
      const search = b.catalog.browse({ query: '中文' })
      assert.ok(search.kind === 'found' && search.notes.length === 1)
      b.catalog.seen(details.conflicts[0].id)
      const read = b.catalog.details(n.noteId)
      assert.ok(read.kind === 'found' && !read.conflicts[0].unread)
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))
