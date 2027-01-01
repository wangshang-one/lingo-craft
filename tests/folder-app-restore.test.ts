import { png, whole } from './image-fixtures'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { hash, prepareFile, restoreCopy } from '../src/main/attachments/files'
import { PNG } from './folder-app-images'
import { oldCopy } from './old-image-copy'
import { attachmentOperations } from '../src/main/database/attachments'
import {
  lineText,
  noteFileText,
  bodyOf,
  printOf,
  put,
  readPart,
  settle,
  textOf,
  treeOf,
  withWorld,
  type Computer,
  type Tree
} from './folder-support'
import { Program, killedAt, ownOf, say, withLibrary, withTemp } from './folder-app-support'
import { dictionariesOf } from './folder-app-dictionaries'
import { quietly, type Moments } from './dictionary-support'

// One folder (0136), package 1b, F7: a complete copy put back is the library of before on a new
// computer. It never comes to the name that the program opens before it has its new id.

interface Copy {
  readonly a: Computer
  readonly directory: string // the complete copy
  readonly home: string // for what a test makes
  readonly computer: string // the id of the computer that made it
  readonly image: string
  readonly notes: { readonly open: string; readonly deleted: string; readonly held: string }
}
// A computer with every kind of thing that lies in its database alone, and its complete copy.
async function withCopy(run: (copy: Copy) => Promise<void>): Promise<void> {
  await withWorld(async (world) => {
    const a = await world.computer('A')
    const open = a.createNote('offen', 'gesendet')
    const deleted = a.createNote('weg', 'endgültig gelöscht')
    a.saveWord('桜')
    await settle(a)
    a.purgeNote(deleted)
    // Held for a newer program: a record and a note.
    const held = world.newId()
    const [time, change, word] = [world.iso(), world.newId(), world.newId()]
    await put(
      a.part('learning/words/2026-12.newer.jsonl'),
      `${lineText({ library: a.libraryId, kind: 'language-entry', id: word, format: 99, change, time, data: { x: 1 } })}\n`
    )
    await put(
      a.part(`notes/${held}/${world.newId()}.json`),
      noteFileText({
        library: a.libraryId,
        id: held,
        format: 99,
        counts: { [world.newId()]: 1 },
        savedAt: time,
        title: 'neuer',
        body: bodyOf('neuer')
      })
    )
    await a.pass()
    // Not in the folder yet.
    a.editNote(open, 'wartet')
    a.createNote('neu', 'wartet auch')
    a.saveWord('梅')
    const root = path.join(world.directory, 'attachments')
    const asset = await prepareFile({
      root,
      requestId: randomUUID(),
      assetId: randomUUID(),
      bytes: PNG
    })
    attachmentOperations(a.engine).register(asset)

    // "While committed changes still lay in the log of SQLite."
    assert.ok(statSync(`${a.databaseFile}-wal`).size > 0, 'the log of the database holds changes')
    const directory = path.join(world.directory, 'copy')
    const backup = path.join(world.directory, 'backups')
    await mkdir(backup, { recursive: true })
    await oldCopy(await a.engine.backup(backup, 1), directory, a.libraryId, a.deviceId, [asset])
    await put(path.join(directory, 'objects', asset.revision), PNG)
    const notes = { open, deleted, held }
    const { directory: home } = world
    await run({ a, directory, home, computer: a.id, image: asset.revision, notes })
  })
}

const nameIn = (destination: string, library: string) =>
  path.join(destination, 'data', 'vaults', library, 'library.sqlite')
// Reads one file by itself: what lies in a log beside it does not count.
async function alone<T>(file: string, read: (db: DatabaseSync) => T): Promise<T> {
  return withTemp(async (directory) => {
    assert.ok(existsSync(file), `the expected database was not published: ${file}`)
    const copy = path.join(directory, 'alone.sqlite')
    await copyFile(file, copy)
    const db = new DatabaseSync(copy)
    try {
      return read(db)
    } finally {
      db.close()
    }
  })
}
const computerIn = (file: string) =>
  alone(file, (db) => String(db.prepare('SELECT computer FROM folder_state').get()!.computer))
// Every table but the two that a new computer changes, and the last time it knows.
const contentOf = (file: string) =>
  alone(file, (db) => {
    const names = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name))
      .filter((name) => !['folder_state', 'folder_keys'].includes(name))
      .sort()
    const { last } = db.prepare('SELECT last FROM folder_state').get()!
    return JSON.parse(
      say([last, names.map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()])])
    ) as unknown
  })

for (const stopAt of ['copied', 'verified', 'new-computer', 'closed', 'published'])
  test(`F7 putting a copy back ends at "${stopAt}": never the old id under the name that is opened`, () =>
    withCopy(async ({ a, directory, home, computer }) => {
      const before = printOf(await treeOf(directory))
      const destination = path.join(home, 'new profile')
      await killedAt({ do: 'restore', directory, destination, stopAt })
      const files = [...(await treeOf(destination)).keys()]
      const opened = files.filter((file) => path.posix.basename(file) === 'library.sqlite')
      if (stopAt === 'published') {
        assert.deepEqual(opened, [`data/vaults/${a.libraryId}/library.sqlite`])
        const file = nameIn(destination, a.libraryId)
        assert.notEqual(await computerIn(file), computer, 'the file by itself has the new id')
        assert.deepEqual(
          await contentOf(file),
          await contentOf(path.join(directory, 'library.sqlite')),
          'and all that the copy had'
        )
      } else assert.deepEqual(opened, [], 'nothing lies under the name that the program opens')
      if (stopAt === 'closed') {
        // The new id comes before the name: the closed file that waits for its name has it.
        const databases: string[] = []
        for (const file of files) {
          const bytes = await readFile(path.join(destination, file))
          if (bytes.subarray(0, 15).toString() === 'SQLite format 3') databases.push(file)
        }
        assert.equal(databases.length, 1, `one database: ${say(files)}`)
        const waiting = await computerIn(path.join(destination, databases[0]))
        assert.notEqual(waiting, computer, 'the file that waits for its name has the new id')
      }
      assert.deepEqual(printOf(await treeOf(directory)), before, 'the copy is as it was')
      // From the same copy it can be done again, into an empty folder.
      const next = path.join(home, 'next profile')
      assert.equal(await restoreCopy(directory, next), a.libraryId)
      assert.notEqual(await computerIn(nameIn(next, a.libraryId)), computer)
    }))

test('F7 the steps come in their order, and the name only at the last', () =>
  withCopy(async ({ a, directory, home }) => {
    const destination = path.join(home, 'new profile')
    const file = nameIn(destination, a.libraryId)
    const steps: [string, boolean][] = []
    await restoreCopy(directory, destination, async (at: string) => {
      steps.push([at, existsSync(file)])
    })
    assert.deepEqual(steps, [
      ['copied', false],
      ['verified', false],
      ['new-computer', false],
      ['closed', false],
      ['published', true]
    ])
  }))

test('F7 each copy put back is another computer, with what waits, what is held and what is deleted', () =>
  withCopy(async ({ a, directory, home, computer, image, notes }) => {
    const ids = [computer]
    for (const name of ['first', 'second']) {
      const destination = path.join(home, name)
      assert.equal(await restoreCopy(directory, destination), a.libraryId)
      const file = nameIn(destination, a.libraryId)
      assert.equal(
        existsSync(path.join(destination, 'data', 'libraries')),
        false,
        'restore never publishes to the old database directory'
      )
      assert.ok(existsSync(file), 'the restored database lies under data/vaults')
      ids.push(await computerIn(file))
      assert.deepEqual(
        await contentOf(file),
        await contentOf(path.join(directory, 'library.sqlite'))
      )
      const [waiting, newer, purged] = await alone(file, (db) =>
        [
          'SELECT count(*) AS n FROM folder_rows WHERE waiting=1',
          'SELECT count(*) AS n FROM folder_newer',
          "SELECT count(*) AS n FROM folder_rows WHERE kind='note-deletion'"
        ].map((sql) => Number(db.prepare(sql).get()!.n))
      )
      assert.ok(waiting >= 4, `two notes, a word and the deletion wait (${waiting})`)
      assert.deepEqual([newer, purged], [2, 1])
      const objects = path.join(destination, 'data', 'attachments', a.libraryId, 'objects')
      const [picture] = [...(await treeOf(objects))].filter(
        ([at]) => path.basename(at).split('.')[0] === image
      )
      assert.ok(picture)
      await whole(path.join(objects, picture[0]), PNG)
    }
    assert.equal(new Set(ids).size, 3, 'three computers, three ids')

    // Used by the program: choosing the folder finds this database.
    const old = await readPart(a.root)
    const keys = old.notes
      .filter(({ id }) => id === notes.open)
      .flatMap((n) => Object.keys(n.counts))
    a.close()
    const program = new Program(home, path.join(home, 'first'))
    program.clock.tick(3_600_000)
    try {
      await program.start()
      await program.choose(a.root)
      assert.equal(program.db.status.libraryId, a.libraryId)
      const restored = nameIn(program.userData, a.libraryId)
      assert.equal(path.relative(restored, program.db.status.file), '')
      const opened = program.board
        .events()
        .filter(({ when, what }) => when === 'opened' && what === 'thread')
      assert.ok(opened.length > 0)
      for (const { file } of opened)
        assert.equal(path.relative(restored, file), '', 'the worker opens only the restored vault')
      assert.deepEqual(await program.texts(), ['wartet', 'wartet auch'])
      assert.deepEqual(await program.headwords(), ['桜', '梅'].sort())
      assert.equal((await program.app.status()).held, 2)
      await program.edit(notes.open, 'nach dem Zurückholen')
      await program.sent()
      const now = await readPart(a.root)
      const file = now.notes.find(({ body }) => textOf(body) === 'nach dem Zurückholen')
      assert.ok(file, 'the edit is in the folder')
      assert.ok(
        Object.keys(file.counts).some((key) => !keys.includes(key)),
        'and it begins a line of edits of its own'
      )
      assert.ok(!old.notes.some(({ name }) => name === file.name), 'in a file of its own')
      assert.ok(
        now.lines.some((line) => line.kind === 'note-deletion' && line.id === notes.deleted),
        'the deletion that waited is sent'
      )
      await program.close()
    } finally {
      await program.clean()
    }
  }))

test('F7 a copy goes only into an empty folder; nothing there is laid over', () =>
  withCopy(async ({ a, directory, home }) => {
    for (const file of [
      `data/vaults/${a.libraryId}/library.sqlite`,
      `data/libraries/${a.libraryId}/library.sqlite`,
      `data/attachments/${a.libraryId}/objects/x`,
      'data/library.sqlite',
      'notes.txt'
    ]) {
      const destination = path.join(home, randomUUID())
      await put(path.join(destination, file), 'here before')
      const before = printOf(await treeOf(destination), true)
      await assert.rejects(restoreCopy(directory, destination), file)
      assert.deepEqual(printOf(await treeOf(destination), true), before, file)
    }
    // A folder that is there and empty is right.
    const empty = path.join(home, 'empty')
    await mkdir(empty)
    assert.equal(await restoreCopy(directory, empty), a.libraryId)
  }))

test('F7 a damaged copy comes to no name', () =>
  withCopy(async ({ directory, home }) => {
    const file = path.join(directory, 'library.sqlite')
    const bytes = await readFile(file)
    bytes[bytes.length - 100] ^= 0xff
    await writeFile(file, bytes)
    const destination = path.join(home, 'new profile')
    await assert.rejects(restoreCopy(directory, destination))
    const names = [...(await treeOf(destination)).keys()]
    assert.deepEqual(
      names.filter((name) => path.posix.basename(name) === 'library.sqlite'),
      []
    )
  }))

// --- a dictionary that was being imported or deleted for good when the copy was made ---------------

// "An import or a deletion for good of a dictionary that was under way in it ends without a touch
// of any file or record, before it comes to the name that the program opens." The old computer goes
// on after the copy; what it did then is in the folder, and its record may come later.
type Dictionaries = Awaited<ReturnType<typeof dictionariesOf>>
interface UnderWay {
  // Brings the dictionary to where the copy is made, and what the old computer does after it.
  // Returns the id of the dictionary.
  run(
    program: Program,
    copy: () => Promise<void>,
    open: (moments: Moments) => Promise<Dictionaries>
  ): Promise<string>
  readonly task: 'dictionary.import' | 'dictionary.purge'
  // Whether the dictionary is used in the end.
  readonly used: boolean
  // How many of its files the old computer left in the folder.
  readonly files: number
}
const inTrash = async (program: Program, { service, import: load }: Dictionaries) => {
  const id = await load()
  await program.sent()
  assert.deepEqual(await service.change({ kind: 'trash', id }), { ok: true })
  await program.sent()
  return id
}
const UNDER_WAY: Record<string, UnderWay> = {
  'an import that had copied its files and had no record yet': {
    async run(_, copy, open) {
      const { import: load } = await open({
        before: async (command) => {
          if (command === 'dictionaries.register') await copy()
        }
      })
      return load()
    },
    task: 'dictionary.import',
    used: true,
    files: 2
  },
  'a deletion for good before its mark, which failed then, and the dictionary was taken out of the trash':
    {
      async run(program, copy, open) {
        const old = await open({
          before: async (command) => {
            if (command !== 'dictionaries.purge') return
            await copy()
            throw new Error('The deletion fails (test)')
          }
        })
        const id = await inTrash(program, old)
        assert.equal((await quietly(() => old.service.purge(id))).ok, false)
        assert.deepEqual(await old.service.change({ kind: 'restore', id }), { ok: true })
        return id
      },
      task: 'dictionary.purge',
      used: true,
      files: 2
    },
  'a deletion for good after its mark, and the old computer ended there': {
    async run(program, copy, open) {
      const old: Dictionaries = await open({
        after: async (command) => {
          if (command !== 'dictionaries.purge') return
          await copy()
          old.end()
        }
      })
      const id = await inTrash(program, old)
      await quietly(() => old.service.purge(id).catch(() => undefined))
      return id
    },
    task: 'dictionary.purge',
    used: false,
    files: 2
  },
  'a deletion for good after its mark, which the old computer finished': {
    async run(program, copy, open) {
      const old = await open({
        after: async (command) => {
          if (command === 'dictionaries.purge') await copy()
        }
      })
      const id = await inTrash(program, old)
      assert.deepEqual(await old.service.purge(id), { ok: true, filesKept: 0 })
      return id
    },
    task: 'dictionary.purge',
    used: false,
    files: 0
  }
}
for (const [what, { run, task, used, files }] of Object.entries(UNDER_WAY))
  for (const first of ['before', 'after'])
    test(`F7 a copy made during ${what}, is put back ${first} the last record of the old computer has come`, () =>
      withLibrary(async (program, a, library) => {
        let directory = ''
        const records = ownOf(a, library, 'dictionaries/index')
        const made: { records?: Tree } = {}
        const copy = async () => {
          assert.equal(made.records, undefined, 'one copy is made')
          made.records = await treeOf(records)
          const partial = path.join(program.directory, 'snapshots')
          await mkdir(partial, { recursive: true })
          const { file } = await program.db.call('backup', { directory: partial, keep: 1 })
          directory = file
        }
        const id = await run(program, copy, (moments) => dictionariesOf(program, moments))
        const earlier = made.records
        assert.ok(earlier, 'the copy was made')
        await program.sent()
        await program.close()
        // The computer is gone, and with it what was imported from.
        await rm(path.join(program.directory, 'Downloads'), { recursive: true })
        const underWay = (file: string) =>
          alone(file, (db) =>
            db
              .prepare("SELECT kind FROM tasks WHERE state='running'")
              .all()
              .map((row) => String(row.kind))
          )
        assert.deepEqual(await underWay(directory), [task])

        // Wherever they lie in the folder, with their times.
        const stored = async () =>
          Object.fromEntries(
            Object.entries(printOf(await treeOf(a), true)).filter(([file]) =>
              /[/][0-9a-f]{64}[.](mdx|css)$/.test(file)
            )
          )
        const left = await stored()
        assert.equal(Object.keys(left).length, files, 'what the old computer left')
        const later = await treeOf(records)
        assert.notDeepEqual(printOf(later), printOf(earlier), 'it had one more record to send')
        // The files of the old computer; each computer writes files of its own.
        const lay = async (tree: Tree) => {
          for (const [file, { bytes }] of tree) await put(path.join(records, file), bytes)
        }
        if (first === 'before') {
          await rm(records, { recursive: true })
          await lay(earlier)
        }

        const home = path.join(program.directory, 'new computer')
        const next = new Program(home, path.join(home, 'userData'))
        assert.equal(await restoreCopy(directory, next.userData), library)
        const atName = await underWay(next.databaseOf(library))
        next.clock.tick(3_600_000)
        const errors: string[] = []
        // The service of a start goes on with what is under way, as the program does.
        const goesOn = async (when: string, usable: boolean) => {
          const { service, stop } = await dictionariesOf(next)
          const { error } = console
          console.error = (...said: unknown[]) => void errors.push(said.map(String).join(' '))
          try {
            await service.resume()
          } finally {
            console.error = error
          }
          await next.pass()
          assert.deepEqual(await stored(), left, `${when}: its files are untouched`)
          assert.deepEqual(await next.db.call('tasks.unfinished', null), [], `${when}: no task`)
          const found = await service.lookup(['甲'])
          await stop()
          assert.deepEqual(
            found.map((hits) => [hits.id, hits.entries.length]),
            usable ? [[id, 1]] : [],
            `${when}: ${usable ? 'it is looked up' : 'it is not used'}`
          )
          if (!used) {
            const list = await next.db.call('dictionaries.list', null)
            assert.deepEqual(list, [], `${when}: it stays deleted`)
          }
        }
        try {
          await next.start()
          await next.choose(a)
          assert.equal(next.db.status.libraryId, library)
          const known = used && first === 'after'
          await goesOn('at the first start', known)
          await next.restart()
          await goesOn('one more start', known)
          if (first === 'before') {
            await lay(later)
            await next.sent()
            await goesOn('the record has come', used)
            await next.restart()
            await goesOn('one more start after it', used)
          }
          assert.deepEqual(errors, [], 'no error')
          assert.deepEqual(atName, [], 'it had ended before the copy came to its name')
          await next.close()
        } finally {
          await next.clean()
        }
      }))

for (const damage of ['manifest', 'complete', 'database', 'image', 'absent'] as const)
  test('I10 a legacy copy, fault: ' + damage, () =>
    withLibrary(async (p, root, lib) => {
      const bytes = [PNG, png(1), png(2)]
      const assets = []
      const directory = path.join(p.directory, 'legacy')
      for (const picture of bytes) {
        const asset = await prepareFile({
          root: path.join(p.directory, 'source'),
          requestId: randomUUID(),
          assetId: randomUUID(),
          bytes: picture
        })
        await p.db.call('attachments.register', asset)
        assets.push(asset)
        await put(path.join(directory, 'objects', asset.revision), picture)
      }
      await put(path.join(directory, 'objects', hash(png(9))), png(9))
      const { file: snapshot } = await p.db.call('backup', {
        directory: path.join(p.directory, 'library-copies'),
        keep: 1
      })
      const manifest = await oldCopy(snapshot, directory, lib, p.db.status.deviceId, assets)
      const destination = path.join(p.directory, 'other')
      const db = nameIn(destination, lib)
      const source = path.join(directory, 'objects', hash(png(1)))
      if (damage === 'image') await writeFile(source, png(8))
      else if (damage === 'manifest') {
        const file = path.join(directory, 'manifest.json')
        const changed = JSON.stringify({
          ...manifest,
          createdAt: new Date(Date.parse(manifest.createdAt) - 60000).toISOString()
        })
        const complete = JSON.parse(await readFile(path.join(directory, 'complete.json'), 'utf8'))
        assert.equal(complete.manifestDigest, hash(JSON.stringify(manifest)))
        assert.notEqual(hash(changed), complete.manifestDigest)
        await writeFile(file, changed)
      } else if (damage === 'absent') await rm(source)
      else
        await writeFile(
          path.join(directory, damage === 'database' ? 'library.sqlite' : damage + '.json'),
          'damaged'
        )
      const original = printOf(await treeOf(directory))
      if (damage === 'image' || damage === 'absent') {
        assert.equal(await restoreCopy(directory, destination), lib)
        assert.notEqual(await computerIn(db), await computerIn(snapshot))
        const pending = path.join(destination, 'data', 'attachments', lib, 'objects')
        const files = await treeOf(pending)
        assert.equal(files.size, 2)
        for (const data of [PNG, png(2)]) {
          const item = [...files].find(([name]) => name.split('.')[0] === hash(data))
          assert.ok(item)
          assert.equal(hash(item[1].bytes), hash(data))
        }
        const next = new Program(p.directory, destination)
        try {
          await next.start()
          await next.choose(root)
          await next.sent()
          assert.equal((await next.db.call('attachments.list', null)).length, 3)
          for (const data of [PNG, png(2)])
            await whole(ownOf(root, lib, 'images/' + hash(data) + '.png'), data)
          assert.equal(existsSync(ownOf(root, lib, 'images/' + hash(png(1)) + '.png')), false)
          await next.close()
        } finally {
          await next.clean()
        }
      } else {
        await assert.rejects(restoreCopy(directory, destination))
        assert.equal(existsSync(db), false)
      }
      assert.deepEqual(printOf(await treeOf(directory)), original)
    })
  )

test('I10 a database file alone only goes to an empty profile, with a fresh computer id', () =>
  withLibrary(async (p, _, library) => {
    const { file } = await p.db.call('backup', {
      directory: path.join(p.directory, 'manual'),
      keep: 1
    })
    const before = await computerIn(file)
    const ids = new Set([before])
    for (const name of ['new', 'newer']) {
      const target = path.join(p.directory, name)
      assert.equal(await restoreCopy(file, target), library)
      ids.add(await computerIn(nameIn(target, library)))
      const original = printOf(await treeOf(target))
      await assert.rejects(restoreCopy(file, target))
      assert.deepEqual(printOf(await treeOf(target)), original)
    }
    assert.equal(ids.size, 3)
    assert.equal(await computerIn(file), before)
  }))
