import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { DAY, printOf, put, treeOf } from './folder-support'
import {
  LIMIT,
  MOMENTS,
  PASSING,
  breathe,
  namesIn,
  query,
  until,
  withLibrary,
  withProgram,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, F11: the copies of the database, one a day. The page names no
// file names for them: a copy is a database in `backups/` of its library that is not one from
// before a new format, and which day it is of is told by the notes in it. (Every test of
// folder-app-*.test.ts checks at its end that nothing beside `Lingo Craft/` came into a folder of
// the user.)

const backupsOf = (program: Program, library: string) =>
  path.join(path.dirname(program.databaseOf(library)), 'backups')
async function copiesOf(program: Program, library = program.db.status.libraryId) {
  const directory = backupsOf(program, library)
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && /^(?!before-).*\.sqlite$/.test(entry.name))
    .map((entry) => path.join(directory, entry.name))
}
const notesIn = (file: string) =>
  query<{ title: string }>(file, 'SELECT title FROM notes ORDER BY title').then((rows) =>
    rows.map((row) => row.title)
  )
const comes = (program: Program, count: number, what: string) =>
  until(`${what}: ${count} copies`, async () => (await copiesOf(program)).length === count)
// The next look by the clock, and time for a copy that should not come.
async function look(program: Program) {
  await program.clock.pass(MOMENTS)
  await breathe(20)
}

test('F11 a copy after the first pass of a start, whole, with what the folder does not have; one a day and not more', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    const refuse = program.order(['append', 'replace'], '.', { code: 'EBUSY' })
    await program.choose(a, 'start')
    const library = program.db.status.libraryId
    await comes(program, 1, 'after the first pass, before any clock')
    const [first] = await copiesOf(program)
    assert.deepEqual(await query(first, 'SELECT library_id FROM library_meta'), [
      { library_id: library }
    ])
    // The same day: by the clock, by every moment, and at a new start.
    await program.note('1', 'wartet')
    const before = printOf(await treeOf(path.dirname(first)), true)
    for (let round = 0; round < 3; round++) await look(program)
    await program.pass('focus')
    await program.pass('full')
    await program.restart()
    await look(program)
    assert.deepEqual(printOf(await treeOf(path.dirname(first)), true), before, 'no second one')

    // The program runs on: the next day has its own.
    program.clock.tick(DAY)
    await look(program)
    await comes(program, 2, 'the next day')
    const second = (await copiesOf(program)).find((file) => file !== first)!
    assert.deepEqual(await notesIn(second), ['1'])
    assert.deepEqual(await query(second, 'PRAGMA quick_check'), [{ quick_check: 'ok' }])
    const waiting = await query(second, 'SELECT id FROM folder_rows WHERE waiting = 1')
    assert.ok(waiting.length, 'what waits for the folder is in it')
    for (let round = 0; round < 3; round++) await look(program)
    assert.equal((await copiesOf(program)).length, 2)
    refuse()
    await program.sent()
  }))

test('F11 the 8th takes the place of the oldest; those before a new format and of another library stay', () =>
  withLibrary(async (program, a, libraryA) => {
    await program.note('A', 'das Eigene von A')
    await comes(program, 1, 'the first library')
    program.clock.tick(DAY)
    await look(program)
    await comes(program, 2, 'the first library')
    await program.choose(await program.folder('B'), 'start')
    const library = program.db.status.libraryId
    await comes(program, 1, 'the second library')
    for (const name of ['17-20250101T000000Z-0a1b2c3d', '18-20250102T000000Z-0a1b2c3d'])
      await put(
        path.join(backupsOf(program, library), `before-format-${name}.sqlite`),
        'an old one'
      )
    const kept = async () => {
      const files = await treeOf(backupsOf(program, library))
      return [
        printOf(await treeOf(backupsOf(program, libraryA)), true),
        printOf(new Map([...files].filter(([file]) => file.startsWith('before-'))), true)
      ]
    }
    const before = await kept()
    for (let day = 1; day <= 9; day++) {
      await program.note(`${day}`, 'von diesem Tag')
      program.clock.tick(DAY)
      if (day === 5) await program.restart()
      const newest = async () =>
        (await Promise.all((await copiesOf(program)).map(notesIn))).some(
          (notes) => notes.length === day
        )
      await look(program)
      await until(`the copy of day ${day}`, newest)
      await until('the oldest has gone', async () => {
        return (await copiesOf(program)).length === Math.min(day + 1, 7)
      })
    }
    const days = (await Promise.all((await copiesOf(program)).map(notesIn))).map(
      (notes) => notes.length
    )
    assert.deepEqual(
      days.sort((x, y) => x - y),
      [3, 4, 5, 6, 7, 8, 9],
      'the last seven'
    )
    assert.deepEqual(await kept(), before, 'no other copy is touched')
    assert.deepEqual(
      (await namesIn(a)).filter(
        (file) => /sqlite|backup/.test(file) && !/^\.lingo-craft\//.test(file)
      ),
      [],
      'nothing of it lies in the folder of the user'
    )
    assert.ok((await namesIn(program.userData)).filter((file) => PASSING.test(file)).length)
  }))

test('F11 a copy each day also while the first pass hangs', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    // In place of a drive that never answers: the first pass never comes to its end.
    const answer = program.order(['list'], '/A$', 'never')
    await program.choose(a, 'start', { hung: true })
    await program.reached('list', '/A$')
    await program.note('1', 'nur in der Datenbank')
    await look(program)
    await comes(program, 1, 'the first day')
    assert.deepEqual(await notesIn((await copiesOf(program))[0]), ['1'])
    await look(program)
    assert.equal((await copiesOf(program)).length, 1)
    program.clock.tick(DAY)
    await look(program)
    await comes(program, 2, 'the second day')
    assert.equal(program.messages.length, 0, 'the pass did hang all the time')
    const closing = program.app.close()
    await program.limitOfThePass()
    await program.clock.pass(LIMIT)
    assert.equal(await within('It closes', closing), 'closed')
    await program.stopped()
    answer()
  }))
