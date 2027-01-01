import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import { createImports, type ImportDeps } from '../src/main/folder/imports'
import { libraryRoot } from '../src/main/folder/layout'
import { createReaderBridge } from '../src/main/reader-bridge'
import { createDiskFiles } from '../src/main/folder'
import { makeDictionary } from './mdict-fixtures.mjs'
import { quietly, type Moments } from './dictionary-support'
import { DICTIONARIES, dictionariesOf, folderOf, threadHere } from './folder-app-dictionaries'
import { assertFileBytes, assertSomeFileBytes, put, treeOf } from './folder-support'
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

// Decisions 23-25: the folder app grants authority over its library, and the
// importer sees only that root and explicitly picked source paths.
function materialOf(program: Program, root: string, step?: ImportDeps['step']) {
  return createImports({
    database: program.db,
    computer: program.db.status.deviceId,
    root: () => libraryRoot(root),
    files: createDiskFiles(),
    mayWrite: async () => (await program.app.mayWrite()) === root,
    changed: () => {},
    step
  })
}

for (const exchange of ['never', 'before start', 'after one file'] as const)
  test('F1 decision 24: import against the selected library, marker exchange ' + exchange, () =>
    withLibrary(async (program, root) => {
      const sources = [path.join(root, 'first.pdf'), path.join(root, 'second.pdf')]
      for (const [index, file] of sources.entries()) await put(file, 'original ' + index)
      await program.guard(root)
      let foreign: unknown
      if (exchange === 'before start') foreign = await exchanged(root)
      const importer = materialOf(program, root, async (step, file) => {
        if (exchange === 'after one file' && step === 'recorded' && file === sources[0])
          foreign = await exchanged(root)
      })
      const result = await importer.start(
        sources.map((source) => ({ source })),
        () => {}
      )
      const expected = exchange === 'never' ? 2 : exchange === 'before start' ? 0 : 1
      assert.equal(result.done.length, expected)
      if (foreign) assert.deepEqual(await printOfFolder(root), foreign)
      const records = await program.db.call('resources.list', null)
      assert.equal(records.length, expected)
      for (const [index, file] of sources.entries())
        await assertFileBytes(file, 'original ' + index)
    })
  )

for (const marker of ['own', 'other', 'no library', 'unreadable'] as const) {
  test('F1 decision 23: reading with marker ' + marker, () =>
    withLibrary(async (program, root, library) => {
      const file = path.join(root, 'book.pdf')
      await put(file, 'the book')
      await program.guard(root)
      const result = await materialOf(program, root).start([{ source: file }], () => {})
      assert.equal(result.done.length, 1)
      const [{ assetId, resourceId }] = await program.db.call('resources.list', null)
      const reader = createReaderBridge({
        root: async () => libraryRoot(root),
        mayRead: async () => (await program.app.whose()) !== 'other',
        database: Promise.resolve(program.db),
        pdfjsData: program.directory
      })
      const opened = await reader.open(assetId)
      assert.ok(opened.ok)
      const position = { kind: 'pdf-page' as const, page: 7 }
      assert.deepEqual(await reader.savePosition(resourceId, position, opened.resource.edition), {
        ok: true
      })
      if (marker === 'unreadable') {
        await rm(markerOf(root))
        await mkdir(markerOf(root))
        await assert.rejects(readFile(markerOf(root)))
      } else
        await put(
          markerOf(root),
          JSON.stringify({
            layout: 3,
            library: marker === 'own' ? library : marker === 'other' ? OTHER : 'not an id'
          })
        )
      const before = await printOfFolder(root)
      const after = await reader.open(assetId)
      if (marker !== 'other') {
        assert.ok(after.ok)
        assert.deepEqual(after.position, position)
        assert.equal(
          await (await reader.serve(new Request(opened.resource.url))).text(),
          'the book'
        )
      } else {
        assert.deepEqual(after, { ok: false, code: 'no_library' })
        assert.equal((await reader.serve(new Request(opened.resource.url))).status, 503)
      }
      assert.deepEqual(await printOfFolder(root), before)
    })
  )
}

test('F1 decision 23: saving the page and its edition never waits for the drive', () =>
  withLibrary(async (program, root) => {
    const file = path.join(root, 'book.pdf')
    await put(file, 'the book')
    await program.guard(root)
    assert.equal(
      (await materialOf(program, root).start([{ source: file }], () => {})).done.length,
      1
    )
    const [{ resourceId, fingerprint }] = await program.db.call('resources.list', null)
    assert.ok(fingerprint)
    const reader = createReaderBridge({
      root: () => new Promise<never>(() => undefined),
      database: Promise.resolve(program.db),
      pdfjsData: program.directory
    })
    const position = { kind: 'pdf-page' as const, page: 7 }
    assert.deepEqual(
      await within('the place', reader.savePosition(resourceId, position, fingerprint)),
      { ok: true }
    )
    assert.deepEqual(await query(program.db.status.file, 'SELECT edition FROM reading_positions'), [
      { edition: fingerprint }
    ])
  }))

const system = (name: string) =>
  path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', name + '.exe')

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
      await program.guard(a)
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
        for (const file of beside) {
          await assertFileBytes(file, 'closed')
          await rm(file)
        }
        await program.guard(a)
      }
    })
)

// The same of files whose attributes cannot be read. Windows gives those of every file in a folder
// that may be listed (tried on 2026-12-30), so here the call itself is made to fail.
test('F1 files whose attributes cannot be read, beside the marker and its folder, hide neither the own marker nor that of another library', () =>
  withLibrary(async (program, a) => {
    const beside = [path.join(a, 'closed.mp3'), path.join(a, 'Lingo Craft', 'closed.txt')]
    for (const file of beside) await writeFile(file, 'closed')
    await program.guard(a)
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
      for (const file of beside) {
        await assertFileBytes(file, 'closed')
        await rm(file)
      }
      await program.guard(a)
    }
  }))

// Decision 24: until a library is chosen, import has no write authority.
const WAITING: Record<string, (root: string) => Promise<unknown>> = {
  'nothing of the program': async () => undefined,
  'notes that are still arriving': (root) =>
    put(path.join(root, 'Lingo Craft', 'notes', 'x', 'y.json'), '{'),
  'a whole marker': (root) => mark(root, randomUUID())
}
for (const [what, arrive] of Object.entries(WAITING))
  test(`F8 while the first choice waits, with ${what} in the folder, there is no import authority or database`, () =>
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
      const [there, profile] = [await printOfFolder(a), await program.profile()]

      assert.equal(await program.app.mayWrite(), null, 'no path for what writes')
      const library = folderOf(program.app.mayWrite)
      const database = Promise.resolve(program.app.database())
      const dictionaries = createDictionaryLibrary({
        database,
        library,
        worker: threadHere(),
        pickMdx: async () => mdx
      })
      await quietly(async () => {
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

for (const point of ['noted', 'digest-noted', 'published'] as const) {
  test('F1: the real FolderApp refuses another marker after ' + point, () =>
    withLibrary(async (program, root, library) => {
      const source = path.join(root, 'step-authority.pdf')
      const bytes = 'the original contents'
      await put(source, bytes)
      await program.guard(root)
      let observed: Awaited<ReturnType<typeof printOfFolder>> | undefined
      const importer = materialOf(program, root, async (step) => {
        if (step !== point || observed) return
        observed = await exchanged(root)
        assert.equal(await program.app.mayWrite(), null)
      })
      const report = await importer.start([{ source }], () => {})
      assert.ok(observed)
      assert.deepEqual(report.done, [])
      assert.deepEqual(report.problems, [{ source, problem: 'refused' }])
      assert.deepEqual(await program.db.call('resources.list', null), [])
      assert.deepEqual(await printOfFolder(root), observed)
      await assertFileBytes(source, bytes)
      if (point !== 'noted') {
        const files = await treeOf(path.join(libraryRoot(root), 'files'))
        assertSomeFileBytes(
          [...files.values()].map((file) => file.bytes),
          Buffer.from(bytes),
          'the complete copy survives refusal'
        )
        await program.finish()
        await rm(source)
        await program.guard(root)
        await mark(root, library)
        const resumed = await importer.resume()
        assert.equal(resumed.done.length, 1, JSON.stringify(resumed))
        const [asset] = await program.db.call('resources.list', null)
        await assertFileBytes(path.join(libraryRoot(root), asset.relativePath), bytes)
      }
    })
  )
}
