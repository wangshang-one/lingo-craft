import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Moment } from '../src/main/folder-app'
import { bodyOf, nameOfCounts, noteFileText, put, readPart, withWorld } from './folder-support'
import {
  MOMENTS,
  breathe,
  inFolder,
  mark,
  markerOf,
  ownOf,
  removeMarker,
  removePart,
  until,
  withLibrary
} from './folder-app-support'

// One folder (0136), package 1b, F5: the moments of a pass. A pass is counted by its one walk
// through the names of `learning/words` in the folder of its library, as the disk was asked for it.

const FILES = '/(notes|learning/words)/.+\\.jsonl?$'

for (const moment of ['focus', 'timer', 'saved-note', 'leave', 'full'] as Moment[])
  test(`F5 "${moment}" asks for one pass, which sends what waits`, () =>
    withLibrary(async (program, a) => {
      await program.word('桜') // so that there is a folder `learning/words` to count by
      await program.sent()
      await program.note('A', 'neu')
      const [before, messages] = [program.passes(), program.messages.length]
      await program.pass(moment)
      await breathe(20)
      assert.equal(program.passes(), before + 1)
      assert.equal(program.messages.length, messages + 1, 'one message for the pass')
      assert.deepEqual((await inFolder(a)).texts, ['neu'])
    }))

test('F5 pages receive the exact notes and other changes together, once', () =>
  withLibrary(async (program, root, library) => {
    await program.note('Local', 'already here')
    await program.sent()
    await withWorld(async (world) => {
      const peer = await world.computer('B', { root, library })
      await peer.pass()
      const ids = [peer.createNote('One', 'first'), peer.createNote('Two', 'second')]
      peer.saveWord('桜')
      assert.equal((await peer.pass()).waiting, 0)
      const before = program.messages.length
      await program.pass()
      await program.pass('full')
      assert.deepEqual(
        program.messages.slice(before).map(({ notes, copies, other }) => ({
          notes: [...notes].sort(),
          copies,
          other
        })),
        [
          { notes: ids.sort(), copies: [], other: true },
          { notes: [], copies: [], other: false }
        ]
      )
    })
  }))

test('F5 a pass at the start and every 30 seconds', () =>
  withLibrary(async (program) => {
    await program.word('桜')
    await program.sent()
    const before = program.passes()
    await program.restart()
    assert.ok(program.passes() > before, 'a pass at the start')
    for (let time = 0; time < 3; time++) {
      const [passes, messages] = [program.passes(), program.messages.length]
      await program.clock.pass(MOMENTS)
      await until('a pass by the clock', () => program.passes() > passes)
      await until('its message', () => program.messages.length > messages)
      assert.equal(program.passes(), passes + 1)
      assert.equal(program.messages.length, messages + 1, 'also when nothing is new')
    }
  }))

for (const full of [true, false])
  test(`F5 many requests during a pass give one more pass${full ? ', full because one of them was' : ''}`, () =>
    withLibrary(async (program) => {
      await program.note('A', 'eins')
      await program.word('桜')
      await program.sent()
      await program.pass()
      const go = program.order(['list'], '/learning/words$', 'hold')
      const [passes, messages] = [program.passes(), program.messages.length]
      program.app.request('focus')
      await until('the pass runs', () => program.passes() === passes + 1)
      const reads = program.events('read', FILES)
      for (let round = 0; round < 5; round++)
        for (const moment of ['focus', 'timer', 'saved-note', 'leave'] as Moment[]) {
          program.app.request(moment)
          if (full && round === 2) program.app.request('full')
        }
      await breathe(20)
      assert.equal(program.passes(), passes + 1, 'no pass runs beside another')
      assert.equal((await program.app.status()).running, true)
      go()
      await until('two passes have ended', async () => {
        return program.messages.length >= messages + 2 && !(await program.app.status()).running
      })
      await breathe(20)
      assert.equal(program.passes(), passes + 2, 'one more pass, not one for each request')
      assert.equal(program.messages.length, messages + 2, 'and one message for each of the two')
      const read = program.events('read', FILES) - reads
      if (full) assert.ok(read >= 2, `the note and the log were read again (${read} reads)`)
      else assert.equal(read, 0, 'unchanged files are not read again')
    }))

test('F5 an error of the program ends one pass, is told, and the next moment tries again', () =>
  withLibrary(async (program, a) => {
    await program.sent()
    await program.note('A', 'wartet')
    const errors = console.error
    console.error = () => undefined
    try {
      program.clockFails(true)
      const before = program.messages.length
      program.app.request('focus')
      await until('the failure is in the status', async () => {
        const { failed, running } = await program.app.status()
        return failed && !running
      })
      await until('the pages hear of it', () => program.messages.length > before)
      await breathe(20)
      assert.equal(program.messages.length, before + 1, 'once')
      assert.equal(program.messages[before].status.failed, true)
    } finally {
      program.clockFails(false)
      console.error = errors
    }
    assert.deepEqual(await program.texts(), ['wartet'], 'the database goes on')
    const messages = program.messages.length
    await program.clock.pass(MOMENTS)
    await until('the next moment has its pass', async () => {
      const { failed, running } = await program.app.status()
      return program.messages.length > messages && !running && !failed
    })
    assert.deepEqual((await inFolder(a)).texts, ['wartet'])
  }))

test('F5 a disk that refuses does not end the moments either', () =>
  withLibrary(async (program, a) => {
    await program.note('A', 'wartet')
    for (const code of ['EBUSY', 'ENOSPC']) {
      const free = program.order(['list', 'read', 'append', 'replace'], '.', { code })
      const messages = program.messages.length
      await program.clock.pass(MOMENTS)
      await until('the pass ends', async () => {
        return program.messages.length > messages && !(await program.app.status()).running
      })
      const { waiting } = await program.app.status()
      assert.ok(typeof waiting === 'number' && waiting > 0)
      free()
    }
    await program.clock.pass(MOMENTS)
    await until('the next moment sends it', async () => {
      const { waiting, running } = await program.app.status()
      return !waiting && !running
    })
    assert.deepEqual((await inFolder(a)).texts, ['wartet'])
  }))

test('F5 each pass has one message with the state that it found', () =>
  withLibrary(async (program, a, library) => {
    const id = await program.note('A', 'erster Text')
    await program.sent()
    const away = path.join(program.directory, 'A is away')
    const found: [string, () => Promise<unknown>][] = [
      ['missing', () => program.move(a, away)],
      ['ours', () => program.move(away, a)],
      ['other', () => mark(a, randomUUID())],
      ['newer', () => put(markerOf(a), JSON.stringify({ layout: 3, library }))],
      ['damaged', () => put(markerOf(a), '{"layout":1,"libr')],
      ['arriving', () => removeMarker(a)],
      ['none', () => removePart(a)],
      ['ours', () => mark(a, library)]
    ]
    for (const [state, act] of found) {
      await act()
      const before = program.messages.length
      await program.pass()
      await breathe(20)
      assert.equal(program.messages.length, before + 1, `one message: ${state}`)
      const { status, notes, copies } = program.messages[before]
      assert.deepEqual([status.state, status.failed, copies], [state, false, []])
      if (state !== 'ours') assert.deepEqual(notes, [], 'nothing is taken in')
    }
    // What came is named in the message of the pass that took it in.
    const [file] = (await readPart(a)).notes
    const before = program.messages.length
    await put(
      ownOf(a, library, `notes/${id}/${nameOfCounts({ [randomUUID()]: 1 })}`),
      noteFileText({
        library: library,
        id,
        counts: { ...(file.counts as Record<string, number>), [randomUUID()]: 1 },
        savedAt: program.clock.now().toISOString(),
        title: 'A',
        body: bodyOf('von nebenan')
      })
    )
    await program.pass()
    assert.deepEqual(program.messages[before].notes, [id])
    assert.deepEqual(await program.texts(), ['von nebenan'])
  }))

test('F5 the state changes between passes, by the marker that is put back: the pages are told', () =>
  withLibrary(async (program, a) => {
    await program.note('A', 'Text')
    await program.sent()
    await removeMarker(a)
    assert.equal((await program.pass()).state, 'arriving')
    const before = program.messages.length
    assert.equal(await program.app.putBack(), true)
    await until('a message with the new state', () =>
      program.messages.slice(before).some(({ status }) => status.state === 'ours')
    )
  }))

// The drive that never answers is a stand-in: a call that is held before the real disk, and let
// go only so that the test can end.
const HANGS: Record<string, [call: 'list' | 'replace' | 'append', file: string]> = {
  'the look at the folder': ['list', '/A$'],
  'the names of the records': ['list', '/learning/words$'],
  'the write of a log': ['append', '/learning/words/'],
  'the write of a note': ['replace', '/notes/']
}
for (const [what, [call, file]] of Object.entries(HANGS))
  test(`F5 while a pass hangs for ever at ${what} the numbers of what waits and what is held stay right`, () =>
    withLibrary(async (program) => {
      await program.note('A', 'gesendet')
      await program.word('桜')
      await program.sent()
      assert.deepEqual(await numbers(), [0, 0])
      await program.word('桃')
      const id = await program.note('B', 'wartet')
      assert.ok((await numbers())[0] >= 2)

      const go = program.order([call], file, 'hold')
      const calls = program.events(call, file)
      program.app.request('focus')
      await program.reached(call, file, calls)
      assert.equal((await program.app.status()).running, true)
      // Written while it hangs: more waits than before, and as much as the database says.
      const { waiting } = await program.db.call('folder.counts', null)
      assert.ok(typeof waiting === 'number')
      await program.word('柿')
      await program.note('C', 'kommt dazu')
      const [now] = await numbers()
      assert.ok(now >= waiting + 2, `what is saved meanwhile is counted: ${waiting}, then ${now}`)
      assert.equal(now, (await program.db.call('folder.counts', null)).waiting)
      await program.edit(id, 'zweimal geändert')
      assert.equal((await numbers())[0], (await program.db.call('folder.counts', null)).waiting)
      assert.equal((await program.app.status()).running, true, 'and the pass still hangs')
      go()

      async function numbers() {
        const { waiting, held } = await program.app.status()
        assert.ok(typeof waiting === 'number')
        return [waiting, held]
      }
    }))

test('F5 what a pass holds for a newer program is counted while the pass hangs for ever', () =>
  withLibrary(async (program, a, library) => {
    await program.word('桜')
    await program.sent()
    const id = randomUUID()
    await put(
      ownOf(a, library, `notes/${id}/${nameOfCounts({ [randomUUID()]: 1 })}`),
      noteFileText({
        library: library,
        id,
        format: 99,
        counts: { [randomUUID()]: 1 },
        savedAt: program.clock.now().toISOString(),
        title: 'von morgen',
        body: bodyOf('von einem neueren Programm')
      })
    )
    const go = program.order(['list'], '/learning/words$', 'hold')
    const calls = program.events('list', '/learning/words$')
    program.app.request('focus')
    await program.reached('list', '/learning/words$', calls)
    const { held } = await program.db.call('folder.counts', null)
    assert.equal(held, 1, 'the pass has taken it in before it hangs')
    const status = await program.app.status()
    assert.deepEqual([status.running, status.held], [true, held], 'and the status says it')
    go()
  }))
