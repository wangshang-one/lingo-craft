import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rm, stat, truncate } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { CREATION, type Creation } from './folder-app-board'
import { copyFolder, put } from './folder-support'
import {
  UUID,
  digestOf,
  inFolder,
  killedAt,
  libraryIn,
  mark,
  printOfFolder,
  query,
  withLibrary,
  withProgram,
  withTemp,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, decision 2 and F2: a creation of the database that ended before
// its first commit is made again at the next start, and nothing else is ever taken for one. The
// program is killed for real, in a process of its own, between two statements of the real SQLite.

const metaOf = (file: string) =>
  query<{ library_id: string; created_at: string }>(
    file,
    'SELECT library_id,created_at FROM library_meta'
  )
async function killedWhileCreating(program: Program, folder: string, stopAt: Creation) {
  await killedAt({
    do: 'change',
    userData: program.userData,
    time: program.board.time,
    folder,
    answer: 'start',
    stopAt
  })
  const library = await libraryIn(folder)
  assert.match(String(library), UUID, 'the library was begun')
  return library!
}
async function goesOn(program: Program, folder: string, library: string) {
  assert.ok(program.app.database(), 'the next start opens the library that was begun')
  assert.equal(program.db.status.libraryId, library)
  assert.equal(await libraryIn(folder), library)
  await program.note('A', 'erste Notiz')
  await program.word('桜')
  await program.sent()
  assert.deepEqual(await inFolder(folder), { texts: ['erste Notiz'], words: ['桜'] })
  await program.restart()
  assert.deepEqual(await program.texts(), ['erste Notiz'], 'and it is kept')
}

const POINTS: Record<Creation, string> = {
  made: 'when its file is there',
  headed: 'when the file has its head',
  uncommitted: 'when everything is made and not committed',
  committed: 'when it is committed and lies in the log beside the file only'
}
for (const point of CREATION) {
  test(`F2 the first library: its creation ends ${POINTS[point]}; the next start has it`, () =>
    withProgram(async (program) => {
      const a = await program.folder('A')
      const library = await killedWhileCreating(program, a, point)
      const data = path.join(program.userData, 'data')
      const files = (await readdir(data, { recursive: true })).filter((relative) =>
        relative.endsWith(path.join(library, 'library.sqlite'))
      )
      assert.equal(files.length, 1, 'the child left exactly one database for this library')
      const file = path.join(data, files[0])
      const { size } = await stat(file)
      assert.ok(size <= 4096, `the file itself has no table yet: ${size} bytes`)
      const [made] = point === 'committed' ? await metaOf(file) : []
      await program.start()
      await goesOn(program, a, library)
      assert.equal(program.databaseOf(library), file)
      assert.deepEqual(await program.libraries(), [library], 'and there is no other')
      if (made) assert.deepEqual(await metaOf(file), [made], 'what is committed is not made again')
    }))

  test(`F2 a further library: its creation ends ${POINTS[point]}; the next start has it, and the one before`, () =>
    withLibrary(async (program, a, libraryA) => {
      await program.note('A', 'das Eigene von A')
      await program.sent()
      await program.close()
      const b = await program.folder('B')
      const library = await killedWhileCreating(program, b, point)
      await program.start()
      await goesOn(program, b, library)
      assert.deepEqual(await program.libraries(), [library, libraryA].sort())
      await program.choose(a)
      assert.equal(program.db.status.libraryId, libraryA)
      assert.deepEqual(await program.texts(), ['das Eigene von A'])
    }))
}

// --- what is not an interrupted creation ------------------------------------------------------------

// A state of a real database while it is open, so that its log lies beside it.
async function snapshotOf(file: string, make: (db: DatabaseSync) => void, wal = true) {
  await withTemp(async (directory) => {
    const from = path.join(directory, 'made.sqlite')
    const db = new DatabaseSync(from)
    try {
      if (wal) db.exec('PRAGMA journal_mode=WAL')
      make(db)
      await mkdir(path.dirname(file), { recursive: true })
      await copyFile(from, file)
      if (wal) await copyFile(`${from}-wal`, `${file}-wal`)
    } finally {
      db.close()
    }
  })
}
const table = (db: DatabaseSync) =>
  db.exec("CREATE TABLE mine (text TEXT); INSERT INTO mine VALUES ('of an unknown program')")
const FOREIGN: Record<string, (file: string) => Promise<unknown>> = {
  'a file that is no database': (file) => put(file, 'not a database '.repeat(400)),
  'a file of a few bytes': (file) => put(file, 'SQL'),
  'the database of another program': (file) => snapshotOf(file, table, false),
  'the database of another program that lies in the log beside the file only': (file) =>
    snapshotOf(file, table),
  'an empty database with the mark of another program': (file) =>
    snapshotOf(file, (db) => db.exec('PRAGMA application_id = 7'), false),
  'an empty database with a number of its own': (file) =>
    snapshotOf(file, (db) => db.exec('PRAGMA user_version = 3'), false),
  'a database with the mark of this program and without an id': (file) =>
    snapshotOf(
      file,
      (db) => {
        table(db)
        db.exec(`PRAGMA application_id = ${0x4c435246}; PRAGMA user_version = 18`)
      },
      false
    ),
  // The state cannot be made by a kill. The files are those of a real database, and only the
  // length of the first is changed, as a drive or a copy that ended halfway leaves it.
  'a file with no byte whose log beside it is committed': async (file) => {
    await snapshotOf(file, table)
    await truncate(file, 0)
  },
  'a file with no byte beside the committed log of a library': async (file) => {
    await ownInLog(file, path.basename(path.dirname(file)))
    await truncate(file, 0)
  },
  // The main file itself is gone (decision 1): what was committed is in the log only.
  'the committed log of another program whose main file is gone': async (file) => {
    await snapshotOf(file, table)
    await rm(file)
  },
  'the committed log of a library whose main file is gone': async (file) => {
    await ownInLog(file, path.basename(path.dirname(file)))
    await rm(file)
  }
}
async function ownInLog(file: string, library: string) {
  await snapshotOf(file, (db) => {
    db.exec(`CREATE TABLE library_meta (singleton INTEGER, library_id TEXT, created_at TEXT);
             CREATE TABLE folder_state (root TEXT);
             INSERT INTO folder_state VALUES (NULL);
             PRAGMA application_id = ${0x4c435246}; PRAGMA user_version = 18`)
    db.prepare('INSERT INTO library_meta VALUES (1,?,?)').run(library, '2026-12-01T00:00:00.000Z')
  })
}
// The file and its log, byte for byte; the third file of SQLite is only its own notice.
const bytesOf = async (file: string) =>
  Promise.all(['', '-wal', '-journal'].map((end) => digestOf(file + end)))

for (const [what, plant] of Object.entries(FOREIGN)) {
  test(`F2 ${what} under the name of the library stays byte for byte, and nothing is made there`, () =>
    withLibrary(async (program, a) => {
      await program.close()
      const library = randomUUID()
      const b = await program.folder('B')
      await mark(b, library)
      const file = program.databaseOf(library)
      await plant(file)
      const [bytes, there] = [await bytesOf(file), await printOfFolder(b)]
      await put(program.recordFile, JSON.stringify({ format: 2, former: [], root: b, library }))
      const errors = console.error
      console.error = () => undefined
      try {
        for (let round = 0; round < 2; round++) {
          await program.start()
          assert.deepEqual(await bytesOf(file), bytes, 'the file and its log stay as they are')
          assert.equal(program.app.database(), null, 'it is not opened as a library')
          assert.equal((await program.app.status()).failed, true, 'and the program says so')
          assert.deepEqual(await printOfFolder(b), there)
        }
      } finally {
        console.error = errors
      }
      // The user can go back to the library that is whole.
      await program.choose(a)
    }))

  test(`F2 ${what} among the libraries stays byte for byte when a folder is looked at`, () =>
    withLibrary(async (program) => {
      const file = program.databaseOf(randomUUID())
      await plant(file)
      const bytes = await bytesOf(file)
      const c = await program.folder('C')
      const offer = await program.look(c)
      assert.deepEqual(await bytesOf(file), bytes, 'the file and its log stay as they are')
      assert.equal(offer?.kind === 'refused' && offer.state, 'unclear')
    }))
}

test('F2 a library whose notes lie in the log beside the file only is opened with them', () =>
  withLibrary(async (program, a, library) => {
    // The files as they lie there while the program runs, put in place of a clean end.
    const file = program.databaseOf(library)
    await program.note('A', 'nur im Protokoll')
    await withTemp(async (directory) => {
      const away = path.join(directory, 'as killed')
      await copyFolder(path.dirname(file), away)
      await program.close()
      await rm(path.dirname(file), { recursive: true })
      await copyFolder(away, path.dirname(file))
    })
    await program.open()
    assert.deepEqual(await program.texts(), ['nur im Protokoll'])
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['nur im Protokoll'])
  }))

// "Is it gone while a log of SQLite (`-wal`) with content lies there, the program does not open
// it, says so, and begins no new one beside the log" (decision 1).
for (const [left, point] of [
  ['that was ended right after its creation', 'committed'],
  ['that was ended with notes in its log', null]
] as const)
  test(`F2 the main file of a program ${left} is gone: its log stays, and no database is begun`, () =>
    withLibrary(async (program, a, libraryA) => {
      let [folder, library] = [a, libraryA]
      if (point) {
        await program.close()
        folder = await program.folder('B')
        library = await killedWhileCreating(program, folder, point)
      } else {
        const directory = path.dirname(program.databaseOf(libraryA))
        await program.note('A', 'nur im Protokoll')
        await withTemp(async (temporary) => {
          await copyFolder(directory, path.join(temporary, 'as killed'))
          await program.close()
          await rm(directory, { recursive: true })
          await copyFolder(path.join(temporary, 'as killed'), directory)
        })
      }
      const file = program.databaseOf(library)
      assert.ok((await stat(`${file}-wal`)).size > 0, 'the log has content')
      await rm(file)
      const [bytes, there] = [await bytesOf(file), await printOfFolder(folder)]
      const errors = console.error
      console.error = () => undefined
      try {
        for (let round = 0; round < 2; round++) {
          await program.start()
          assert.deepEqual(await bytesOf(file), bytes, 'no main file is made, the log is untouched')
          assert.equal(program.app.database(), null, 'nothing is opened')
          assert.equal((await program.app.status()).failed, true, 'and the program says so')
          assert.deepEqual(await printOfFolder(folder), there)
        }
      } finally {
        console.error = errors
      }
    }))

for (const [log, plant] of [
  ['no log', async () => undefined],
  ['a log without a byte', (file: string) => put(`${file}-wal`, '')]
] as const)
  test(`F2 no main file and ${log}: the library that was begun is made as before`, () =>
    withLibrary(async (program) => {
      await program.close()
      const library = randomUUID()
      const b = await program.folder('B')
      await mark(b, library)
      await plant(program.databaseOf(library))
      await put(program.recordFile, JSON.stringify({ format: 2, former: [], root: b, library }))
      await program.start()
      await goesOn(program, b, library)
    }))
