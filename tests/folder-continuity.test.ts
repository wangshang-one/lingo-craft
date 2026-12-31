import assert from 'node:assert/strict'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { newComputer } from '../src/main/database/folder-store'
import { Drive, printOf, rest, withWorld } from './folder-support'

// 0136 rules 10 and 11. A title is part of the text; the other title is
// visible on a note of its own as well as in the local history.
test('two offline titles: both titles survive, with their body and local history', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    const id = a.createNote('Original', 'Body')
    await rest(drive, a, b)
    a.renameNote(id, 'Earlier')
    b.renameNote(id, 'Later')
    await rest(drive, a, b)
    for (const side of [a, b]) {
      const notes = side.notes()
      assert.equal(notes.length, 2)
      assert.deepEqual(
        notes.find((note) => note.id === id),
        { id, title: 'Later', text: 'Body', trashed: false }
      )
      assert.deepEqual(
        notes.filter((note) => note.id !== id).map((note) => [note.title, note.text, note.trashed]),
        [['Earlier', 'Body', false]]
      )
    }
    assert.equal(
      a.sql("SELECT 1 FROM note_revisions WHERE note_id=? AND title='Earlier'", id).length,
      1
    )
  }))

test('a lost acknowledgement after publishing a note: one file, one revision and no conflict on retry', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('Offline', 'saved')
    a.at = ({ when, what }) => {
      if (when === 'after' && what === 'replace') a.refuse = true
    }
    await a.folder.pass().catch(() => undefined)
    assert.ok(a.refused > 0, 'the database could not acknowledge the write')
    a.at = null
    a.refuse = false
    const published = await a.tree()
    assert.equal((await a.content()).notes.length, 1)
    await a.restart()
    assert.equal(a.sql('SELECT id FROM folder_rows WHERE waiting=1').length, 1)
    const report = await a.pass()
    assert.deepEqual([report.waiting, report.notes, report.copies], [0, [], []])
    assert.deepEqual(printOf(await a.tree(), true), printOf(published, true))
    assert.deepEqual(a.sql('SELECT * FROM sync_conflicts'), [])
    assert.equal(a.sql('SELECT 1 FROM note_revisions WHERE note_id=?', id).length, 1)
    const b = await world.join(a, 'B')
    await b.pass()
    assert.deepEqual(b.notes(), [{ id, title: 'Offline', text: 'saved', trashed: false }])
  }))

test('a restored backup takes the newer text and later note without writing the old one back', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('Before', 'v1')
    await a.pass()
    const backup = await a.engine.backup(path.join(a.directory, 'copies'), 3)
    a.editNote(id, 'v2')
    const later = a.createNote('After', 'new')
    await a.pass()
    const before = printOf(await a.tree(), true)
    const home = path.join(world.directory, 'Restored')
    await mkdir(home)
    await copyFile(backup, path.join(home, path.basename(a.databaseFile)))
    const restored = await world.computer('Restored', { root: a.root })
    assert.equal(restored.libraryId, a.libraryId)
    assert.equal(restored.id, a.id)
    assert.notEqual(newComputer(restored.engine), a.id)
    assert.notEqual(restored.id, a.id)
    assert.deepEqual(restored.texts(), ['v1'])
    const report = await restored.pass()
    assert.deepEqual([...report.notes].sort(), [id, later].sort())
    assert.deepEqual([report.waiting, report.copies], [0, []])
    assert.deepEqual(restored.notes(), a.notes())
    assert.deepEqual(restored.texts(), ['new', 'v2'])
    assert.deepEqual(printOf(await restored.tree(), true), before)
  }))

test('offline dictionary changes survive a return: deletion, rename, untouched and newly added', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    const first = a.addDictionary('a')
    const second = a.addDictionary('b')
    a.addDictionary('c')
    assert.equal((await a.pass()).waiting, 0)
    await drive.deliver()
    assert.equal((await b.pass()).other, true)
    assert.deepEqual(b.dictionaryTitles().sort(), ['a', 'b', 'c'])
    b.purgeDictionary(first)
    b.changeDictionary({ kind: 'rename', id: second, title: 'b2' })
    await b.pass()
    a.addDictionary('d')
    await rest(drive, a, b)
    for (const side of [a, b]) {
      assert.deepEqual(side.dictionaryTitles().sort(), ['b2', 'c', 'd'])
      assert.deepEqual(side.sql('SELECT * FROM sync_conflicts'), [])
      assert.equal((await side.pass()).waiting, 0)
    }
  }))

test('offline dictionary renames: the later save wins even when it reaches the folder last', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    const id = a.addDictionary('a')
    await rest(drive, a, b)
    b.changeDictionary({ kind: 'rename', id, title: 'early' })
    a.changeDictionary({ kind: 'rename', id, title: 'late' })
    await b.pass()
    await a.pass()
    await rest(drive, a, b)
    for (const side of [a, b]) assert.deepEqual(side.dictionaryTitles(), ['late'])
  }))

test('a new computer takes a whole offline batch; an echo cannot undo a newer edit or duplicate a note', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const ids = Array.from({ length: 5 }, (_, i) => a.createNote(String(i), 'initial'))
    assert.equal((await a.pass()).waiting, 0)
    const b = await world.join(a, 'B')
    const cursor = (side: typeof a) => {
      const list = side.notesOps.list()
      assert.equal(list.kind, 'found')
      return list.changeCursor
    }
    const before = cursor(b)
    const read = await b.pass()
    assert.deepEqual([...read.notes].sort(), [...ids].sort())
    assert.deepEqual(b.notes(), a.notes())
    assert.equal(b.notes().length, 5)
    assert.equal(read.waiting, 0)
    const received = cursor(b)
    assert.ok(received > before)
    assert.deepEqual(
      b
        .sql(
          "SELECT entity_id, revision FROM local_changes WHERE entity='note' AND seq>? AND seq<=? ORDER BY entity_id",
          before,
          received
        )
        .map((row) => [row.entity_id, row.revision]),
      [...ids].sort().map((id) => [id, b.noteNow(id).note.revision])
    )
    assert.deepEqual((await b.pass({ full: true })).notes, [])
    assert.equal(cursor(b), received)
    const id = ids[0]
    b.editNote(id, 'from B')
    await b.pass()
    const drive = new Drive(a.root, b.root)
    await drive.deliver()
    const originalRevision = a.noteNow(id).note.revision
    const beforeEdit = cursor(a)
    assert.deepEqual((await a.pass()).notes, [id])
    const afterEdit = cursor(a)
    assert.ok(afterEdit > beforeEdit)
    const newRevision = a.noteNow(id).note.revision
    assert.notEqual(newRevision, originalRevision)
    assert.deepEqual(
      a
        .sql(
          "SELECT entity_id, revision FROM local_changes WHERE entity='note' AND seq>? AND seq<=?",
          beforeEdit,
          afterEdit
        )
        .map((row) => [row.entity_id, row.revision]),
      [[id, newRevision]]
    )
    assert.equal(a.sql('SELECT 1 FROM note_revisions WHERE note_id=?', id).length, 2)
    assert.equal(a.notes().find((note) => note.id === id)?.text, 'from B')
    a.renameNote(id, 'new title')
    a.editNote(id, 'from A')
    const report = await a.pass({ full: true })
    assert.deepEqual([report.notes, report.copies, report.waiting], [[], [], 0])
    assert.deepEqual(a.sql('SELECT * FROM sync_conflicts'), [])
    assert.deepEqual(a.sql('SELECT id FROM folder_rows WHERE waiting=1'), [])
    await rest(drive, a, b)
    assert.deepEqual(a.notes(), b.notes())
    assert.equal(a.notes().length, 5)
    assert.deepEqual(
      a.notes().find((note) => note.id === id),
      { id, title: 'new title', text: 'from A', trashed: false }
    )
    assert.equal((await a.currentFile(id)).title, 'new title')
  }))
