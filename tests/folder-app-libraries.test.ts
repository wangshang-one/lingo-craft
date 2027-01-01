import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { openEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { startDatabase, type ServerPort } from '../src/main/database/worker'
import type { ThreadMessage, WorkerOptions } from '../src/main/database/protocol'
import type { Step } from '../src/main/folder-app'
import { PART, copyFolder, printOf, put, treeOf } from './folder-support'
import {
  PASSING,
  REMOVE,
  UUID,
  inFolder,
  killedAt,
  libraryIn,
  mark,
  markerOf,
  namesIn,
  ownOf,
  partOf,
  printOfFolder,
  query,
  removeMarker,
  say,
  until,
  withLibrary,
  withProgram,
  withTemp,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, F1: no library is lost or mixed. (That a folder which was
// exchanged also gets nothing from imports and dictionaries: folder-app-material.test.ts.)

const rootOf = (file: string) =>
  query<{ root: string }>(file, 'SELECT root FROM folder_state').then(([row]) => row.root)
const same = (a: string, b: string) =>
  path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

// --- a change that ends at any step ---------------------------------------------------

const CHANGES: { readonly to: 'a new library' | 'a known library'; readonly steps: Step[] }[] = [
  { to: 'a new library', steps: ['marker', 'saved', 'choice', 'stopped', 'opened'] },
  { to: 'a known library', steps: ['saved', 'choice', 'stopped', 'opened'] }
]
for (const { to, steps } of CHANGES)
  for (const stopAt of steps)
    test(`F1 a change to ${to} ends at "${stopAt}": what was written without the folder is there and is sent`, () =>
      withLibrary(async (program, a, libraryA) => {
        const b = await program.folder('B')
        const known = to === 'a known library'
        if (known) {
          await program.choose(b, 'start')
          await program.note('B', 'das Eigene von B')
          await program.sent()
          await program.choose(a)
        }
        const libraryB = await libraryIn(b)
        const open = await program.note('offen', 'erster Text')
        await program.sent()
        // Without the folder.
        const away = path.join(program.directory, 'A is away')
        await program.move(a, away)
        await program.note('zweite', 'ohne Ordner geschrieben')
        await program.edit(open, 'ohne Ordner geändert')
        await program.word('桜')
        assert.equal((await program.pass()).state, 'missing')
        await program.close()

        await killedAt({
          do: 'change',
          userData: program.userData,
          time: program.board.time,
          folder: b,
          answer: known ? 'open' : 'start',
          typed: { note: open, text: 'zuletzt getippt' },
          stopAt
        })
        program.clock.tick(60_000)

        const changed = !['marker', 'saved'].includes(stopAt)
        const record = await program.record()
        assert.ok(record && same(record.root, changed ? b : a), `the record holds: ${say(record)}`)
        await program.open()
        const nowB = await libraryIn(b)
        assert.match(String(nowB), UUID, 'the folder B has its marker')
        if (known) assert.equal(nowB, libraryB, 'the marker of B is as it was')
        assert.equal(program.db.status.libraryId, changed ? nowB : libraryA)
        assert.deepEqual(
          await program.libraries(),
          [...(known || changed ? [libraryA, nowB!] : [libraryA])].sort(),
          'no library is made twice and none is lost'
        )
        if (changed) assert.deepEqual(await program.texts(), known ? ['das Eigene von B'] : [])

        // Back to A.
        await program.move(away, a)
        if (changed) await program.choose(a)
        assert.equal(program.db.status.libraryId, libraryA)
        const text = stopAt === 'marker' ? 'ohne Ordner geändert' : 'zuletzt getippt'
        const wanted = [text, 'ohne Ordner geschrieben'].sort()
        assert.deepEqual(await program.texts(), wanted, 'A has every change that was saved')
        assert.deepEqual(await program.headwords(), ['桜'])
        await program.sent()
        assert.deepEqual(await inFolder(a), { texts: wanted, words: ['桜'] }, 'and sends it')
        assert.deepEqual(
          await inFolder(b),
          { texts: known ? ['das Eigene von B'] : [], words: [] },
          'nothing of A lies in B, and B keeps its own'
        )
        // What was begun with B is gone on with, not begun anew.
        await program.choose(b)
        assert.equal(program.db.status.libraryId, nowB)
        assert.equal((await program.libraries()).length, 2)
      }))

test('F1 what was typed before a change that goes through is in the library that is left', () =>
  withLibrary(async (program, a, libraryA) => {
    const b = await program.folder('B')
    const id = await program.note('offen', 'erster Text')
    program.save = async () => {
      await program.edit(id, 'zuletzt getippt')
      return true
    }
    await program.choose(b, 'start')
    program.save = async () => true
    assert.deepEqual(await program.texts(), [], 'a new library begins empty')
    await program.choose(a)
    assert.equal(program.db.status.libraryId, libraryA)
    assert.deepEqual(await program.texts(), ['zuletzt getippt'])
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['zuletzt getippt'])
    assert.deepEqual((await inFolder(b)).texts, [])
  }))

// --- a folder that lost its marker ------------------------------------------------------

// The folder comes into this state while another library is in use.
for (const [what, remove] of Object.entries(REMOVE))
  for (const first of [false, true])
    test(`F1 ${what} of A goes ${first ? 'before the first pass of A' : 'meanwhile'}: A is offered, never a new library, and is put back`, () =>
      withProgram(async (program) => {
        const a = await program.folder('A')
        const b = await program.folder('B')
        await program.start()
        // In place of a drive that never answers: no pass of A comes to its end.
        const answer = first ? program.order(['list'], '/A$', 'never') : null
        await program.choose(a, 'start', { hung: first })
        const libraryA = program.db.status.libraryId
        const kept = await program.note('A', 'das Eigene von A')
        const deleted = await program.note('weg', 'endgültig gelöscht')
        if (!first) await program.sent()
        await program.purge(deleted)
        await program.edit(kept, 'geändert, bevor alles weg war')
        await program.word('桜')
        assert.ok(
          same(await rootOf(program.databaseOf(libraryA)), a),
          'the library can be found by its path, also before its first pass'
        )
        if (first) await program.leaveHung(b, 'start')
        else await program.choose(b, 'start')
        answer?.()
        await remove(a)
        const left = await printOfFolder(a)

        // The same path as the system compares it, whatever its letters.
        for (const typed of process.platform === 'win32' ? [a, a.toUpperCase()] : [a]) {
          const offer = await program.offered(typed, 'recover')
          assert.equal(offer.kind === 'recover' && offer.library, libraryA)
        }
        assert.deepEqual(await printOfFolder(a), left, 'a look changes nothing')
        await program.choose(a, 'open', { offered: 'recover' })
        assert.equal(program.db.status.libraryId, libraryA, 'the library of before, not a new one')
        const { state } = await program.pass()
        assert.ok(state === 'none' || state === 'arriving', `no marker yet: ${state}`)
        assert.deepEqual(await printOfFolder(a), left, 'nothing is written before the user says so')
        assert.equal(await program.app.mayWrite(), null)

        assert.equal(await program.app.putBack(), true)
        assert.equal(await libraryIn(a), libraryA)
        await program.sent()
        assert.deepEqual(await inFolder(a), {
          texts: ['geändert, bevor alles weg war'],
          words: ['桜']
        })
        assert.equal((await program.libraries()).length, 2)
        assert.deepEqual((await inFolder(b)).texts, [], 'nothing of A lies in B')
      }))

test('F1 the marker goes while A is in use: nothing is written until the user puts it back', () =>
  withLibrary(async (program, a, library) => {
    const id = await program.note('A', 'erster Text')
    await program.sent()
    await removeMarker(a)
    const left = await printOfFolder(a)
    await program.edit(id, 'zweiter Text')
    const status = await program.pass()
    assert.equal(status.state, 'arriving')
    assert.ok(typeof status.waiting === 'number' && status.waiting > 0, 'the change waits')
    assert.equal(await program.app.mayWrite(), null)
    await program.restart()
    assert.equal(program.db.status.libraryId, library)
    await program.pass('full')
    assert.deepEqual(await printOfFolder(a), left)
    assert.equal(await program.app.putBack(), true)
    await program.sent()
    assert.equal(await program.app.mayWrite().then((root) => !!root && same(root, a)), true)
    assert.deepEqual((await inFolder(a)).texts, ['zweiter Text'])
  }))

test('F1 a marker is put back only where it is missing', () =>
  withLibrary(async (program, a, library) => {
    assert.equal(await program.app.putBack(), false, 'the marker is there')
    for (const content of [
      '{"layout":1,"libr',
      '{"layout":2,"library":"x"}',
      say({ layout: 2, library: randomUUID() })
    ]) {
      await put(markerOf(a), content)
      assert.equal(await program.app.putBack(), false, content)
      assert.equal(await readFile(markerOf(a), 'utf8'), content, 'it stays as it is')
    }
    await mark(a, library)
    await program.sent()
  }))

test('F1 two libraries of this computer belong to one path that has lost its marker: none is put back', () =>
  withLibrary(async (program, a, libraryA) => {
    await program.note('A', 'das Eigene von A')
    await program.sent()
    const b = await program.folder('B')
    await program.choose(b, 'start')
    const libraryB = program.db.status.libraryId
    await program.note('B', 'das Eigene von B')
    await program.sent()
    // B comes under the path of A and is opened there; then everything goes.
    await rm(partOf(a), { recursive: true })
    await copyFolder(partOf(b), partOf(a))
    await program.choose(a)
    assert.equal(program.db.status.libraryId, libraryB)
    await rm(partOf(a), { recursive: true })
    for (const id of [libraryA, libraryB])
      assert.ok(same(await rootOf(program.databaseOf(id)), a), 'the case is met')
    const left = await printOfFolder(a)
    assert.equal(await program.app.putBack(), false, 'it is unclear whose folder it is')
    await program.pass('full')
    assert.deepEqual(await printOfFolder(a), left, 'nothing is written')
  }))

// --- between the question and the answer ---------------------------------------------------

interface Between {
  readonly offer: 'open' | 'start-or-wait' | 'recover'
  readonly answers: readonly ('open' | 'start' | 'wait')[]
  readonly prepare?: (program: Program, folder: string) => Promise<void>
  readonly change: (folder: string) => Promise<void>
}
const stranger = randomUUID()
const strange = (folder: string) => mark(folder, stranger)
const BETWEEN: Record<string, Between> = {
  'the marker is exchanged for one of another library': {
    offer: 'open',
    answers: ['open'],
    prepare: (_, folder) => mark(folder, randomUUID()),
    change: strange
  },
  'the marker goes': {
    offer: 'open',
    answers: ['open'],
    prepare: (_, folder) => mark(folder, randomUUID()),
    change: removeMarker
  },
  'the marker is damaged': {
    offer: 'open',
    answers: ['open'],
    prepare: (_, folder) => mark(folder, randomUUID()),
    change: (folder) => put(markerOf(folder), '{"layout":1,"libr')
  },
  'the folder goes': {
    offer: 'open',
    answers: ['open'],
    prepare: (_, folder) => mark(folder, randomUUID()),
    change: (folder) => rm(folder, { recursive: true })
  },
  'a library of another computer arrives in an empty folder': {
    offer: 'start-or-wait',
    answers: ['start', 'wait'],
    change: strange
  },
  'files without a marker arrive in an empty folder': {
    offer: 'start-or-wait',
    answers: ['start', 'wait'],
    change: (folder) => put(partOf(folder, 'learning/words/2026-12.x.jsonl'), '{"v":1')
  },
  'the folder of a library arrives before its marker': {
    offer: 'start-or-wait',
    answers: ['start', 'wait'],
    change: (folder) => put(partOf(folder, `${stranger}/notes/x/1.json`), '{"v":1')
  },
  'a library of another computer arrives where the marker of a known one was lost': {
    offer: 'recover',
    answers: ['open'],
    prepare: async (program, folder) => {
      const back = program.db.status.libraryId
      await program.choose(folder, 'start')
      await program.note('C', 'das Eigene von C')
      await program.sent()
      await program.choose(path.join(program.directory, 'A'))
      assert.equal(program.db.status.libraryId, back)
      await removeMarker(folder)
    },
    change: strange
  }
}
for (const [what, { offer, answers, prepare, change }] of Object.entries(BETWEEN))
  test(`F1 between the question and the answer ${what}: nothing happens`, () =>
    withLibrary(async (program, a, libraryA) => {
      const folder = await program.folder('C')
      await prepare?.(program, folder)
      const id = await program.note('A', 'das Eigene von A')
      const given = await program.offered(folder, offer)
      await change(folder)
      const there = await printOfFolder(folder)
      const libraries = await program.libraries()
      const record = await readFile(program.recordFile, 'utf8')
      const [relaunched, asked, resumed] = [program.relaunched, program.asked, program.resumed]
      for (const answer of answers)
        assert.equal(await program.app.choose(given, answer), 'refused', `the answer "${answer}"`)
      assert.equal(await readFile(program.recordFile, 'utf8'), record, 'the choice before holds')
      assert.equal(program.relaunched, relaunched, 'no restart')
      if (program.asked > asked)
        assert.ok(program.resumed > resumed, 'the pages take typing again after a refusal')
      assert.deepEqual(await printOfFolder(folder), there, 'the folder stays as it was found')
      assert.deepEqual(await program.libraries(), libraries, 'no database is made')
      await program.edit(id, 'und es geht weiter')
      await program.sent()
      assert.deepEqual((await inFolder(a)).texts, ['und es geht weiter'])
      await program.restart()
      assert.equal(program.db.status.libraryId, libraryA)
    }))

// --- several libraries -------------------------------------------------------------------

test('F1 three libraries in turn: each keeps its own, in its database and in its folder', () =>
  withProgram(async (program) => {
    const names = ['A', 'B', 'C']
    const roots: string[] = []
    const ids: string[] = []
    await program.start()
    for (const name of names) {
      const root = await program.folder(name)
      await program.choose(root, 'start')
      roots.push(root)
      ids.push(program.db.status.libraryId)
      await program.note(name, `${name} 1`)
      await program.word(`語${name}`)
      if (name !== 'B') await program.sent() // B leaves with changes that wait
    }
    assert.equal(new Set(ids).size, 3)
    const texts = Object.fromEntries(names.map((name) => [name, [`${name} 1`]]))
    for (const at of [0, 1, 2, 1, 0, 2]) {
      const name = names[at]
      await program.choose(roots[at])
      assert.equal(program.db.status.libraryId, ids[at])
      assert.deepEqual(await program.texts(), texts[name], `${name} is as it was`)
      assert.deepEqual(await program.headwords(), [`語${name}`])
      const text = `${name} ${texts[name].length + 1}`
      await program.note(name, text)
      texts[name].push(text)
      if (at) await program.sent()
    }
    await program.choose(roots[0])
    await program.sent()
    for (const [at, name] of names.entries()) {
      assert.equal(await libraryIn(roots[at]), ids[at])
      assert.deepEqual(
        await inFolder(roots[at]),
        { texts: texts[name], words: [`語${name}`] },
        name
      )
      assert.ok(same(await rootOf(program.databaseOf(ids[at])), roots[at]))
    }
    assert.deepEqual(await program.libraries(), [...ids].sort())
  }))

test('F1 a marker exchanged under the same path: the passes stop, both libraries stay whole', () =>
  withLibrary(async (program, a, libraryA) => {
    const id = await program.note('A', 'das Eigene von A')
    await program.sent()
    // The user puts another folder in the place of A: B with what belongs to it.
    const b = await program.folder('B')
    await program.choose(b, 'start')
    const libraryB = program.db.status.libraryId
    await program.note('B', 'das Eigene von B')
    await program.sent()
    await program.choose(a)
    const away = path.join(program.directory, 'A before')
    await program.edit(id, 'A wartet')
    await program.move(a, away)
    await copyFolder(b, a)
    const strangers = await printOfFolder(a)

    for (const round of ['while it runs', 'at the next start']) {
      if (round === 'at the next start') await program.restart()
      const status = await program.pass('full')
      assert.deepEqual(
        [status.state, status.library],
        ['other', libraryA],
        `${round}: another library, and the program does not change it by itself`
      )
      await program.edit(id, `A wartet, ${round}`)
      const { waiting } = await program.pass()
      assert.ok(typeof waiting === 'number' && waiting > 0)
      assert.deepEqual(await program.texts(), [`A wartet, ${round}`], 'nothing of B in A')
      assert.equal(await program.app.mayWrite(), null, 'no other service writes there either')
      assert.equal(await program.app.putBack(), false)
      assert.deepEqual(await printOfFolder(a), strangers, `${round}: B gets and loses nothing`)
    }
    // Only the user changes to it, under this path.
    const offer = await program.offered(a, 'open')
    assert.equal(offer.kind === 'open' && offer.library, libraryB)
    await rm(a, { recursive: true })
    await program.move(away, a)
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['A wartet, at the next start'], 'A goes on')
  }))

test('F1 the drive brings the files of another library before its marker: neither library gets anything of the other', () =>
  withLibrary(async (program, a, libraryA) => {
    const id = await program.note('A', 'das Eigene von A')
    await program.word('桜')
    await program.sent()
    const b = await program.folder('B')
    await program.choose(b, 'start')
    const libraryB = program.db.status.libraryId
    const other = await program.note('B', 'das Eigene von B')
    await program.word('梅')
    await program.sent()
    await program.choose(a)
    await program.sent()
    // What the program wrote for B, wherever it lies in `Lingo Craft/`.
    const files = [...(await treeOf(partOf(b)))].filter(([name]) => name !== 'vault.json')
    assert.ok(files.length >= 2)
    const theirs = async () => {
      const print = await printOfFolder(a)
      return files.map(([name]) => print[`${PART}/${name}`])
    }

    // In the middle of a pass, while the marker names A.
    const go = program.order(['list'], `/${PART}/(.+/)?notes$`, 'hold')
    const reached = program.events('list', '/notes$')
    const messages = program.messages.length
    program.app.request('focus')
    await program.reached('list', '/notes$', reached)
    for (const [name, { bytes }] of files) await put(partOf(a, name), bytes)
    const came = await theirs()
    go()
    await until('the pass ends', async () => {
      return program.messages.length > messages && !(await program.app.status()).running
    })
    const onlyA = async (when: string, text: string) => {
      assert.deepEqual(
        [await program.texts(), await program.headwords()],
        [[text], ['桜']],
        `${when}: nothing of B comes into A`
      )
      assert.deepEqual(await theirs(), came, `${when}: B is as it came`)
    }
    await onlyA('in the pass', 'das Eigene von A')
    await program.pass('full')
    await onlyA('in a full pass', 'das Eigene von A')
    await program.restart()
    await program.edit(id, 'A geht weiter')
    await program.sent()
    await onlyA('after a restart', 'A geht weiter')

    // The user cannot put the marker back over a library that is still arriving.
    await removeMarker(a)
    assert.equal(await program.app.putBack(), false, 'the marker of B can be on the way')
    await program.edit(id, 'A wartet')
    const found = await printOfFolder(a)
    assert.equal((await program.pass('full')).state, 'arriving')
    assert.deepEqual(await printOfFolder(a), found)

    // The marker of B comes: B is opened by the user under this path, and A lies beside it.
    await mark(a, libraryB)
    assert.equal((await program.pass('full')).state, 'other')
    await onlyA('with the marker of B', 'A wartet')
    await program.choose(a)
    assert.equal(program.db.status.libraryId, libraryB)
    await program.edit(other, 'B geht weiter')
    await program.sent()
    assert.deepEqual(
      [await program.texts(), await program.headwords()],
      [['B geht weiter'], ['梅']]
    )
    assert.deepEqual(
      [await inFolder(a, libraryB), await inFolder(a, libraryA)],
      [
        { texts: ['B geht weiter'], words: ['梅'] },
        { texts: ['A geht weiter'], words: ['桜'] }
      ],
      'the two libraries lie side by side'
    )

    // And the marker of A again.
    await mark(a, libraryA)
    await program.choose(a)
    assert.equal(program.db.status.libraryId, libraryA)
    await program.sent()
    assert.deepEqual([await program.texts(), await program.headwords()], [['A wartet'], ['桜']])
    assert.deepEqual(
      [(await inFolder(a, libraryB)).texts, (await inFolder(a, libraryA)).texts],
      [['B geht weiter'], ['A wartet']]
    )
  }))

test('F1 the same library under another path is taken up by choosing it', () =>
  withLibrary(async (program, a, library) => {
    const id = await program.note('A', 'vor dem Umzug')
    await program.sent()
    const moved = path.join(program.directory, 'Neuer Ort')
    await program.move(a, moved)
    await program.edit(id, 'nach dem Umzug')
    const status = await program.pass()
    assert.deepEqual([status.state, status.library], ['missing', library])
    assert.ok(status.root && same(status.root, a), 'the record is not changed by what is found')
    await program.choose(moved)
    assert.equal(program.db.status.libraryId, library)
    assert.deepEqual(await program.libraries(), [library])
    await program.sent()
    assert.deepEqual((await inFolder(moved)).texts, ['nach dem Umzug'])
    assert.ok(same(await rootOf(program.databaseOf(library)), moved))
    assert.deepEqual([...(await treeOf(a)).keys()], [], 'the old path is not made again')
    // The old path is nobody's now.
    await mkdir(a, { recursive: true })
    await program.offered(a, 'start-or-wait')
  }))

// --- identities that must not become a path or a library ------------------------------------

for (const library of [
  '../../../outside',
  '..',
  'C:\\outside',
  'library',
  '',
  `${randomUUID()}/x`,
  ` ${randomUUID()}`
])
  test(`F1 a marker with an id that is no UUID opens nothing: ${say(library)}`, () =>
    withLibrary(async (program, _, libraryA) => {
      const folder = await program.folder('B')
      await mark(folder, library)
      const names = async () =>
        (await namesIn(program.directory)).filter((file) => !PASSING.test(file))
      const before = await names()
      const offer = await program.look(folder)
      assert.equal(offer?.kind, 'refused', `refused: ${say(offer)}`)
      const forged = { kind: 'open', path: folder, library } as const
      assert.notEqual(await program.app.choose(forged, 'open'), 'done', 'also not by an answer')
      assert.equal(program.relaunched, 1, 'only the restart of the first choice')
      assert.deepEqual(await names(), before, 'no file is made')
      await program.restart()
      assert.equal(program.db.status.libraryId, libraryA)
    }))

for (const format of [migrations.length, 18, 17])
  test(`F1 a database of format ${format} with another id under the name is not opened and stays as it was`, () =>
    withLibrary(async (program, _, library) => {
      await program.close()
      const file = program.databaseOf(library)
      const other = path.join(program.directory, 'other', 'library.sqlite')
      const engine = await openEngine({
        file: other,
        deviceId: randomUUID(),
        backupDirectory: path.join(program.directory, 'other'),
        migrations: migrations.slice(0, format)
      })
      engine.close()
      await rm(path.dirname(file), { recursive: true })
      await put(file, await readFile(other))
      // But for the empty files that SQLite puts beside a database of this kind when it only
      // reads it: the id cannot be compared without that.
      const there = async () => {
        const tree = [...(await treeOf(path.dirname(file)))]
        return printOf(
          new Map(
            tree.filter(
              ([name, { bytes }]) =>
                !/-(shm|wal)$/.test(name) || (name.endsWith('-wal') && bytes.length)
            )
          ),
          true
        )
      }
      const before = await there()
      await program.start()
      assert.equal(program.app.database(), null, 'it is not served as this library')
      program.app.request('focus')
      await program.clock.pass(60_000)
      assert.equal(await within('The program closes', program.app.close()), 'closed')
      assert.deepEqual(await there(), before, 'byte for byte the same, and nothing made beside it')

      // The same said by the thread itself.
      const messages = await started(
        { file, libraryId: library, folderRoot: path.join(program.directory, 'A') },
        format
      )
      assert.deepEqual(
        messages.map((message) => (message.type === 'failed' ? message.error.code : message.type)),
        ['wrong_library']
      )
      assert.deepEqual(await there(), before)
    }))

test('F1 a new database has the id it was given, and knows its folder before it is ready', () =>
  withTemp(async (directory) => {
    const libraryId = randomUUID()
    const file = path.join(directory, 'data', 'vaults', libraryId, 'library.sqlite')
    const folderRoot = path.join(directory, 'nicht da')
    let seen: unknown
    const messages = await started({ file, libraryId, folderRoot }, undefined, async () => {
      seen = await query(file, 'SELECT library_id, root FROM library_meta CROSS JOIN folder_state')
    })
    assert.deepEqual(
      messages.map((message) => message.type),
      ['ready', 'reply']
    )
    assert.deepEqual(seen, [{ library_id: libraryId, root: folderRoot }])
  }))

// Starts the thread's own function in this process, with a real port, and ends it.
async function started(
  options: Pick<WorkerOptions, 'file' | 'libraryId' | 'folderRoot'>,
  formats?: number,
  ready?: () => Promise<void>
): Promise<ThreadMessage[]> {
  const { port1, port2 } = new MessageChannel()
  const messages: ThreadMessage[] = []
  port1.on('message', (message: ThreadMessage) => messages.push(message))
  await startDatabase(
    port2 as unknown as ServerPort,
    {
      kind: 'lingo-craft-database',
      deviceId: randomUUID(),
      backupDirectory: path.join(path.dirname(options.file), 'backups'),
      ...options
    },
    { now: () => new Date('2026-12-28T09:00:00.000Z'), migrations: migrations.slice(0, formats) }
  )
  await until('the thread says how the start ended', () => messages.length > 0)
  if (messages[0].type === 'ready') {
    await ready?.()
    port1.postMessage({ type: 'close', id: 1 })
    await until('it closes', () => messages.length > 1)
  }
  port1.close()
  return messages
}
