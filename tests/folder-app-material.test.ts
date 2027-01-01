import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import type { DatabaseClient } from '../src/main/database'
import { createLibraryService, importIntoFolder, scanLibrary } from '../src/main/modules/library'
import { createReaderBridge } from '../src/main/reader-bridge'
import { createResourcesBridge } from '../src/main/resources-bridge'
import { createDiskFiles } from '../src/main/folder'
import { makeDictionary } from './mdict-fixtures.mjs'
import { quietly, type Moments } from './dictionary-support'
import { DICTIONARIES, dictionariesOf, folderOf, threadHere } from './folder-app-dictionaries'
import { put, treeOf } from './folder-support'
import {
  mark,
  markerOf,
  ownOf,
  printOfFolder,
  query,
  removeMarker,
  say,
  withLibrary,
  withProgram,
  withTemp,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b: what else writes into the folder. F1: each of these asks first
// whose the folder is; one that was exchanged under the same path gets nothing and loses nothing.
// F9: the material leaves out `Lingo Craft/`. The services get the folder through
// `library.current()`, as they do today, and here it is the answer of `mayWrite`.

// --- dictionaries ---------------------------------------------------------------------------

// Another library, whose files or marker come into the folder.
const OTHER = randomUUID()
const HALF = `dictionaries/${randomUUID()}/.half.part`
// Another library lies under the path now. It has the same dictionary, and a copy that another
// computer is just making. Returns what is there.
async function exchanged(root: string) {
  await mark(root, OTHER)
  await put(ownOf(root, OTHER, HALF), 'half a copy')
  return printOfFolder(root)
}

test('F1 dictionaries in the own folder are imported and deleted as before', () =>
  withLibrary(async (program, a) => {
    const { service, import: load, files } = await dictionariesOf(program)
    const id = await load()
    assert.equal((await files(a)).length, 2, 'both files are in the folder')
    assert.deepEqual(await service.change({ kind: 'trash', id }), { ok: true })
    assert.deepEqual(await service.purge(id), { ok: true, filesKept: 0 })
    assert.deepEqual(await files(a), [])
  }))

test('F1 a dictionary is deleted after the folder was exchanged: the other library keeps its files', () =>
  withLibrary(async (program, a, library) => {
    const { service, import: load, files } = await dictionariesOf(program)
    const id = await load()
    await service.change({ kind: 'trash', id })
    const there = await exchanged(a)
    await quietly(() => service.purge(id))
    assert.deepEqual(await printOfFolder(a), there, 'nothing is removed, nothing is written')
    // The own folder is back: the deletion can be carried out.
    await mark(a, library)
    await quietly(() => service.resume())
    await service.purge(id)
    assert.deepEqual(await files(a), [`Lingo Craft/${HALF}`])
  }))

test('F1 a dictionary is imported after the folder was exchanged: nothing is written', () =>
  withLibrary(async (program, a) => {
    const { service, propose } = await dictionariesOf(program)
    const token = await propose()
    const there = await exchanged(a)
    const result = await quietly(() => service.confirmImport(token, ['look.css']))
    assert.equal(result.ok, false)
    assert.deepEqual(await printOfFolder(a), there, 'also the half copy of the other one stays')
  }))

test('F1 the folder is exchanged between two files of an import: no more is written or removed', () =>
  withLibrary(async (program, a) => {
    let there: Record<string, string> | null = null
    const { service, propose } = await dictionariesOf(program, {
      async before(command) {
        if (command === 'tasks.advance' && !there) there = await exchanged(a)
      }
    })
    const result = await quietly(async () => service.confirmImport(await propose(), ['look.css']))
    assert.ok(there, 'the folder was exchanged after the first file')
    assert.equal(result.ok, false)
    assert.deepEqual(await printOfFolder(a), there)
  }))

// Between two files: at the first question after one file is done. A service that asks only once
// for all of them never comes to that moment.
for (const [what, done] of [
  ['an import', 1],
  ['a deletion', 1]
] as const)
  test(`F1 whose the folder is, is asked again before the second file of ${what} of a dictionary`, () =>
    withLibrary(async (program, a) => {
      let there: Record<string, string> | null = null
      let watching = false
      const {
        service,
        propose,
        import: load,
        files
      } = await dictionariesOf(program, {
        async asked() {
          if (watching && !there && (await files(a)).length === done) there = await exchanged(a)
        }
      })
      if (what === 'an import') {
        const token = await propose()
        watching = true
        const result = await quietly(() => service.confirmImport(token, ['look.css']))
        assert.equal(result.ok, false)
      } else {
        const id = await load()
        await service.change({ kind: 'trash', id })
        watching = true
        await quietly(() => service.purge(id))
      }
      assert.ok(there, 'it was asked between the two files')
      assert.deepEqual(await printOfFolder(a), there, 'the other library gets and loses nothing')
    }))

for (const state of ['exchanged', 'without its marker'])
  test(`F1 work on dictionaries goes on at the start with the folder ${state}: nothing is written or removed`, () =>
    withLibrary(async (program, a, library) => {
      // The program ends after the mark of the deletion, before the files.
      const deleting: Awaited<ReturnType<typeof dictionariesOf>> = await dictionariesOf(program, {
        after: (command) => void (command === 'dictionaries.purge' && deleting.end())
      })
      const id = await deleting.import()
      await deleting.service.change({ kind: 'trash', id })
      await quietly(() => deleting.service.purge(id).catch(() => undefined))
      // And once more, just after an import was begun.
      const importing: typeof deleting = await dictionariesOf(program, {
        after: (command) => void (command === 'tasks.begin' && importing.end())
      })
      const token = await importing.propose()
      await quietly(() => importing.service.confirmImport(token, []).catch(() => undefined))
      const waiting = (await program.db.call('tasks.unfinished', null)).map((task) => task.kind)
      assert.deepEqual(waiting.sort(), ['dictionary.import', 'dictionary.purge'], 'both wait')
      await program.sent()
      if (state === 'exchanged') await exchanged(a)
      else await removeMarker(a)
      const there = await printOfFolder(a)
      await program.restart()
      const { service, files } = await dictionariesOf(program)
      await quietly(() => service.resume())
      assert.deepEqual(await printOfFolder(a), there)
      // With the own folder the deletion goes on, at this start or a later one.
      await mark(a, library)
      await quietly(() => service.resume())
      assert.ok(!(await files(a)).some((file) => file.endsWith('.css')), 'the deletion is finished')
    }))

// --- the same dictionary in two libraries --------------------------------------------------------------

// Decision 13: "no look at the marker shows that those of another library are arriving". The files
// of B are there before its marker, and an old program left the same ones in `.lingo-craft/`: what
// A removes under the same digests is only its own.
async function sameInBoth(program: Program, a: string, library: string, moments?: Moments) {
  const given = await dictionariesOf(program, moments)
  const downloads = path.join(program.directory, 'Downloads')
  const names: string[] = []
  const theirs = randomUUID()
  for (const source of ['甲.mdx', 'look.css']) {
    const bytes = await readFile(path.join(downloads, source))
    const name = createHash('sha256').update(bytes).digest('hex') + path.extname(source)
    names.push(name)
    for (const place of [
      path.join(a, 'Lingo Craft', OTHER, 'dictionaries', theirs),
      path.join(a, '.lingo-craft/dictionaries')
    ])
      await put(path.join(place, name), bytes)
  }
  await program.guard(a)
  const own = 'Lingo Craft/'
  const print = async (mine: boolean) =>
    Object.fromEntries(
      Object.entries(await printOfFolder(a)).filter(
        ([file]) => file.startsWith(`${own}dictionaries/`) === mine
      )
    )
  const others = await print(false)
  return {
    ...given,
    // Where the files of the dictionary with this id lie, in the folder of A.
    names: (id: string) => names.map((name) => `${own}dictionaries/${id}/${name}`).sort(),
    // The files of the dictionaries of A.
    mine: async () => Object.keys(await print(true)).filter((file) => DICTIONARIES.test(file)),
    async othersAreThere() {
      assert.deepEqual(await print(false), others, 'what is not of A is as it was, byte for byte')
    }
  }
}

test('R5 a dictionary is deleted for good, and another library has the same one: only the own files go', () =>
  withLibrary(async (program, a, library) => {
    const both = await sameInBoth(program, a, library)
    const id = await both.import()
    const before = await both.mine()
    await both.service.change({ kind: 'trash', id })
    assert.deepEqual(await both.service.purge(id), { ok: true, filesKept: 0 })
    await both.othersAreThere()
    assert.deepEqual(
      before.sort(),
      both.names(id),
      'the own ones lay in the folder of this dictionary'
    )
    assert.deepEqual(await both.mine(), [])
  }))

test('R5 a deletion for good that goes on at the start: only the own files go', () =>
  withLibrary(async (program, a, library) => {
    // The program ends after the mark of the deletion, before the files.
    const both: Awaited<ReturnType<typeof sameInBoth>> = await sameInBoth(program, a, library, {
      after: (command) => void (command === 'dictionaries.purge' && both.end())
    })
    const id = await both.import()
    await both.service.change({ kind: 'trash', id })
    await quietly(() => both.service.purge(id).catch(() => undefined))
    const before = await both.mine()
    await program.restart()
    const { service } = await dictionariesOf(program)
    await service.resume()
    assert.deepEqual(await program.db.call('tasks.unfinished', null), [], 'it has gone on')
    await both.othersAreThere()
    assert.deepEqual(before.sort(), both.names(id), 'they were still there')
    assert.deepEqual(await both.mine(), [])
  }))

test('R5 an import that fails after its files were copied takes back only these', () =>
  withLibrary(async (program, a, library) => {
    let copied: string[] | null = null
    const both: Awaited<ReturnType<typeof sameInBoth>> = await sameInBoth(program, a, library, {
      // What it cannot record is refused by the database itself: it certainly has no record.
      async before(command, input) {
        if (command !== 'dictionaries.register') return undefined
        copied = await both.mine()
        return { ...(input as object), files: [] }
      }
    })
    const token = await both.propose()
    const result = await quietly(() => both.service.confirmImport(token, ['look.css']))
    assert.equal(result.ok, false)
    await both.othersAreThere()
    assert.equal(copied!.length, 2, 'it had copied both')
    const id = copied![0].split('/')[2]
    assert.deepEqual(copied!.sort(), both.names(id), 'into a folder of its own in that of A')
    assert.deepEqual(await both.mine(), [], 'and has taken them back')
  }))

test('R5 the old dictionaries in .lingo-craft/ are not used and stay', () =>
  withLibrary(async (program, a, library) => {
    const both = await sameInBoth(program, a, library)
    const id = await both.import()
    const available = async () => {
      const list = await both.service.imported()
      assert.ok(list.ok, say(list))
      return list.dictionaries.map((item) => [item.id, item.available])
    }
    assert.deepEqual(await available(), [[id, true]], 'the counterpart')
    // The own ones have not arrived yet, or are gone; those with the same digest lie elsewhere.
    await rm(ownOf(a, library, 'dictionaries'), { recursive: true, force: true })
    assert.deepEqual(await available(), [[id, false]], 'the files of others are not its own')
    assert.deepEqual(await both.service.lookup(['甲']), [])
    await both.othersAreThere()
  }))

// --- material -----------------------------------------------------------------------------------

function materialOf(
  program: Program,
  sources: string[],
  picking?: () => Promise<unknown>,
  asked?: () => Promise<void>
) {
  return createResourcesBridge({
    library: folderOf(program.app.mayWrite, asked),
    database: Promise.resolve(program.db),
    pickFiles: async () => {
      await picking?.()
      return sources
    },
    importFiles: importIntoFolder
  })
}
const IMPORTED = /^导入的资料\//

test('F1 material is imported into the own folder, and not into one that was exchanged while the user chose', () =>
  withLibrary(async (program, a) => {
    program.allow(IMPORTED)
    const source = path.join(program.directory, 'Downloads', '教科書.pdf')
    await put(source, '%PDF-1.7 from outside')
    const first = await materialOf(program, [source]).importFiles()
    assert.ok(first.ok && first.imported.length === 1, say(first))
    let there: Record<string, string> | null = null
    const second = path.join(program.directory, 'Downloads', '別の本.pdf')
    await put(second, '%PDF-1.7 another one')
    const result = await materialOf(program, [second], async () => {
      there = await exchanged(a)
    }).importFiles()
    assert.ok(there)
    assert.deepEqual(await printOfFolder(a), there, 'the other library gets nothing')
    assert.ok(!result.ok || !result.imported.length, say(result))
    const known = (await program.db.call('resources.list', null)).map((item) => item.relativePath)
    assert.deepEqual(known, ['导入的资料/教科書.pdf'], 'and nothing of it is registered here')
  }))

test('F1 whose the folder is, is asked again before the second file of an import of material', () =>
  withLibrary(async (program, a) => {
    program.allow(IMPORTED)
    const sources = ['一.pdf', '二.pdf'].map((name) =>
      path.join(program.directory, 'Downloads', name)
    )
    for (const source of sources) await put(source, `%PDF-1.7 ${path.basename(source)}`)
    let there: Record<string, string> | null = null
    const bridge = materialOf(program, sources, undefined, async () => {
      const copied = [...(await treeOf(a)).keys()].filter((file) => IMPORTED.test(file))
      if (!there && copied.length === 1) there = await exchanged(a)
    })
    await bridge.importFiles()
    assert.ok(there, 'it was asked between the two files')
    assert.deepEqual(await printOfFolder(a), there, 'the other library gets nothing')
  }))

// V4: "Directly before material is registered, also a file that lay in the folder already, the
// program asks whose folder it is" (decision 12). A chosen file inside the folder is not copied, so
// no copy asks for it. The library is put together as in the main process: the root of the status,
// guarded by `mayWrite`, and a new scan that asks nobody.
for (const moment of ['while the user chooses', 'during the new scan', 'never'] as const)
  test(`F1 a file inside the folder is chosen, and the folder exchanged ${moment}: ${moment === 'never' ? 'it is registered' : 'nothing is registered'}`, () =>
    withLibrary(async (program, a) => {
      let there = await printOfFolder(a)
      let exchanges = 0
      const now = async (at: typeof moment) => {
        if (at !== moment || exchanges++) return
        there = await exchanged(a)
      }
      let chosen = false
      const service = createLibraryService({
        settings: {
          readRoot: async () => (await program.app.status()).root,
          writeRoot: async () => assert.fail('no folder is chosen')
        },
        async scan(root) {
          const found = await scanLibrary(root)
          if (chosen) await now('during the new scan')
          return found
        },
        whose: () => program.app.whose(),
        pickDirectory: async () => null
      })
      const bridge = createResourcesBridge({
        library: {
          current: async () =>
            (await program.app.mayWrite()) ? service.known() : { ok: true as const, library: null },
          known: service.known,
          refresh: () => service.refresh()
        },
        database: Promise.resolve(program.db),
        async pickFiles() {
          chosen = true
          await now('while the user chooses')
          return [path.join(a, '講義.pdf')]
        },
        importFiles: importIntoFolder
      })
      const result = await bridge.importFiles()
      assert.equal(exchanges, moment === 'never' ? 0 : 1)
      assert.deepEqual(await printOfFolder(a), there, 'no copy is made, nothing is written')
      const known = (await program.db.call('resources.list', null)).map((item) => item.relativePath)
      assert.deepEqual(known, moment === 'never' ? ['講義.pdf'] : [])
      if (moment !== 'never')
        assert.ok(!result.ok || !(result.registered || result.imported.length), say(result))
    }))

// Decision 11: what each state of the folder means for the list, for registering and for pointing an
// entry to another file. The list is made while the state is there; the marker is asked again after it.
const STATES = [
  ['its marker', async () => {}, 'this'],
  ['the marker of another library', (a: string) => mark(a, OTHER), 'other'],
  [
    'a marker of a newer layout that names another library',
    (a: string) => put(markerOf(a), JSON.stringify({ layout: 3, library: OTHER })),
    'other'
  ],
  ['no marker', (a: string) => removeMarker(a), 'missing'],
  ['a marker cut short', (a: string) => put(markerOf(a), '{"layout":1,"lib'), 'missing'],
  [
    'a marker that cannot be read',
    async (a: string) => {
      await removeMarker(a)
      await mkdir(markerOf(a))
    },
    'unknown'
  ],
  ['nothing any more', (a: string) => rm(a, { recursive: true }), 'unknown']
] as const
for (const [what, change, whose] of STATES)
  test(`F1 a folder with ${what}: ${whose === 'this' ? 'listed and registered' : whose === 'missing' ? 'listed, and nothing is registered' : 'not listed, and nothing is registered'}`, () =>
    withLibrary(async (program, a) => {
      const service = createLibraryService({
        settings: {
          readRoot: async () => (await program.app.status()).root,
          writeRoot: async () => assert.fail('no folder is chosen')
        },
        scan: scanLibrary,
        whose: () => program.app.whose(),
        pickDirectory: async () => null
      })
      const before = await service.current()
      assert.ok(before.ok && before.library?.files.length, 'the list is there before')
      const bridge = createResourcesBridge({
        library: {
          async current() {
            const list = await service.known()
            return (await program.app.mayWrite()) ? list : { ok: true as const, library: null }
          },
          known: service.known,
          refresh: () => service.refresh()
        },
        database: Promise.resolve(program.db),
        pickFiles: async () => [],
        importFiles: importIntoFolder
      })
      const [first] = before.library.files
      await change(a)
      assert.equal(await program.app.whose(), whose === 'missing' ? 'this' : whose)
      const lists = whose === 'this' || whose === 'missing'
      // With the list that was made before, and with the state of the folder as it is now.
      for (const list of ['the old list', 'a new search'] as const) {
        if (list === 'a new search') {
          const found = await service.refresh()
          assert.equal(found.ok, lists, say(found))
          if (whose === 'other') assert.equal(!found.ok && found.code, 'library-other')
          if (whose === 'unknown') assert.equal(!found.ok && found.code, 'read-failed')
        }
        const result = await bridge.register([first.relativePath])
        assert.equal(
          result.ok && result.registered,
          whose === 'this' && list === 'the old list' ? 1 : whose === 'this' ? 0 : false,
          `${list}: ${say(result)}`
        )
      }
      const known = await program.db.call('resources.list', null)
      assert.equal(known.length, whose === 'this' ? 1 : 0)
    }))

// The same states for a book that is registered and has been moved by the user. Decision 11: an entry
// is "pointed to another file only while the marker is there, whole, and names this library"; what is
// registered is told "without asking whose the folder is". Decision 12: "The reader needs no list".
for (const [what, change, whose] of STATES)
  test(`F1 a folder with ${what}: an entry ${whose === 'this' ? 'is pointed to the moved file' : 'stays as it is until the own folder is back'}, and its book is ${whose === 'other' ? 'not read' : 'read where it lies'}`, () =>
    withLibrary(async (program, a) => {
      const service = createLibraryService({
        settings: {
          readRoot: async () => (await program.app.status()).root,
          writeRoot: async () => assert.fail('no folder is chosen')
        },
        scan: scanLibrary,
        whose: () => program.app.whose(),
        pickDirectory: async () => null
      })
      const bridge = createResourcesBridge({
        library: {
          async current() {
            const list = await service.known()
            return (await program.app.mayWrite()) ? list : { ok: true as const, library: null }
          },
          known: service.known,
          refresh: () => service.refresh()
        },
        database: Promise.resolve(program.db),
        pickFiles: async () => [],
        importFiles: importIntoFolder
      })
      const paths = async () =>
        (await program.db.call('resources.list', null)).map((item) => item.relativePath).sort()
      assert.ok((await bridge.register(['講義.pdf', 'Music/song.mp3'])).ok)
      await rename(path.join(a, '講義.pdf'), path.join(a, 'Music', '講義.pdf'))
      await program.guard(a)
      await service.refresh()
      const status = await bridge.status()
      assert.ok(status.available, 'the case is met')
      const [missing] = status.missing
      assert.deepEqual(missing.candidates, ['Music/講義.pdf'])
      const song = status.registered.find((item) => item.relativePath === 'Music/song.mp3')
      assert.ok(song)
      const reader = createReaderBridge({
        root: async () => (await program.app.status()).root,
        mayRead: async () => (await program.app.whose()) !== 'other',
        database: Promise.resolve(program.db),
        pdfjsData: program.directory
      })
      const kept = path.join(program.directory, 'the own folder')
      await cp(a, kept, { recursive: true })
      await change(a)
      for (const list of ['the old list', 'a new search'] as const) {
        if (list === 'a new search') await service.refresh()
        const told = await bridge.status()
        assert.ok(told.available, `${list}: what is registered is told`)
        assert.ok(
          told.registered.some((item) => item.assetId === song.assetId),
          list
        )
        const opened = await reader.open(song.assetId)
        if (whose === 'other') assert.deepEqual(opened, { ok: false, code: 'no_library' }, list)
        else if (what === 'nothing any more')
          assert.deepEqual(opened, { ok: false, code: 'missing_file' }, list)
        else assert.equal(opened.ok, true, `${list}: ${say(opened)}`)
        const moved = await bridge.relocate(missing.assetId, 'Music/講義.pdf')
        if (whose === 'this') assert.equal(moved.ok, true, `${list}: ${say(moved)}`)
        else assert.deepEqual(moved, { ok: false, code: 'no_library' }, list)
        assert.deepEqual(
          await paths(),
          [whose === 'this' ? 'Music/講義.pdf' : '講義.pdf', 'Music/song.mp3'].sort(),
          list
        )
      }
      if (whose === 'this') return
      await rm(a, { recursive: true, force: true })
      await cp(kept, a, { recursive: true })
      assert.equal((await reader.open(song.assetId)).ok, true, 'without a new search')
      const moved = await bridge.relocate(missing.assetId, 'Music/講義.pdf')
      assert.equal(moved.ok, true, `the own folder is back: ${say(moved)}`)
      assert.deepEqual(await paths(), ['Music/song.mp3', 'Music/講義.pdf'].sort())
    }))

// Not a program of the same name from another shell.
const system = (name: string) =>
  path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', `${name}.exe`)

// "Trouble with another file hides no marker": a folder of the material that the user may neither
// list nor look at, as a real one of Windows, and files like that beside the marker's folder and
// beside the marker.
test(
  'F1 a folder in the material that cannot be read hides neither the own marker nor that of another library',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (program, a) => {
      const closed = path.join(a, 'Music')
      const user = execFileSync(system('whoami'), ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8'
      })
      const sid = /S-1-[\d-]+/.exec(user)?.[0]
      assert.ok(sid)
      const rights = (...of: string[]) => execFileSync(system('icacls'), of, { stdio: 'pipe' })
      const song = path.join(closed, 'song.mp3')
      const beside = [path.join(a, 'closed.mp3'), path.join(a, 'Lingo Craft', 'closed.txt')]
      for (const file of beside) await writeFile(file, 'closed')
      const all = [song, ...beside, closed]
      for (const at of all) rights(at, '/inheritance:r', '/grant', `*${sid}:(WDAC,RC,DE)`)
      try {
        await assert.rejects(readdir(closed), 'the case is met')
        await assert.rejects(stat(song), 'the case is met')
        for (const file of beside) await assert.rejects(readFile(file), 'the case is met')
        assert.equal(await program.app.whose(), 'this')
        await mark(a, OTHER)
        assert.equal(await program.app.whose(), 'other')
      } finally {
        for (const at of [...all].reverse()) rights(at, '/reset')
        for (const file of beside) await rm(file)
      }
    })
)

// Decision 11: "can the folder or the marker not be read at one of the two, the search has failed".
// The marker can be read all the same: Windows lets a program open a file whose path it knows.
test(
  'F1 the folder itself can no longer be listed, and its marker can still be read: a search fails, reading goes on',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (program, a) => {
      const user = execFileSync(system('whoami'), ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8'
      })
      const sid = /S-1-[\d-]+/.exec(user)?.[0]
      assert.ok(sid)
      const rights = (...of: string[]) => execFileSync(system('icacls'), [a, ...of])
      let closing = false
      const service = createLibraryService({
        settings: { readRoot: async () => a, writeRoot: async () => {} },
        pickDirectory: async () => null,
        whose: () => program.app.whose(),
        async scan(root) {
          const found = await scanLibrary(root)
          if (closing) rights('/deny', `*${sid}:(RD)`)
          return found
        }
      })
      const first = await service.current()
      assert.ok(first.ok && first.library)
      closing = true
      try {
        const after = await service.refresh()
        await assert.rejects(readdir(a), 'the case is met')
        assert.equal(JSON.parse(await readFile(markerOf(a), 'utf8')).layout, 2, 'the case is met')
        assert.equal(await program.app.whose(), 'unknown')
        assert.deepEqual([after.ok, !after.ok && after.code], [false, 'read-failed'])
        assert.deepEqual(await service.known(), first)
        await writeFile(markerOf(a), JSON.stringify({ layout: 2, library: OTHER }))
        assert.equal(await program.app.whose(), 'other', 'the marker of another library counts')
      } finally {
        rights('/remove:d', `*${sid}`)
      }
    })
)

// The same of files whose attributes cannot be read. Windows gives those of every file in a folder
// that may be listed (tried on 2026-12-30), so here the call itself is made to fail.
test('F1 files whose attributes cannot be read, beside the marker and its folder, hide neither the own marker nor that of another library', () =>
  withLibrary(async (program, a) => {
    const beside = [path.join(a, 'closed.mp3'), path.join(a, 'Lingo Craft', 'closed.txt')]
    for (const file of beside) await writeFile(file, 'closed')
    const { lstat, stat: whole } = fsPromises
    let refused = 0
    const refusing = (call: typeof lstat) =>
      (async (file: string, ...rest: []) => {
        if (!beside.includes(path.resolve(file))) return call(file, ...rest)
        refused++
        throw Object.assign(Error('operation not permitted'), { code: 'EPERM' })
      }) as typeof lstat
    try {
      Object.assign(fsPromises, { lstat: refusing(lstat), stat: refusing(whole as typeof lstat) })
      syncBuiltinESMExports()
      await assert.rejects(createDiskFiles().list(a), 'a look at the whole folder fails')
      assert.ok(refused, 'the case is met')
      assert.equal(await program.app.whose(), 'this')
      await mark(a, OTHER)
      assert.equal(await program.app.whose(), 'other')
    } finally {
      Object.assign(fsPromises, { lstat, stat: whole })
      syncBuiltinESMExports()
      for (const file of beside) await rm(file)
    }
  }))

// Q7, decision 12: "while the marker names another library, also one of a layout that this program
// is too old for, nothing of it is opened or read, so that no place in a file of that library is
// kept as the place in one of this. A marker that is missing or cannot be read hinders no reading."
for (const [what, library, reads] of [
  ['another library', () => OTHER, false],
  ['the open library', (own: string) => own, true],
  ['no library', () => undefined, true],
  ['a text that is no library id', () => 'meine Bibliothek', true],
  ['a library that cannot be read', () => ({ is: 'something else' }), true]
] as const)
  test(`F1 a marker of a newer layout that names ${what}: a file is ${reads ? 'opened and read as before' : 'not opened and not read, and its place stays'}`, () =>
    withLibrary(async (program, a, own) => {
      const known = await materialOf(program, []).register(['講義.pdf'])
      assert.ok(known.ok && known.registered === 1, say(known))
      const [{ resourceId }] = await program.db.call('resources.list', null)
      const reader = createReaderBridge({
        root: async () => a,
        mayRead: async () => (await program.app.whose()) !== 'other',
        database: Promise.resolve(program.db),
        pdfjsData: program.directory
      })
      const position = { kind: 'pdf-page' as const, page: 7 }
      assert.deepEqual(await reader.savePosition(resourceId, position), { ok: true })
      const assets = await query(program.db.status.file, 'SELECT id FROM assets')
      assert.equal(assets.length, 1)
      const id = String(assets[0].id)
      const read = async () => (await reader.serve(new Request(`lingo-asset://asset/${id}`))).status
      assert.equal((await reader.open(id)).ok, true, 'it is opened before')
      assert.equal(await read(), 200, 'and read')
      await put(markerOf(a), JSON.stringify({ layout: 3, library: library(own) }))
      const there = await printOfFolder(a)
      const opened = await reader.open(id)
      if (reads) assert.equal(opened.ok, true, say(opened))
      else assert.deepEqual(opened, { ok: false, code: 'no_library' })
      assert.equal(await read(), reads ? 200 : 503, 'its content')
      assert.deepEqual(await program.db.call('reader.position', { resourceId }), position)
      assert.deepEqual(await printOfFolder(a), there, 'nothing is written')
    }))

// "The keeping of the place asks nobody, because it must not wait for the drive" (decision 12).
// The opening is looked at in the built program (tests/desktop/folder-pages.ts, pages-reading).
test('F1 the place in a file is kept though the drive never answers', () =>
  withLibrary(async (program) => {
    const database = Promise.resolve(program.db)
    const known = await materialOf(program, []).register(['講義.pdf'])
    assert.ok(known.ok && known.registered === 1, say(known))
    const [{ resourceId }] = await program.db.call('resources.list', null)
    const reader = createReaderBridge({
      root: () => new Promise<never>(() => undefined),
      database,
      pdfjsData: program.directory
    })
    const position = { kind: 'pdf-page' as const, page: 7 }
    assert.deepEqual(await within('the place', reader.savePosition(resourceId, position)), {
      ok: true
    })
    assert.deepEqual(await program.db.call('reader.position', { resourceId }), position)
  }))

for (const name of ['Lingo Craft', 'LINGO CRAFT', 'lingo craft', 'lInGo CrAfT'])
  test(`F9 the material leaves out "${name}": in the search and in the choice of a file to import`, () =>
    withTemp(async (root) => {
      for (const file of [
        `${name}/recordings/kept/a.mp3`,
        `${name}/notes/x/b.pdf`,
        `${name}/c.pdf`
      ])
        await put(path.join(root, file), 'of the program')
      for (const file of ['本.pdf', 'Lingo Craft 2/d.pdf', 'My Lingo Craft/e.mp3'])
        await put(path.join(root, file), 'of the user')
      const seen = (await scanLibrary(root)).files.map((file) => file.relativePath).sort()
      assert.deepEqual(seen, ['Lingo Craft 2/d.pdf', 'My Lingo Craft/e.mp3', '本.pdf'].sort())
      const before = await printOfFolder(root)
      const inside = path.join(root, name, 'c.pdf')
      const registered: unknown[] = []
      const bridge = createResourcesBridge({
        library: folderOf(async () => root),
        database: Promise.resolve({
          call: async (_: string, input: unknown) => {
            registered.push(input)
            return { kind: 'registered', registered: 0, skipped: 0 }
          }
        } as unknown as DatabaseClient),
        pickFiles: async () => [inside],
        importFiles: importIntoFolder
      })
      const chosen = await bridge.importFiles()
      assert.ok(!chosen.ok || !chosen.imported.length, `it is not imported: ${say(chosen)}`)
      assert.ok(!say(registered).toLowerCase().includes('lingo craft/'), 'nor registered')
      assert.deepEqual(await printOfFolder(root), before)
    }))

test('F9 a page cannot register or point to a file of the program, whatever the letters', () =>
  withLibrary(async (program, a) => {
    await put(path.join(a, 'Lingo Craft', 'recordings', 'a.mp3'), 'of the program')
    const bridge = materialOf(program, [])
    for (const file of ['Lingo Craft/recordings/a.mp3', 'lingo craft/recordings/a.mp3'])
      assert.equal((await bridge.register([file])).ok, false, file)
    assert.ok((await bridge.register(['講義.pdf'])).ok, 'the user’s own can be registered')
    const [asset] = await program.db.call('resources.list', null)
    for (const file of ['Lingo Craft/recordings/a.mp3', 'LINGO CRAFT/recordings/a.mp3'])
      assert.equal((await bridge.relocate(asset.assetId, file)).ok, false, file)
    const known = (await program.db.call('resources.list', null)).map((item) => item.relativePath)
    assert.deepEqual(known, ['講義.pdf'])
    assert.ok((await readdir(a)).length && (await readFile(path.join(a, '講義.pdf'))).length)
  }))

// --- the first choice waits ------------------------------------------------------------------------

// The services are put together as the main process does it: what reads gets the folder of the
// status, what writes gets the answer of `mayWrite`.
const WAITING: Record<string, (root: string) => Promise<unknown>> = {
  'nothing of the program': async () => undefined,
  'notes that are still arriving': (root) =>
    put(path.join(root, 'Lingo Craft', 'notes', 'x', 'y.json'), '{'),
  'a whole marker': (root) => mark(root, randomUUID())
}
for (const [what, arrive] of Object.entries(WAITING))
  test(`F8 while the first choice waits, with ${what} in the folder, the material is seen and nothing is written`, () =>
    withProgram(async (program) => {
      const a = await program.folder('A')
      await program.start()
      const offer = await program.offered(a, 'start-or-wait')
      assert.equal(await program.app.choose(offer, 'wait'), 'done')
      await program.again()
      await arrive(a)
      const waiting = async () => {
        const { root, library } = await program.app.status()
        assert.deepEqual([root, library, program.app.database()], [a, null, null])
      }
      await waiting()
      const mdx = path.join(program.directory, 'Downloads', '甲.mdx')
      await put(mdx, makeDictionary([{ key: '甲', body: '<p>甲</p>' }]).bytes)
      const source = path.join(program.directory, 'Downloads', '教科書.pdf')
      await put(source, '%PDF-1.7 from outside')
      const [there, profile] = [await printOfFolder(a), await program.profile()]

      const service = createLibraryService({
        settings: {
          readRoot: async () => (await program.app.status()).root,
          writeRoot: async () => assert.fail('a list of files chooses no folder')
        },
        scan: scanLibrary,
        whose: () => program.app.whose(),
        pickDirectory: async () => null
      })
      for (const seen of [await service.current(), await service.refresh()])
        assert.deepEqual(
          seen.ok && seen.library?.files.map((file) => file.relativePath).sort(),
          ['Music/song.mp3', '講義.pdf'],
          'the material is seen'
        )
      assert.equal(await program.app.mayWrite(), null, 'no path for what writes')
      const library = folderOf(program.app.mayWrite)
      const database = Promise.resolve(program.app.database())
      const bridge = createResourcesBridge({
        library,
        database,
        pickFiles: async () => [source],
        importFiles: importIntoFolder
      })
      const dictionaries = createDictionaryLibrary({
        database,
        library,
        worker: threadHere(),
        pickMdx: async () => mdx
      })
      await quietly(async () => {
        assert.equal((await bridge.importFiles()).ok, false)
        assert.equal((await bridge.register(['講義.pdf'])).ok, false)
        const proposal = await dictionaries.proposeImport()
        if (proposal.ok)
          assert.equal((await dictionaries.confirmImport(proposal.token, [])).ok, false)
        await dictionaries.resume()
      })
      await program.pass()
      await waiting()
      assert.deepEqual(await printOfFolder(a), there, 'the folder is as it was')
      assert.deepEqual(await program.profile(), profile, 'and so is the profile')
    }))
