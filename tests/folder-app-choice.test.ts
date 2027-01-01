import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { Offer, Step } from '../src/main/folder-app'
import { copyFolder, put } from './folder-support'
import {
  digestOf,
  UUID,
  breathe,
  inFolder,
  killedAt,
  libraryIn,
  mark,
  markerOf,
  ownOf,
  partOf,
  printOfFolder,
  query,
  removePart,
  say,
  until,
  withLibrary,
  withProgram,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, F2 and F3: the choice changes nothing before it is made, and
// the old database is not touched. (Every test of folder-app-*.test.ts checks at its end that
// the old database, of format 17 or 18 in turn, and its copies are byte for byte as before.)

// --- the states of the table --------------------------------------------------------------

interface State {
  readonly make: (folder: string, program: Program) => Promise<unknown>
  readonly offer: Offer['kind']
  readonly state?: Extract<Offer, { kind: 'refused' }>['state']
}
const LIBRARY = randomUUID()
const STATES: Record<string, State> = {
  'an empty folder': {
    make: async (folder, program) => {
      await rm(folder, { recursive: true })
      await mkdir(folder)
      await program.guard(folder)
    },
    offer: 'start-or-wait'
  },
  'only the user’s own files, an old marker among them': {
    make: async () => undefined,
    offer: 'start-or-wait'
  },
  'an empty Lingo Craft/': {
    make: (folder) => mkdir(partOf(folder)),
    offer: 'start-or-wait'
  },
  'a whole marker': { make: (folder) => mark(folder, LIBRARY), offer: 'open' },
  'files without a marker': {
    make: (folder) => put(partOf(folder, 'learning/words/2026-12.x.jsonl'), '{"v":1'),
    offer: 'refused',
    state: 'arriving'
  },
  'the folder of a library without the marker': {
    make: (folder) => put(partOf(folder, `${LIBRARY}/notes/x/1.json`), '{"v":1'),
    offer: 'refused',
    state: 'arriving'
  },
  'a marker cut short': {
    make: (folder) => put(markerOf(folder), `{"layout":1,"library":"${LIBRARY.slice(0, 9)}`),
    offer: 'refused',
    state: 'damaged'
  },
  'a marker with other content': {
    make: (folder) => put(markerOf(folder), '<html>conflict</html>'),
    offer: 'refused',
    state: 'damaged'
  },
  'a marker of a newer program': {
    make: (folder) => put(markerOf(folder), say({ layout: 3, library: LIBRARY, more: true })),
    offer: 'refused',
    state: 'newer'
  },
  'a folder that is not there': {
    make: (folder) => rm(folder, { recursive: true }),
    offer: 'refused',
    state: 'missing'
  },
  // A folder in the place of the file: the disk refuses to read it.
  'a marker that cannot be opened': {
    make: (folder) => mkdir(markerOf(folder), { recursive: true }),
    offer: 'refused',
    state: 'unreadable'
  }
}
for (const [what, { make, offer: kind, state }] of Object.entries(STATES))
  for (const first of [true, false])
    test(`F2 a look at ${what} ${first ? 'at the first start' : 'with a library in use'} changes nothing`, () =>
      withProgram(async (program) => {
        const folder = await program.folder('B')
        await program.start()
        let id = ''
        if (!first) {
          await program.choose(await program.folder('A'), 'start')
          id = await program.note('A', 'das Eigene von A')
          await program.sent()
        }
        await make(folder, program)
        const there = await printOfFolder(folder)
        const profile = await program.profile()
        const offer = await program.look(folder)
        assert.equal(offer?.kind, kind, say(offer))
        assert.equal(path.resolve(offer!.path).toLowerCase(), folder.toLowerCase())
        if (offer?.kind === 'refused') assert.equal(offer.state, state)
        if (offer?.kind === 'open') assert.equal(offer.library, LIBRARY)
        assert.deepEqual(await printOfFolder(folder), there, 'the folder is as it was')
        assert.deepEqual(await program.profile(), profile, 'and so is the profile')
        if (offer?.kind === 'refused') {
          for (const answer of ['open', 'start'] as const)
            assert.equal(await program.app.choose(offer, answer), 'refused')
          assert.deepEqual(await printOfFolder(folder), there)
          assert.deepEqual(await program.profile(), profile)
        }
        assert.equal(program.relaunched, first ? 0 : 1)
        if (first) {
          assert.equal(await program.record(), null)
          assert.equal(program.app.database(), null, 'nothing is saved that belongs to no library')
        } else {
          await program.edit(id, 'es geht weiter')
          await program.sent()
        }
      }))

// Picking the program's own folder is another way of picking the library above it.
const INNER_LIBRARY = randomUUID()
const wholeMarker = say({ layout: 2, library: LIBRARY })
const ownFolderChoices: {
  readonly description: string
  readonly pickedName?: string
  readonly marker?: string
  readonly subfolder?: 'empty' | 'library'
  readonly offer:
    | { kind: 'open'; library: string }
    | Omit<Extract<Offer, { kind: 'refused' }>, 'path'>
    | { kind: 'start-or-wait' }
  readonly fromParent?: true
}[] = [
  {
    description: 'a whole marker',
    marker: wholeMarker,
    offer: { kind: 'open', library: LIBRARY },
    fromParent: true
  },
  {
    description: 'a marker in LiNgO cRaFt',
    pickedName: 'LiNgO cRaFt',
    marker: wholeMarker,
    offer: { kind: 'open', library: LIBRARY },
    fromParent: true
  },
  {
    description: 'a damaged marker',
    marker: '{"layout":1,',
    offer: { kind: 'refused', state: 'damaged' },
    fromParent: true
  },
  {
    description: 'a newer marker',
    marker: say({ layout: 3, library: LIBRARY }),
    offer: { kind: 'refused', state: 'newer' },
    fromParent: true
  },
  {
    description: 'a marker and an empty Lingo Craft/ below it',
    marker: wholeMarker,
    subfolder: 'empty',
    offer: { kind: 'open', library: LIBRARY },
    fromParent: true
  },
  { description: 'no marker', offer: { kind: 'start-or-wait' } },
  {
    description: 'a library below it and no marker of its own',
    subfolder: 'library',
    offer: { kind: 'open', library: INNER_LIBRARY }
  },
  {
    description: 'a marker and a library below it',
    marker: wholeMarker,
    subfolder: 'library',
    offer: { kind: 'open', library: INNER_LIBRARY }
  }
]
for (const {
  description,
  pickedName,
  marker,
  subfolder,
  offer: expected,
  fromParent
} of ownFolderChoices)
  test(`F2 picking Lingo Craft itself with ${description} offers the right folder`, () =>
    withProgram(async (program) => {
      const parent = await program.folder('B')
      const picked = pickedName ? path.join(parent, pickedName) : partOf(parent)
      await mkdir(picked)
      if (marker !== undefined) await put(path.join(picked, 'vault.json'), marker)
      if (subfolder === 'empty') await mkdir(partOf(picked))
      if (subfolder === 'library') await mark(picked, INNER_LIBRARY)
      // Spelled otherwise it stands beside the program's part for the check at the end.
      if (pickedName) await program.guard(parent)
      await program.start()
      const there = await printOfFolder(parent)
      const names = (await readdir(parent, { recursive: true })).sort()
      const profile = await program.profile()
      const offer = await program.look(picked)
      assert.deepEqual(offer, { ...expected, path: fromParent ? parent : picked })
      if (offer?.kind === 'refused') {
        for (const answer of ['open', 'start'] as const)
          assert.equal(await program.app.choose(offer, answer), 'refused')
      }
      assert.deepEqual(await printOfFolder(parent), there)
      assert.deepEqual((await readdir(parent, { recursive: true })).sort(), names)
      assert.deepEqual(await program.profile(), profile)
      assert.equal(await program.record(), null)
    }))

test('F2 opening the offer for Lingo Craft records the parent and creates nothing in the pick', () =>
  withProgram(async (program) => {
    const parent = await program.folder('B')
    const picked = partOf(parent)
    await mark(parent, LIBRARY)
    await program.start()
    const there = await printOfFolder(picked)
    const names = (await readdir(picked, { recursive: true })).sort()
    const offer = await program.look(picked)
    assert.ok(offer, 'picking the program folder gives an offer')
    assert.equal(
      await within('The choice ends', program.app.choose(offer, 'open')),
      'done',
      say(offer)
    )
    assert.deepEqual(await program.record(), {
      format: 2,
      root: parent,
      library: LIBRARY,
      former: []
    })
    assert.deepEqual(await printOfFolder(picked), there)
    assert.deepEqual((await readdir(picked, { recursive: true })).sort(), names)
    await program.again()
    assert.equal(program.db.status.libraryId, LIBRARY)
    assert.equal(await libraryIn(picked), null, 'the picked folder never gets a library of its own')
  }))

// Only the pick of the user can mean the folder above: a library that lies below another one
// stays the one that it is.
test('F2 a library below another one gets its lost marker back', () =>
  withProgram(async (program) => {
    const parent = await program.folder('B')
    const inner = partOf(parent)
    await mkdir(inner)
    await program.start()
    await program.choose(inner, 'start')
    await program.sent()
    const { library } = (await program.record())!
    await mark(parent, LIBRARY)
    await rm(markerOf(inner))
    assert.deepEqual(await program.look(inner), { kind: 'recover', path: inner, library })
    assert.equal(await within('The putting back ends', program.app.putBack()), true)
    await program.sent()
    assert.equal(await libraryIn(inner), library)
    assert.equal(await libraryIn(parent), LIBRARY, 'the one above is not touched')
  }))
test('F2 the library moves to the folder above between the look and "open": nothing happens', () =>
  withProgram(async (program) => {
    const parent = await program.folder('B')
    const inner = partOf(parent)
    await mark(inner, LIBRARY)
    await program.start()
    const offer = await program.look(inner)
    assert.deepEqual(offer, { kind: 'open', path: inner, library: LIBRARY })
    await removePart(inner)
    await mark(parent, LIBRARY)
    assert.equal(await program.app.choose(offer!, 'open'), 'refused')
    assert.equal(await program.record(), null)
    assert.equal(program.relaunched, 0)
  }))

// The offer is a while on the page: another computer's files can arrive meanwhile.
const OTHER = randomUUID()
const MEANWHILE = {
  'the marker of another library arrives': {
    first: undefined,
    then: (folder: string) => mark(folder, OTHER),
    answers: ['start', 'wait']
  },
  'files arrive without their marker': {
    first: undefined,
    then: (folder: string) => put(partOf(folder, 'learning/words/2026-12.x.jsonl'), '{"v":1'),
    answers: ['start', 'wait']
  },
  'the marker names another library': {
    first: LIBRARY,
    then: (folder: string) => mark(folder, OTHER),
    answers: ['open']
  },
  'the marker goes': {
    first: LIBRARY,
    then: (folder: string) => removePart(folder),
    answers: ['open']
  }
} as const
for (const [what, { first, then, answers }] of Object.entries(MEANWHILE))
  for (const answer of answers)
    test(`F2 ${what} between the look and "${answer}": nothing happens`, () =>
      withProgram(async (program) => {
        const folder = await program.folder('B')
        await program.start()
        if (first) await mark(folder, first)
        const offer = await program.look(folder)
        assert.equal(offer?.kind, first ? 'open' : 'start-or-wait')
        await then(folder)
        const there = await printOfFolder(folder)
        const profile = await program.profile()
        assert.equal(await program.app.choose(offer!, answer), 'refused')
        assert.deepEqual(await printOfFolder(folder), there, 'the folder is as it was')
        assert.deepEqual(await program.profile(), profile, 'and so is the profile')
        assert.equal(program.relaunched, 0)
      }))

test('F2 a choice that is cancelled changes nothing', () =>
  withProgram(async (program) => {
    await program.start()
    const profile = await program.profile()
    assert.equal(await program.look(null), null)
    assert.deepEqual(await program.profile(), profile)
    const status = await program.app.status()
    assert.deepEqual([status.root, status.library, program.app.database()], [null, null, null])
    const a = await program.folder('A')
    await program.choose(a, 'start')
    await program.sent()
    const before = [await program.profile(), await printOfFolder(a), program.asked]
    assert.equal(await program.look(null), null)
    assert.deepEqual([await program.profile(), await printOfFolder(a), program.asked], before)
    assert.equal(await program.app.mayWrite().then((root) => root?.toLowerCase()), a.toLowerCase())
  }))

// --- it is unclear whose folder it is --------------------------------------------------------

test('F2 a folder without its marker that two libraries knew: nothing is offered', () =>
  withLibrary(async (program, a) => {
    await program.note('A', 'das Eigene von A')
    await program.sent()
    const other = await program.folder('B')
    await program.choose(other, 'start')
    await program.sent()
    // B comes into the place of A and is chosen there.
    await program.choose(a)
    await program.move(a, path.join(program.directory, 'A before'))
    await copyFolder(other, a)
    await program.choose(a)
    await program.choose(await program.folder('C'), 'start')
    await removePart(a)
    await unclear(program, a)
  }))
for (const known of [true, false])
  test(`F2 a database that cannot be read, ${known ? 'beside the known one' : 'and no known one'}: nothing is offered`, () =>
    withLibrary(async (program, a) => {
      const other = await program.folder('B')
      await program.choose(other, 'start')
      if (known) await removePart(a)
      const damaged = program.databaseOf(randomUUID())
      await put(damaged, 'not a database '.repeat(400))
      const bytes = await digestOf(damaged)
      await unclear(program, known ? a : await program.folder('C'))
      assert.equal(await digestOf(damaged), bytes, 'it stays as it is')
    }))
async function unclear(program: Program, folder: string) {
  const there = await printOfFolder(folder)
  const libraries = await program.libraries()
  const offer = await program.look(folder)
  assert.deepEqual(
    offer?.kind === 'refused' ? offer.state : offer,
    'unclear',
    'neither a new library nor one of them is offered'
  )
  for (const answer of ['open', 'start'] as const)
    assert.equal(await program.app.choose(offer!, answer), 'refused')
  assert.deepEqual(await printOfFolder(folder), there)
  assert.deepEqual(await program.libraries(), libraries)
}

// --- the first choice ends at any step ----------------------------------------------------

for (const stopAt of ['marker', 'saved', 'choice', 'opened'] as Step[])
  test(`F2 the first choice ends at "${stopAt}": the next start finds a choice that holds`, () =>
    withProgram(async (program) => {
      const a = await program.folder('A')
      await killedAt({
        do: 'change',
        userData: program.userData,
        time: program.board.time,
        folder: a,
        answer: 'start',
        stopAt
      })
      const library = await libraryIn(a)
      assert.match(String(library), UUID, 'the marker is whole')
      await program.start()
      if (stopAt === 'marker' || stopAt === 'saved') {
        assert.equal(await program.record(), null)
        assert.equal(program.app.database(), null, 'no choice yet: the program asks')
        await program.choose(a)
      }
      assert.equal(
        program.db.status.libraryId,
        library,
        'the library that was begun is gone on with'
      )
      assert.equal(await libraryIn(a), library)
      assert.deepEqual(await program.libraries(), [library])
      await program.note('A', 'erste Notiz')
      await program.sent()
      assert.deepEqual((await inFolder(a)).texts, ['erste Notiz'])
    }))

test('F2 starting a library binds its database to the marker; switching replaces the choice', () =>
  withLibrary(async (program, a, library) => {
    assert.match(library, UUID)
    assert.equal(await readFile(markerOf(a), 'utf8'), say({ layout: 2, library }))
    assert.deepEqual(await program.libraries(), [library])
    const record = await program.record()
    assert.deepEqual(record, { format: 2, root: record?.root, library, former: [] })
    assert.equal(record!.root.toLowerCase(), a.toLowerCase())
    const status = await program.app.status()
    assert.deepEqual([status.library, status.state], [library, 'ours'])
    const next = await program.folder('next')
    await program.choose(next, 'start')
    const newRecord = await program.record()
    assert.equal(newRecord?.root.toLowerCase(), next.toLowerCase())
    assert.notEqual(newRecord?.library, library)
    assert.deepEqual(newRecord, {
      format: 2,
      root: newRecord?.root,
      library: program.db.status.libraryId,
      former: [{ root: record!.root, library }]
    })
    assert.deepEqual(
      (await readdir(program.userData)).filter((name) => name.startsWith('folder.json')),
      ['folder.json']
    )
  }))

// --- the record ------------------------------------------------------------------------------

const DAMAGED: Record<string, (library: string, root: string) => string> = {
  empty: () => '',
  'cut short': (library, root) => say({ format: 2, former: [], root, library }).slice(0, -9),
  'not an object': () => '[]',
  'an id that is no UUID': (_, root) =>
    say({ format: 2, former: [], root, library: '../../outside' }),
  'a folder that is no path': (library) => say({ format: 2, former: [], root: 7, library }),
  'a relative folder': (library) => say({ format: 2, former: [], root: 'relative/path', library }),
  'no folder': (library) => say({ format: 1, library })
}
for (const [what, damage] of Object.entries(DAMAGED))
  test(`F2 a damaged record (${what}): the program asks again and finds the database by the marker`, () =>
    withLibrary(async (program, a, library) => {
      const id = await program.note('A', 'erster Text')
      await program.sent()
      const answer = program.order(['append', 'replace'], '.', { code: 'EBUSY' })
      await program.edit(id, 'wartet noch')
      await program.close()
      answer()
      const there = await printOfFolder(a)
      await put(program.recordFile, damage(library, a))
      await program.start()
      const status = await program.app.status()
      assert.deepEqual([status.root, status.library, program.app.database()], [null, null, null])
      assert.equal(await program.app.mayWrite(), null)
      program.app.request('focus')
      await program.clock.pass(60_000)
      assert.deepEqual(await printOfFolder(a), there, 'nothing is written')
      await program.choose(a)
      assert.equal(program.db.status.libraryId, library)
      assert.deepEqual(await program.texts(), ['wartet noch'])
      assert.deepEqual(await program.libraries(), [library])
      await program.sent()
      assert.deepEqual((await inFolder(a)).texts, ['wartet noch'])
    }))

// A folder with something in it stands where the record is to be written: the disk refuses.
const blocked = async (program: Program) => {
  if (await program.record()) await rename(program.recordFile, `${program.recordFile}.before`)
  await mkdir(path.join(program.recordFile, 'in the way'), { recursive: true })
}
const unblocked = async (program: Program, before: boolean) => {
  await rm(program.recordFile, { recursive: true })
  if (before) await rename(`${program.recordFile}.before`, program.recordFile)
}
test('F2 the record cannot be written: the choice before stays in use, and no second library is made', () =>
  withLibrary(async (program, a, libraryA) => {
    const b = await program.folder('B')
    const id = await program.note('A', 'erster Text')
    const offer = await program.offered(b, 'start-or-wait')
    program.save = async () => {
      await program.edit(id, 'zuletzt getippt')
      return true
    }
    program.onStep = async (step) => {
      if (step === 'saved') await blocked(program)
    }
    assert.equal(await within('The choice ends', program.app.choose(offer, 'start')), 'failed')
    program.onStep = null
    program.save = async () => true
    assert.equal(program.relaunched, 1, 'no restart')
    assert.equal(program.resumed, 1, 'the pages take typing again')
    assert.equal(program.db.status.libraryId, libraryA)
    await program.edit(id, 'es geht weiter')
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['es geht weiter'])
    await unblocked(program, true)
    await program.restart()
    assert.equal(program.db.status.libraryId, libraryA)
    const begun = await libraryIn(b)
    assert.match(String(begun), UUID)
    await program.choose(b)
    assert.equal(program.db.status.libraryId, begun, 'the library that was begun, by its marker')
    assert.deepEqual(await program.libraries(), [libraryA, begun!].sort())
    assert.deepEqual(await program.texts(), [])
  }))

test('F2 the first record cannot be written: the next choice opens what was begun', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    const offer = await program.offered(a, 'start-or-wait')
    await blocked(program)
    assert.equal(await within('The choice ends', program.app.choose(offer, 'start')), 'failed')
    assert.equal(program.app.database(), null)
    assert.equal(program.relaunched, 0)
    const begun = await libraryIn(a)
    await unblocked(program, false)
    await program.choose(a)
    assert.equal(program.db.status.libraryId, begun)
    assert.deepEqual(await program.libraries(), [begun])
  }))

test('F2 the marker of a new library cannot be written: the choice before stays in use', () =>
  withLibrary(async (program, a, libraryA) => {
    const b = await program.folder('B')
    const offer = await program.offered(b, 'start-or-wait')
    // A file in the place of the program's folder: the disk refuses to make anything in it.
    await put(partOf(b), 'in the way')
    const result = await within('The choice ends', program.app.choose(offer, 'start'))
    assert.ok(result === 'failed' || result === 'refused', result)
    assert.equal(program.relaunched, 1)
    assert.equal(program.db.status.libraryId, libraryA)
    assert.equal((await program.record())!.root.toLowerCase(), a.toLowerCase())
    await program.note('A', 'es geht weiter')
    await program.sent()
    await rm(partOf(b))
  }))

// --- a last edit that is not saved -----------------------------------------------------------

test('F2 the last edit is not saved: the present library stays, and the begun one is opened later by its marker', () =>
  withLibrary(async (program, a, libraryA) => {
    const b = await program.folder('B')
    const record = await readFile(program.recordFile, 'utf8')
    const offer = await program.offered(b, 'start-or-wait')
    program.save = async () => false
    assert.equal(await program.app.choose(offer, 'start'), 'not-saved')
    assert.equal(await readFile(program.recordFile, 'utf8'), record)
    assert.deepEqual([program.relaunched, program.resumed], [1, 1])
    await program.note('A', 'es geht weiter')
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['es geht weiter'])
    const begun = await libraryIn(b)
    program.save = async () => true
    await program.choose(b, 'open')
    assert.equal(program.db.status.libraryId, begun)
    assert.deepEqual(await program.libraries(), [libraryA, begun!].sort(), 'no second one is made')
  }))

// --- waiting for another computer --------------------------------------------------------------

test('F2 the first choice waits for another computer, over a restart, and only the user opens it', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    const offer = await program.offered(a, 'start-or-wait')
    assert.equal(await within('The choice ends', program.app.choose(offer, 'wait')), 'done')
    const waits = async (what: string, state: string | null) => {
      const status = await program.app.status()
      assert.equal(status.root?.toLowerCase(), a.toLowerCase(), what)
      assert.deepEqual([status.library, program.app.database()], [null, null], what)
      assert.equal(await program.app.mayWrite(), null, `${what}: no service gets its path`)
      if (state) assert.equal(status.state, state, what)
      assert.deepEqual(await program.libraries(), [], what)
    }
    const record = say(await program.record())
    assert.equal(JSON.parse(record).library, null)
    const empty = await printOfFolder(a)
    for (let time = 0; time < 2; time++) {
      await program.again()
      await program.clock.pass(31_000)
      await waits(`start ${time + 1}`, null)
      assert.deepEqual(await printOfFolder(a), empty, 'waiting creates nothing')
    }
    // The drive brings the files, the marker last.
    await put(partOf(a, 'learning/words/2026-12.x.jsonl'), '')
    const early = await program.app.look(true)
    assert.equal(early?.kind === 'refused' && early.state, 'arriving', say(early))
    const library = randomUUID()
    await mark(a, library)
    const there = await printOfFolder(a)
    await program.clock.pass(31_000)
    program.app.request('focus')
    await until('the program says that a whole marker is there', async () => {
      const found = await program.app.look(true)
      return found?.kind === 'open' && found.library === library
    })
    await waits('the marker is there', null)
    assert.equal(say(await program.record()), record, 'the program does not open it by itself')
    assert.deepEqual(await printOfFolder(a), there)
    await program.again()
    await waits('also after a restart', null)
    const found = await program.app.look(true)
    assert.ok(found?.kind === 'open', say(found))
    assert.equal(await within('The choice ends', program.app.choose(found, 'open')), 'done')
    await program.again()
    assert.equal(program.db.status.libraryId, library)
    assert.equal(await libraryIn(a), library)
  }))

test('F2 waiting: a message when files arrive, and one when the marker comes', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    assert.equal(
      await program.app.choose(await program.offered(a, 'start-or-wait'), 'wait'),
      'done'
    )
    await program.again()
    await program.clock.pass(31_000)
    for (const [what, arrive] of [
      ['files', () => put(partOf(a, 'learning/words/2026-12.x.jsonl'), '')],
      ['the marker', () => mark(a, randomUUID())]
    ] as const) {
      await arrive()
      const before = program.messages.length
      await program.clock.pass(31_000)
      await until(`the pages hear of ${what}`, () => program.messages.length > before)
      await breathe(20)
    }
  }))

test('F2 with a library in use "another computer" changes nothing', () =>
  withLibrary(async (program, a, library) => {
    const b = await program.folder('B')
    const [record, there] = [await readFile(program.recordFile, 'utf8'), await printOfFolder(b)]
    await program.app.choose(await program.offered(b, 'start-or-wait'), 'wait')
    assert.equal(await readFile(program.recordFile, 'utf8'), record)
    assert.deepEqual(await printOfFolder(b), there)
    assert.equal(program.relaunched, 1)
    assert.equal(program.db.status.libraryId, library)
    await program.note('A', 'es geht weiter')
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['es geht weiter'])
  }))

test('F2 two answers at once: one is carried out, the other refused', () =>
  withLibrary(async (program, a, libraryA) => {
    const c = await program.folder('C')
    const id = await program.note('A', 'erster Text')
    const offer = await program.offered(c, 'start-or-wait')
    const results = await Promise.all([
      program.app.choose(offer, 'start'),
      program.app.choose(offer, 'start')
    ])
    assert.deepEqual(results.sort(), ['done', 'refused'])
    assert.equal(program.relaunched, 2, 'one restart for each library')
    await program.again()
    assert.equal(program.db.status.libraryId, await libraryIn(c))
    assert.equal((await program.libraries()).length, 2)
    await program.choose(a)
    assert.equal(program.db.status.libraryId, libraryA)
    await program.edit(id, 'zweiter Text')
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['zweiter Text'])
  }))

// --- F3 ----------------------------------------------------------------------------------------

test('F3 a new library begins empty beside the old database, whose id and notes go nowhere', () =>
  withLibrary(async (program, a, library) => {
    assert.deepEqual([await program.pages(), await program.headwords()], [[], []])
    const [old] = await query<{ library_id: string }>(
      path.join(program.userData, 'data', 'library.sqlite'),
      'SELECT library_id FROM library_meta'
    )
    assert.notEqual(library, old.library_id)
    await program.pass('full')
    assert.deepEqual(await inFolder(a), { texts: [], words: [] })
    const [{ notes }] = await query<{ notes: number }>(
      program.databaseOf(library),
      'SELECT count(*) AS notes FROM notes'
    )
    assert.equal(notes, 0)
  }))
