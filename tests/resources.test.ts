import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { lineText, placeOf, put, readPart } from './folder-support'
import { sharedFolder, testClock } from './shared-folder'
import {
  normalizeRelativePath,
  parsePresentFiles,
  reconcileFolder
} from '../src/main/modules/resources'
import type { RegisteredAsset } from '../src/main/modules/resources'
import {
  bindLibraryFolder,
  IMPORT_FOLDER,
  importIntoFolder,
  scanLibrary
} from '../src/main/modules/library'
import { createResourcesBridge } from '../src/main/resources-bridge'
import { createLibraryService } from '../src/main/modules/library/service'
import { openEngine } from '../src/main/database/connection'
import { createResourceStore } from '../src/main/database/resources'
import { connectDatabase, backupDue } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { createResourceOperations } from '../src/main/use-cases/resources'
import { backupToSourceFolder } from '../src/main/folder-backup'

// M5 (0074): files registered in place inside the source folder (plain Node, 0076).

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-folder-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function library(directory: string, name: string, join?: string, now = () => new Date()) {
  const engine = await openEngine({
    now,
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const ops = createResourceOperations({
    store: createResourceStore(engine),
    newId: randomUUID,
    now: () => new Date()
  })
  return { engine, ops, device: engine.status.deviceId }
}

const asset = (relativePath: string, size: number, name = relativePath.split('/').pop()!) =>
  ({
    assetId: `a:${relativePath}`,
    resourceId: `r:${relativePath}`,
    resourceName: name,
    kind: 'pdf',
    relativePath,
    originalName: name,
    size
  }) satisfies RegisteredAsset
const file = (relativePath: string, size: number) => ({
  relativePath,
  name: relativePath.split('/').pop()!,
  kind: 'pdf' as const,
  size
})

test('relative paths are normalized and anything outside the folder is refused', () => {
  const decomposed = 'みんなの日本語/ノート.pdf'.normalize('NFD')
  assert.equal(normalizeRelativePath(decomposed), 'みんなの日本語/ノート.pdf'.normalize('NFC'))
  assert.equal(normalizeRelativePath('教材/第1课.pdf'), '教材/第1课.pdf')
  for (const bad of [
    '',
    '/abs.pdf',
    'C:/x.pdf',
    'a\\b.pdf',
    '../up.pdf',
    'a/../b.pdf',
    'a//b.pdf',
    '.lingo-craft/library.json',
    'dir/.hidden.pdf',
    'x\0.pdf',
    42
  ])
    assert.equal(normalizeRelativePath(bad), null, String(bad))
  assert.equal(parsePresentFiles([{ ...file('a/b.pdf', 1), name: 'other.pdf' }]), null)
  assert.equal(parsePresentFiles([{ ...file('a/b.pdf', 1), kind: 'exe' }]), null)
  assert.equal(parsePresentFiles([{ ...file('a/b.pdf', -1) }]), null)
  assert.equal(parsePresentFiles(Array.from({ length: 1001 }, (_, i) => file(`${i}.pdf`, 1))), null)
})

test('comparing the folder finds present, changed, missing (with likely moves) and new files', () => {
  const registered = [asset('课/1.pdf', 10), asset('课/2.pdf', 20), asset('课/3.pdf', 30)]
  const report = reconcileFolder(registered, [
    file('课/1.pdf', 10),
    file('课/2.pdf', 21),
    file('归档/3.pdf', 30),
    file('新/4.pdf', 40)
  ])
  assert.deepEqual(
    report.present.map((p) => [p.asset.relativePath, p.sizeChanged]),
    [
      ['课/1.pdf', false],
      ['课/2.pdf', true]
    ]
  )
  assert.equal(report.missing.length, 1)
  assert.equal(report.missing[0].asset.relativePath, '课/3.pdf')
  assert.deepEqual(
    report.missing[0].candidates.map((c) => c.relativePath),
    ['归档/3.pdf']
  )
  assert.deepEqual(
    report.unregistered.map((f) => f.relativePath),
    ['归档/3.pdf', '新/4.pdf']
  )
})

test('registering is explicit, repeat-safe, and marks records for sync', () =>
  withTemp(async (directory) => {
    const { engine, ops, device } = await library(directory, 'A')
    try {
      const first = ops.register(device, [file('课/1.pdf', 10), file('课/2.pdf', 20)])
      assert.equal(first.kind, 'registered')
      if (first.kind !== 'registered') return
      assert.equal(first.registered.length, 2)
      const again = ops.register(device, [file('课/1.pdf', 10), file('课/3.pdf', 30)])
      assert.deepEqual(again.kind === 'registered' && again.skipped, ['课/1.pdf'])
      assert.equal(ops.list().length, 3)
      const rows = engine.transaction((db) =>
        db.prepare('SELECT dirty, server_seq, device_id, fingerprint FROM assets').all()
      )
      assert.ok(rows.every((r) => r.dirty === 1 && r.server_seq === null && r.device_id === device))
      assert.ok(
        rows.every((r) => r.fingerprint === null),
        'no file is read to register it'
      )
      assert.deepEqual(ops.register(device, [{ relativePath: '../x.pdf' }]), {
        kind: 'rejected',
        reason: 'invalid_files'
      })
      // Confirming a move updates the path; a taken path is refused.
      const moved = first.registered[0]
      assert.deepEqual(ops.relocate(device, moved.assetId, '归档/1.pdf', 10), { kind: 'moved' })
      assert.equal(ops.list().find((a) => a.assetId === moved.assetId)?.relativePath, '归档/1.pdf')
      assert.deepEqual(ops.relocate(device, moved.assetId, '课/2.pdf', 20), {
        kind: 'rejected',
        reason: 'path_taken'
      })
      assert.equal(ops.relocate(device, moved.assetId, '../x', 1).kind, 'rejected')
    } finally {
      engine.close()
    }
  }))

test('a real folder: scan, register, move a file on disk, and find it again by name and size', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'OneDrive', '日语资料')
    await mkdir(path.join(folder, '第一册'), { recursive: true })
    await mkdir(path.join(folder, '.lingo-craft'), { recursive: true })
    const nfd = 'ノート.pdf'.normalize('NFD')
    await writeFile(path.join(folder, '第一册', nfd), 'pdf bytes')
    await writeFile(path.join(folder, '第一册', '01.mp3'), 'audio bytes!')
    await writeFile(path.join(folder, '.lingo-craft', 'secret.pdf'), 'app file')
    const { engine, ops, device } = await library(directory, 'A')
    try {
      const scanned = (await scanLibrary(folder)).files
      assert.equal(scanned.length, 2, 'the app folder is never offered')
      const result = ops.register(device, scanned)
      assert.equal(result.kind === 'registered' && result.registered.length, 2)
      assert.deepEqual(
        ops
          .list()
          .map((a) => a.relativePath)
          .sort(),
        ['第一册/01.mp3', '第一册/ノート.pdf'.normalize('NFC')].sort()
      )
      assert.equal(ops.check((await scanLibrary(folder)).files)?.missing.length, 0)
      // The user reorganizes the folder outside the app.
      await mkdir(path.join(folder, '归档'))
      await rename(path.join(folder, '第一册', nfd), path.join(folder, '归档', nfd))
      const report = ops.check((await scanLibrary(folder)).files)!
      assert.equal(report.missing.length, 1)
      assert.deepEqual(
        report.missing[0].candidates.map((c) => c.relativePath),
        ['归档/ノート.pdf'.normalize('NFC')]
      )
    } finally {
      engine.close()
    }
  }))

test('registrations sync to another computer, which finds the same files by relative path', () =>
  withTemp(async (directory) => {
    const now = testClock()
    const a = await library(directory, 'A', undefined, now)
    const b = await library(directory, 'B', a.engine.status.libraryId, now)
    const drive = sharedFolder(directory)
    const { pass } = drive
    try {
      a.ops.register(a.device, [file('课/1.pdf', 10), file('课/2.pdf', 20)])
      await pass(a.engine)
      await pass(b.engine)
      const resources = (side: typeof a) =>
        side.engine.transaction((db) =>
          db
            .prepare('SELECT id,name,kind,created_at FROM resources WHERE deleted=0 ORDER BY id')
            .all()
        )
      assert.equal(resources(a).length, 2)
      assert.deepEqual(resources(b), resources(a))
      assert.deepEqual(
        b.ops.list().map((x) => [x.relativePath, x.resourceName, x.size]),
        a.ops.list().map((x) => [x.relativePath, x.resourceName, x.size])
      )
      // On B the cloud drive has delivered the same files: all present.
      const onB = b.ops.check([file('课/1.pdf', 10), file('课/2.pdf', 20)])!
      assert.equal(onB.present.length, 2)
      assert.equal(onB.unregistered.length, 0)
      // A confirms a move; B follows. Both moving the same file: later save wins.
      const target = a.ops.list()[0]
      a.ops.relocate(a.device, target.assetId, '归档/1.pdf', 10)
      await pass(a.engine)
      await pass(b.engine)
      assert.equal(
        b.ops.list().find((x) => x.assetId === target.assetId)?.relativePath,
        '归档/1.pdf'
      )
      const other = a.ops.list().find((x) => x.assetId !== target.assetId)!
      const move = (side: typeof a, destination: string) => {
        assert.equal(side.ops.relocate(side.device, other.assetId, destination, 20).kind, 'moved')
      }
      move(b, 'B放的/2.pdf')
      move(a, 'A放的/2.pdf')
      assert.equal(b.ops.find(other.assetId)?.relativePath, 'B放的/2.pdf')
      assert.equal(a.ops.find(other.assetId)?.relativePath, 'A放的/2.pdf')
      await pass(b.engine)
      await pass(a.engine)
      const report = await pass(b.engine)
      assert.equal(report.other, true)
      assert.equal(
        a.ops.list().find((x) => x.assetId === other.assetId)?.relativePath,
        'A放的/2.pdf'
      )
      assert.equal(
        b.ops.list().find((x) => x.assetId === other.assetId)?.relativePath,
        'A放的/2.pdf'
      )
      // A correctly checksummed record can still have an unsafe path.
      const id = randomUUID()
      const { lines } = await readPart(drive.root)
      const asset = lines.find((line) => line.kind === 'asset' && line.id === other.assetId)
      assert.ok(asset)
      const bad = lineText({
        ...asset,
        id,
        change: randomUUID(),
        data: { ...asset.data, relativePath: '../../Windows/x.pdf' }
      })
      await put(
        path.join(drive.root, placeOf(a.engine.status.libraryId, 'files/index/foreign-1.jsonl')),
        bad + '\n'
      )
      const checked = await pass(b.engine)
      assert.deepEqual(
        checked.skipped.map((item) => item.reason),
        ['damaged']
      )
      assert.equal(
        b.engine.transaction((db) => db.prepare('SELECT id FROM assets WHERE id=?').get(id)),
        undefined
      )
      assert.equal(
        b.ops.list().some((x) => x.assetId === id),
        false
      )
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))

test('a source folder is bound to one library; user files are never touched', () =>
  withTemp(async (folder) => {
    await writeFile(path.join(folder, '我的.pdf'), 'mine')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'bound')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'bound')
    assert.equal(await bindLibraryFolder(folder, 'lib-2'), 'other_library')
    assert.deepEqual((await readdir(folder)).sort(), ['.lingo-craft', '我的.pdf'])
    assert.deepEqual(await readdir(path.join(folder, '.lingo-craft')), ['library.json'])
    assert.equal(await readFile(path.join(folder, '我的.pdf'), 'utf8'), 'mine')
    await writeFile(path.join(folder, '.lingo-craft', 'library.json'), '{broken')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'invalid_marker')
    // The library service refuses such a folder and keeps the current one.
    let saved: string | null = 'current'
    const service = createLibraryService({
      settings: { readRoot: async () => saved, writeRoot: async (root) => void (saved = root) },
      scan: async (root) => ({ root, name: root, files: [], warnings: [], truncated: false }),
      pickDirectory: async () => 'someone-else',
      whose: async (root) => (root === 'current' ? 'this' : 'other')
    })
    assert.equal((await service.current()).ok, true)
    const refused = await service.choose()
    assert.equal(!refused.ok && refused.code, 'library-other')
    assert.equal(saved, 'current')
    assert.equal((await service.current()).ok, true)
  }))

test('database copies go into the source folder at most daily, per computer', () =>
  withTemp(async (directory) => {
    const day = 24 * 60 * 60 * 1000
    assert.equal(backupDue([], new Date(), day), true)
    assert.equal(
      backupDue(
        ['lingo-craft-20261113T000000Z-abcdef01.sqlite'],
        new Date('2026-11-13T23:00:00Z'),
        day
      ),
      false
    )
    assert.equal(
      backupDue(
        ['lingo-craft-20261113T000000Z-abcdef01.sqlite'],
        new Date('2026-11-14T00:00:01Z'),
        day
      ),
      true
    )
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const folder = path.join(directory, 'source')
    await mkdir(folder)
    try {
      const first = await backupToSourceFolder(client, folder)
      assert.ok(first)
      assert.equal(
        path.dirname(first),
        path.join(folder, '.lingo-craft', 'backups', engine.status.deviceId)
      )
      assert.equal(await backupToSourceFolder(client, folder), null, 'not again the same day')
      const later = await backupToSourceFolder(client, folder, new Date(Date.now() + 2 * day))
      assert.ok(later)
      assert.equal((await readdir(path.dirname(first))).length, 2)
    } finally {
      port1.close()
      engine.close()
    }
  }))

test('importing copies into the folder without overwriting and leaves the originals alone', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    const outside = path.join(directory, 'Downloads')
    await mkdir(path.join(folder, IMPORT_FOLDER), { recursive: true })
    await mkdir(outside)
    await writeFile(path.join(folder, IMPORT_FOLDER, '课本.pdf'), 'already there')
    await writeFile(path.join(outside, '课本.pdf'), 'new copy')
    await writeFile(path.join(outside, 'notes.txt'), 'not supported')
    await writeFile(path.join(folder, 'inside.mp3'), 'in folder')
    const outcome = await importIntoFolder(folder, [
      path.join(outside, '课本.pdf'),
      path.join(outside, '课本.pdf'),
      path.join(outside, 'notes.txt'),
      path.join(folder, 'inside.mp3')
    ])
    assert.deepEqual(outcome.imported, [
      `${IMPORT_FOLDER}/课本 (2).pdf`,
      `${IMPORT_FOLDER}/课本 (3).pdf`,
      'inside.mp3'
    ])
    assert.deepEqual(outcome.unsupported, ['notes.txt'])
    assert.equal(
      await readFile(path.join(folder, IMPORT_FOLDER, '课本.pdf'), 'utf8'),
      'already there'
    )
    assert.equal(
      await readFile(path.join(folder, IMPORT_FOLDER, '课本 (2).pdf'), 'utf8'),
      'new copy'
    )
    assert.equal(
      await readFile(path.join(outside, '课本.pdf'), 'utf8'),
      'new copy',
      'original stays'
    )
    assert.deepEqual((await readdir(outside)).sort(), ['notes.txt', '课本.pdf'])
  }))

// Decision 12, F9: a whole drive as the folder. Its path ends with a separator already. Nothing is
// written into it: the check refuses every copy.
test('one folder: in a whole drive its own files are registered where they lie, and those of the program not at all', () =>
  withTemp(async (made) => {
    const directory = await realpath(made)
    const drive = path.parse(directory).root
    const files = ['a.mp3', 'Lingo Craft/recordings/b.mp3', 'x/lingo craft/c.pdf', 'x/d.pdf']
    for (const file of files) {
      await mkdir(path.dirname(path.join(directory, file)), { recursive: true })
      await writeFile(path.join(directory, file), file)
    }
    const here = path.relative(drive, directory).split(path.sep).join('/')
    assert.deepEqual(
      await importIntoFolder(
        drive,
        files.map((file) => path.join(directory, file)),
        async () => false
      ),
      { imported: [`${here}/a.mp3`, `${here}/x/d.pdf`], unsupported: ['b.mp3', 'c.pdf'] }
    )
  }))

// A folder whose name begins like that of the source folder is outside.
test('one folder: a file of a folder beside it with a longer name is copied', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    const beside = path.join(directory, 'source 2')
    for (const at of [folder, beside]) await mkdir(at)
    await writeFile(path.join(beside, 'a.mp3'), 'a')
    assert.deepEqual(await importIntoFolder(folder, [path.join(beside, 'a.mp3')]), {
      imported: [`${IMPORT_FOLDER}/a.mp3`],
      unsupported: []
    })
  }))

// Decision 11: the refusal is told as one, also when the folder changes while the user chooses files
// or between two copies. What has been copied by then stays in the folder and is not registered.
for (const [when, copied] of [
  ['while the files are chosen', 0],
  ['after the first copy', 1]
] as const)
  for (const answer of ['no list', 'another folder'] as const)
    test(`one folder: the folder cannot be confirmed any more ${when} (${answer}): the import says so and registers nothing`, () =>
      withTemp(async (directory) => {
        const folder = path.join(directory, 'source')
        await mkdir(folder)
        const sources = ['a.pdf', 'b.pdf'].map((name) => path.join(directory, name))
        for (const file of sources) await writeFile(file, 'from outside')
        const { engine } = await library(directory, 'A')
        const { port1, port2 } = new MessageChannel()
        serveDatabase(port2 as unknown as ServerPort, engine)
        const client = connectDatabase(port1, engine.status, once(port1, 'close'))
        const target = path.join(folder, IMPORT_FOLDER)
        const lying = () => readdir(target).catch(() => [])
        let chosen = false
        const current = async () => {
          const found = await scanLibrary(folder)
          if (!chosen || (await lying()).length < copied)
            return { ok: true as const, library: found }
          return answer === 'no list'
            ? { ok: false as const, code: 'read-failed' as const, message: '' }
            : { ok: true as const, library: { ...found, root: directory } }
        }
        const bridge = createResourcesBridge({
          library: { current, known: current, refresh: current },
          database: Promise.resolve(client),
          pickFiles: async () => {
            chosen = true
            return sources
          },
          importFiles: importIntoFolder
        })
        try {
          assert.deepEqual(await bridge.importFiles(), { ok: false, code: 'no_library' })
          assert.deepEqual(await lying(), ['a.pdf'].slice(0, copied))
          const status = await bridge.status()
          assert.equal(status.available ? status.registered.length : 0, 0)
          for (const file of sources) assert.equal(await readFile(file, 'utf8'), 'from outside')
        } finally {
          port1.close()
          engine.close()
        }
      }))

// The second question, directly before the copy: the folder for the copies has been made meanwhile.
test('one folder: the folder cannot be confirmed any more directly before a copy: nothing is copied', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(folder)
    const outside = path.join(directory, 'a.pdf')
    await writeFile(outside, 'from outside')
    let asked = 0
    assert.equal(await importIntoFolder(folder, [outside], async () => ++asked === 1), null)
    assert.equal(asked, 2)
    assert.deepEqual(await readdir(path.join(folder, IMPORT_FOLDER)), [])
    assert.equal(await readFile(outside, 'utf8'), 'from outside')
  }))

// 0082: the page tells what became of each chosen file.
for (const state of [
  'all are found',
  'two are not found',
  'the search fails',
  'the search gives another folder'
] as const)
  test(`one folder: files from outside and inside are imported, and in the search afterwards ${state}`, () =>
    withTemp(async (directory) => {
      const folder = path.join(directory, 'source')
      await mkdir(folder)
      for (const file of ['a.pdf', 'b.pdf', 'no.txt'])
        await writeFile(path.join(directory, file), 'from outside')
      for (const file of ['in.mp3', 'there.mp3', 'hidden.mp3'])
        await writeFile(path.join(folder, file), 'inside')
      const { engine } = await library(directory, 'A')
      const { port1, port2 } = new MessageChannel()
      serveDatabase(port2 as unknown as ServerPort, engine)
      const client = connectDatabase(port1, engine.status, once(port1, 'close'))
      const lacking =
        state === 'two are not found' ? ['hidden.mp3', `${IMPORT_FOLDER}/b.pdf`] : ([] as string[])
      const found = async () => {
        const all = await scanLibrary(folder)
        return {
          ...all,
          files: all.files.filter((file) => !lacking.includes(file.relativePath)),
          truncated: lacking.length > 0
        }
      }
      const current = async () => ({ ok: true as const, library: await found() })
      const bridge = createResourcesBridge({
        library: {
          current,
          known: current,
          refresh: async () =>
            state === 'the search fails'
              ? { ok: false as const, code: 'read-failed' as const, message: '' }
              : state === 'the search gives another folder'
                ? { ok: true as const, library: { ...(await found()), root: directory } }
                : current()
        },
        database: Promise.resolve(client),
        pickFiles: async () => [
          path.join(directory, 'a.pdf'),
          path.join(folder, 'in.mp3'),
          path.join(directory, 'b.pdf'),
          path.join(directory, 'no.txt'),
          path.join(folder, 'there.mp3'),
          path.join(folder, 'hidden.mp3')
        ],
        importFiles: importIntoFolder
      })
      const known = async () => {
        const status = await bridge.status()
        assert.ok(status.available)
        return status.registered.map((item) => item.relativePath).sort()
      }
      try {
        assert.equal((await bridge.register(['there.mp3'])).ok, true)
        const result = await bridge.importFiles()
        if (state === 'the search fails' || state === 'the search gives another folder') {
          assert.deepEqual(result, { ok: false, code: 'no_library' })
          assert.deepEqual(await known(), ['there.mp3'])
          return
        }
        assert.ok(result.ok)
        const all = [
          `${IMPORT_FOLDER}/a.pdf`,
          'in.mp3',
          `${IMPORT_FOLDER}/b.pdf`,
          'there.mp3',
          'hidden.mp3'
        ]
        const here = all.filter((file) => !lacking.includes(file))
        assert.deepEqual(result.imported, here, 'what is registered now')
        assert.equal(result.copied, lacking.length ? 1 : 2, 'of these, copied from outside')
        assert.deepEqual(result.unregistered, lacking.length ? [lacking[1], lacking[0]] : [])
        assert.deepEqual(result.unsupported, ['no.txt'])
        assert.deepEqual([result.registered, result.skipped], [here.length - 1, 1])
        assert.deepEqual(await known(), [...here].sort())
      } finally {
        port1.close()
        engine.close()
      }
    }))

// Decision 12: an entry stands for the file under exactly its path, never for one with the same letters.
const COMPOSED = '\u304c.pdf'
const DECOMPOSED = '\u304b\u3099.pdf'
for (const order of ['the composed name first', 'the decomposed name first'] as const)
  for (const chosen of [
    'both',
    'the decomposed one alone',
    'one below a decomposed folder'
  ] as const)
    for (const way of ['dialog', 'button'] as const)
      test(`one folder: names in another Unicode form, ${chosen}, by ${way}, ${order}`, () =>
        withTemp(async (directory) => {
          const folder = path.join(directory, 'source')
          const below = `${'\u304b\u3099'}/a.pdf`
          await mkdir(path.join(folder, path.dirname(below)), { recursive: true })
          await writeFile(path.join(folder, COMPOSED), 'one')
          await writeFile(path.join(folder, DECOMPOSED), 'another one')
          await writeFile(path.join(folder, below), 'below')
          const { engine } = await library(directory, 'A')
          const { port1, port2 } = new MessageChannel()
          serveDatabase(port2 as unknown as ServerPort, engine)
          const client = connectDatabase(port1, engine.status, once(port1, 'close'))
          const current = async () => {
            const all = await scanLibrary(folder)
            assert.equal(all.files.length, 3, 'all lie in the folder')
            const files = [...all.files].sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1))
            if (order === 'the composed name first') files.reverse()
            return { ok: true as const, library: { ...all, files } }
          }
          const wanted =
            chosen === 'both'
              ? [COMPOSED, DECOMPOSED]
              : [chosen === 'the decomposed one alone' ? DECOMPOSED : below]
          const bridge = createResourcesBridge({
            library: { current, known: current, refresh: current },
            database: Promise.resolve(client),
            pickFiles: async () => wanted.map((name) => path.join(folder, name)),
            importFiles: importIntoFolder
          })
          const here = wanted.filter((name) => name === COMPOSED)
          const look = async () => {
            const status = await bridge.status()
            assert.ok(status.available)
            assert.deepEqual(
              status.registered.map((item) => item.relativePath),
              here,
              'an entry for what was chosen, and for nothing else'
            )
            assert.deepEqual(status.changed, [], 'no file was changed')
            assert.deepEqual(status.missing, [])
          }
          try {
            if (way === 'dialog') {
              const result = await bridge.importFiles()
              assert.ok(result.ok)
              assert.deepEqual(result.imported, here)
              assert.deepEqual(
                result.unregistered,
                wanted.filter((name) => name !== COMPOSED)
              )
              assert.deepEqual([result.registered, result.copied], [here.length, 0])
            } else {
              const result = await bridge.register(wanted)
              assert.ok(result.ok)
              assert.deepEqual([result.registered, result.skipped], [here.length, 0])
            }
            await look()
          } finally {
            port1.close()
            engine.close()
          }
        }))

test('one folder: a missing entry is not pointed to a file whose name lies there in another form', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(path.join(folder, 'new'), { recursive: true })
    await writeFile(path.join(folder, COMPOSED), 'one')
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const current = async () => ({ ok: true as const, library: await scanLibrary(folder) })
    const bridge = createResourcesBridge({
      library: { current, known: current, refresh: current },
      database: Promise.resolve(client),
      pickFiles: async () => [],
      importFiles: importIntoFolder
    })
    try {
      assert.equal((await bridge.register([COMPOSED])).ok, true)
      for (const place of [DECOMPOSED, `new/${DECOMPOSED}`]) {
        await rm(path.join(folder, COMPOSED), { force: true })
        await writeFile(path.join(folder, place), 'one')
        const status = await bridge.status()
        assert.ok(status.available)
        assert.deepEqual(
          status.missing.map((item) => [item.relativePath, item.candidates]),
          [[COMPOSED, []]],
          `the reader finds nothing under the path of the entry (${place})`
        )
        assert.deepEqual(await bridge.relocate(status.missing[0].assetId, place), {
          ok: false,
          code: 'not_found'
        })
      }
    } finally {
      port1.close()
      engine.close()
    }
  }))

test('one folder: a copy from outside gets a composed name and is registered', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(folder)
    await writeFile(path.join(directory, COMPOSED), 'one')
    await writeFile(path.join(directory, DECOMPOSED), 'another one')
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const current = async () => ({ ok: true as const, library: await scanLibrary(folder) })
    const bridge = createResourcesBridge({
      library: { current, known: current, refresh: current },
      database: Promise.resolve(client),
      pickFiles: async () => [path.join(directory, DECOMPOSED), path.join(directory, COMPOSED)],
      importFiles: importIntoFolder
    })
    try {
      const result = await bridge.importFiles()
      assert.ok(result.ok)
      const copies = [`${IMPORT_FOLDER}/${COMPOSED}`, `${IMPORT_FOLDER}/\u304c (2).pdf`]
      assert.deepEqual(result.imported, copies)
      assert.deepEqual([result.copied, result.unregistered], [2, []])
      assert.deepEqual(
        await Promise.all(copies.map((name) => readFile(path.join(folder, name), 'utf8'))),
        ['another one', 'one']
      )
      assert.equal(await readFile(path.join(directory, DECOMPOSED), 'utf8'), 'another one')
    } finally {
      port1.close()
      engine.close()
    }
  }))

test('one folder: an import that fails for another reason is told as a failure', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(folder)
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const current = async () => ({ ok: true as const, library: await scanLibrary(folder) })
    const bridge = createResourcesBridge({
      library: { current, known: current, refresh: current },
      database: Promise.resolve(client),
      pickFiles: async () => [path.join(directory, 'gone.pdf')],
      importFiles: importIntoFolder
    })
    try {
      assert.deepEqual(await bridge.importFiles(), { ok: false, code: 'failed' })
    } finally {
      port1.close()
      engine.close()
    }
  }))

test('the host bridge registers, relocates and imports using the current folder scan', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(path.join(folder, '第一册'), { recursive: true })
    await writeFile(path.join(folder, '第一册', 'a.pdf'), 'aaaa')
    await writeFile(path.join(folder, '第一册', 'b.mp3'), 'bb')
    const outside = path.join(directory, 'outside.pdf')
    await writeFile(outside, 'from outside')
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    let snapshot = await scanLibrary(folder)
    const current = async () => ({ ok: true as const, library: snapshot })
    const libraryApi = {
      current,
      known: current,
      refresh: async () => ({ ok: true as const, library: (snapshot = await scanLibrary(folder)) })
    }
    const bridge = createResourcesBridge({
      library: libraryApi,
      database: Promise.resolve(client),
      pickFiles: async () => [outside],
      importFiles: importIntoFolder
    })
    try {
      let status = await bridge.status()
      assert.ok(status.available)
      assert.equal(status.available && status.registered.length, 0)
      assert.deepEqual(await bridge.register(['第一册/a.pdf', '不存在.pdf']), {
        ok: false,
        code: 'not_found'
      })
      const done = await bridge.register(['第一册/a.pdf', '第一册/b.mp3'])
      assert.equal(done.ok && done.registered, 2)
      status = await bridge.status()
      assert.equal(status.available && status.registered.length, 2)
      // Moved on disk, then confirmed in the app.
      await mkdir(path.join(folder, '归档'))
      await rename(path.join(folder, '第一册', 'a.pdf'), path.join(folder, '归档', 'a.pdf'))
      snapshot = await scanLibrary(folder)
      status = await bridge.status()
      assert.ok(status.available)
      if (!status.available) return
      assert.deepEqual(status.missing[0].candidates, ['归档/a.pdf'])
      const moved = await bridge.relocate(status.missing[0].assetId, '归档/a.pdf')
      assert.equal(moved.ok, true)
      status = await bridge.status()
      assert.equal(status.available && status.missing.length, 0)
      // Import from outside: copied in, registered, original untouched.
      const imported = await bridge.importFiles()
      assert.deepEqual(imported.ok && imported.imported, [`${IMPORT_FOLDER}/outside.pdf`])
      assert.equal(imported.ok && imported.registered, 1)
      assert.equal(await readFile(outside, 'utf8'), 'from outside')
      status = await bridge.status()
      assert.equal(status.available && status.registered.length, 3)
      // Without a database or a library, nothing is attempted.
      const noDatabase = createResourcesBridge({
        library: libraryApi,
        database: Promise.resolve(null),
        pickFiles: async () => [],
        importFiles: importIntoFolder
      })
      assert.deepEqual(await noDatabase.status(), {
        available: false,
        reason: 'database_unavailable'
      })
    } finally {
      port1.close()
      engine.close()
    }
  }))
