import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { Order } from './folder-app-board'
import { DAY, PART, copyFolder, lineText, put, treeOf } from './folder-support'
import {
  inFolder,
  mark,
  markerOf,
  ownOf,
  partOf,
  printOfFolder,
  query,
  removeMarker,
  removePart,
  rowsOf,
  until,
  withLibrary,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, decision 7 and F1: a pass can take minutes, and the drive can
// put another library under the same path meanwhile. "Before each write and each removal the
// pass asks the marker again whose folder it is. Any answer but the open library ends the pass
// with that state: nothing more is written or removed, and what waits goes on waiting. What this
// pass had read or written before stays, because it was in the own folder." That a library reads
// only there is shown at the end of every test (`finish`), and below by files of another one.
//
// The folder is exchanged while a call of the pass to the disk stands: before it is done, or
// after it is done and before the pass hears of it. What is left is the moment between the last
// look and the write itself, which 1a accepts; no test stops there.

interface Stage {
  readonly program: Program
  readonly a: string
  readonly library: string
  // The folder of the other library, as it lies elsewhere.
  readonly b: string
  // The open note of A.
  readonly note: string
}

// --- what happens to the folder ----------------------------------------------------------

interface Change {
  readonly state: string
  // Returns what undoes it.
  readonly make: (stage: Stage) => Promise<() => Promise<unknown>>
}
const MARKER: Record<string, Change> = {
  'its marker goes': {
    state: 'arriving',
    async make({ a, library }) {
      await removeMarker(a)
      return () => mark(a, library)
    }
  },
  'its marker cannot be opened any more': {
    state: 'unreadable',
    make: async ({ program }) => {
      const free = program.order(['read'], '/vault\\.json$', { code: 'EBUSY' })
      return async () => free()
    }
  }
}
const CHANGES: Record<string, Change> = {
  'another library comes under the path': {
    state: 'other',
    async make({ program, a, b }) {
      const away = path.join(program.directory, 'A is away')
      await program.move(a, away)
      await copyFolder(b, a)
      return async () => {
        await rm(a, { recursive: true })
        await program.move(away, a)
      }
    }
  },
  'all of Lingo Craft/ goes': {
    state: 'none',
    async make({ a, library }) {
      await removePart(a)
      return () => mark(a, library)
    }
  },
  ...MARKER
}
// The same files under the marker of another library: what a removal would meet.
const SAME_FILES: Record<string, Change> = {
  'the marker of another library comes over the same files': {
    state: 'other',
    async make({ a, library }) {
      await mark(a, randomUUID())
      return () => mark(a, library)
    }
  },
  ...MARKER
}

// --- the moments ------------------------------------------------------------------------------

interface Moment {
  readonly stands: readonly [call: Order['calls'][number], file: string, when?: 'before' | 'after']
  readonly changes: Record<string, Change>
  // The pass has nothing to write there: a look before a write would end it before the removal.
  readonly alone?: true
  // What waits in A beside the note that was edited.
  readonly prepare?: (stage: Stage) => Promise<unknown>
  // A word of A that lies in the own folder, from another computer: it is taken in at once or
  // when the folder is there again.
  readonly adds?: string
  // At least so many items have not reached the own folder when it is exchanged.
  readonly unwritten?: number
  // While the pass stands there.
  readonly meanwhile?: (stage: Stage) => Promise<unknown>
  // When the own folder is there again, after its next pass.
  readonly after?: (stage: Stage) => Promise<unknown>
}
// Everything the user has, row by row. What the folder keeps for itself (which files it knows,
// what waits) can go on with the own folder until the pass ends.
const shown = async (file: string) =>
  Object.fromEntries(
    Object.entries(await rowsOf(file)).filter(([table]) => !table.startsWith('folder_'))
  )
// The items that wait for the folder, each as its line or its file begins.
const waitingIn = async (file: string, library: string) =>
  (await query<{ item: string }>(file, 'SELECT item FROM folder_rows WHERE waiting=1')).map(
    ({ item }) => {
      const { v, ...fields } = JSON.parse(item)
      return JSON.stringify({ v, library, ...fields }).slice(0, -1)
    }
  )
const ANOTHER = '00000000-0000-4000-a000-0000000000c2'
// A word of A that another computer wrote down.
const foreign = ({ program, a, library }: Stage, headword: string) => {
  const entryId = '00000000-0000-4000-a000-0000000000c3'
  const time = program.clock.now().toISOString()
  const line = (kind: string, id: string, data: Record<string, unknown>) =>
    `${lineText({ library: library, kind, id, change: randomUUID(), time, data })}\n`
  return put(
    ownOf(a, library, `learning/words/2026-12.${ANOTHER}.jsonl`),
    line('language-entry', entryId, {
      language: 'ja',
      headword,
      reading: headword,
      source: null,
      createdAt: time
    }) + line('entry-save', '00000000-0000-4000-a000-0000000000c4', { entryId, savedAt: time })
  )
}
const TEMPORARY = `.~${ANOTHER}.json.${randomUUID()}.tmp`

const MOMENTS: Record<string, Moment> = {
  'before the names of the notes are read': {
    stands: ['list', `/${PART}/(.+/)?notes$`],
    changes: CHANGES
  },
  'between two files, after the notes and before the records': {
    stands: ['list', `/${PART}/learning/words$`],
    changes: CHANGES
  },
  'while a file is read': {
    stands: ['read', `/learning/words/2026-12.${ANOTHER}`],
    changes: SAME_FILES,
    prepare: (stage) => foreign(stage, '杏'),
    adds: '杏'
  },
  'after the last name was read, before the first write': {
    stands: ['list', '/learning/words$', 'after'],
    changes: CHANGES
  },
  'between two logs': {
    stands: ['append', '/learning/words/', 'after'],
    changes: CHANGES,
    // One change waits in this month, and all others in the next one.
    async prepare({ program }) {
      await program.word('柿')
      program.clock.tick(31 * DAY)
    },
    unwritten: 1,
    async meanwhile({ program, library }) {
      const months = await query<{ month: string }>(
        program.databaseOf(library),
        `SELECT DISTINCT substr(json_extract(item,'$.time'),1,7) month FROM folder_rows
         WHERE waiting=1 AND kind<>'note-file' ORDER BY month`
      )
      assert.deepEqual(
        months.map(({ month }) => month),
        ['2026-12', '2027-01'],
        'both logs have something to get'
      )
    }
  },
  'between a log and the text of a note': {
    stands: ['append', '/learning/words/', 'after'],
    changes: CHANGES
  },
  'between the texts of two notes': {
    stands: ['replace', '/notes/', 'after'],
    changes: CHANGES,
    prepare: ({ program }) => program.note('A 2', 'das Zweite von A')
  },
  'before the file of a deleted note is removed': {
    stands: ['append', '/notes/index/', 'after'],
    changes: SAME_FILES,
    alone: true,
    async prepare({ program, a, library }) {
      const id = await program.note('weg', 'wird endgültig gelöscht')
      await program.sent()
      await program.purge(id)
      assert.ok(existsSync(ownOf(a, library, `notes/${id}`)), 'its file lies in the own folder')
    }
  },
  'before an old temporary file is removed': {
    stands: ['list', '/learning/words$', 'after'],
    changes: SAME_FILES,
    alone: true,
    prepare: ({ program, a, library, note }) =>
      put(
        ownOf(a, library, `notes/${note}/${TEMPORARY}`),
        'half a text',
        new Date(program.board.time - 3 * DAY)
      ),
    after: async ({ a, library, note }) =>
      assert.equal(existsSync(ownOf(a, library, `notes/${note}/${TEMPORARY}`)), false)
  }
}

for (const [moment, given] of Object.entries(MOMENTS))
  for (const [change, { state, make }] of Object.entries(given.changes))
    test(`F1 ${change} in the middle of a pass, ${moment}: it ends, takes nothing in and writes nothing more`, () =>
      withLibrary(async (program, a, library) => {
        const note = await program.note('A', 'das Eigene von A')
        await program.word('桜')
        await program.sent()
        const b = await program.folder('B')
        await program.choose(b, 'start')
        await program.note('B', 'das Eigene von B')
        await program.word('梅')
        await program.sent()
        await program.choose(a)
        await program.sent()
        const stage: Stage = { program, a, library, b, note }
        const there = await printOfFolder(b)

        await given.prepare?.(stage)
        if (!given.alone) {
          await program.edit(note, 'A wartet')
          await program.word('桃')
        }
        const mine = [await program.texts(), await program.headwords()]
        const file = program.databaseOf(library)
        const rows = await shown(file)
        const waited = await waitingIn(file, library)
        const [call, pattern, when = 'before'] = given.stands
        const go = program.order([call], pattern, 'hold', when)
        const seen = program.events(call, pattern, when)
        const messages = program.messages.length
        const writes = () => program.events('append', '/(?:learning/words|notes/index)/')
        const written = writes()
        program.app.request('focus')
        await until(`the pass comes to "${moment}"`, () => {
          return program.events(call, pattern, when) > seen
        })
        await given.meanwhile?.(stage)
        const lies = [...(await treeOf(partOf(a))).values()].map(({ bytes }) => bytes.toString())
        const unwritten = waited.filter((item) => !lies.some((text) => text.includes(item)))
        assert.ok(unwritten.length >= (given.unwritten ?? 0), 'something has not been written yet')
        const back = await make(stage)
        const found = await printOfFolder(a)
        go()
        await until('the pass ends', async () => {
          return program.messages.length > messages && !(await program.app.status()).running
        })

        const all = [mine[0], [...mine[1], ...(given.adds ? [given.adds] : [])].sort()]
        const early = !!given.adds && (await program.headwords()).includes(given.adds)
        assert.deepEqual(
          [await program.texts(), await program.headwords()],
          early ? all : mine,
          'nothing of it comes into the open library'
        )
        assert.ok(writes() - written <= 1, 'no second log is begun')
        assert.deepEqual(
          await printOfFolder(a),
          found,
          'nothing is written into this folder or removed from it'
        )
        const { status, notes, other, copies } = program.messages[messages]
        assert.equal(status.state, state, 'the pass says what it found')
        assert.equal(status.failed, false)
        if (!given.alone) {
          assert.ok(typeof status.waiting === 'number')
          assert.ok(status.waiting > 0, 'and what waits goes on waiting')
        }
        assert.deepEqual([notes, other, copies], [[], early, []])
        if (!early) assert.deepEqual(await shown(file), rows, 'the library is as it was')
        // One by one, before the own folder is back: a full reading of it would mark them again.
        const waits = new Set(await waitingIn(file, library))
        assert.deepEqual(
          unwritten.filter((item) => !waits.has(item)),
          [],
          'what did not reach the own folder still waits'
        )

        // The own folder is there again.
        await back()
        await program.sent()
        await given.after?.(stage)
        const { texts, words } = await inFolder(a)
        assert.deepEqual([texts, words], all, 'everything of A comes into it')
        assert.deepEqual(await program.headwords(), all[1])
        assert.ok(existsSync(markerOf(a)))
        assert.deepEqual(await printOfFolder(b), there, 'and B is as it was')
      }))
