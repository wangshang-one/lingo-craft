import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { readdirSync, renameSync, writeFileSync } from 'node:fs'
import fsPromises, { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { describe, test } from 'node:test'
import { promisify } from 'node:util'
import { convertVault, createDiskFiles, inspectVault, type DiskStep } from '../src/main/folder'
import { recordingStore } from '../src/main/database/recordings'
import { stableId } from '../src/main/database/worker'
import { PNG } from './folder-app-images'
import { wav } from './folder-app-wav'
import {
  bodyOf,
  covers,
  latest,
  lineText,
  printOf,
  put,
  sumIsRight,
  treeOf,
  withDiskFaults,
  withWorld,
  type Computer,
  type Counts,
  type LineInput,
  type NoteFileInput,
  type World
} from './folder-support'
import {
  bytesAt,
  confirmedDrive,
  digestOfBytes,
  legacyLine,
  legacyNote,
  legacyPath,
  libraryAt,
  marker,
  unchanged
} from './library-support'
import type { StopPoint, StopWork } from './library-stop-worker'

const markerBytes = (layout: 1 | 2, library: string) =>
  Buffer.from(
    `{\r\n  "comment": "桜 1",\r\n  "library": "${library}",\r\n  "layout" : ${layout}\r\n}\r\n`
  )

test('LF1 layout 1: a drive replacement after the conversion check keeps its exact bytes', async (t) =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    const marker = a.part('vault.json')
    const incoming = path.join(world.directory, 'drive marker')
    const displaced = path.join(world.directory, 'displaced marker')
    const other = world.newId()
    const foreign = markerBytes(1, other)
    await put(marker, markerBytes(1, a.libraryId))
    await put(incoming, foreign)
    let replaced = false
    function arrive() {
      if (replaced) return
      // The drive can move the old name away even while a handle shares deletion.
      renameSync(marker, displaced)
      renameSync(incoming, marker)
      replaced = true
    }
    const files = createDiskFiles((step: string, file) => {
      if (step === 'layout-checked' && file === marker) arrive()
    })
    // The old implementation has no in-place checkpoint. Intercept its publication
    // after its last byte check and before it renames the temporary over the marker.
    const realRename = fsPromises.rename
    const rename = t.mock.method(
      fsPromises,
      'rename',
      async (...args: Parameters<typeof realRename>) => {
        if (args[1] === marker) arrive()
        return realRename(...args)
      }
    )
    syncBuiltinESMExports()
    let converted: boolean
    try {
      converted = await convertVault(files, a.root, a.libraryId)
    } finally {
      rename.mock.restore()
      syncBuiltinESMExports()
    }
    assert.ok(
      replaced,
      'the drive installed the foreign marker after the conversion checked its input'
    )
    assert.deepEqual(
      { converted, marker: await bytesAt(marker) },
      { converted: false, marker: foreign },
      'the name now belongs to the other library'
    )
    assert.deepEqual(await inspectVault(files, a.root, a.libraryId), {
      kind: 'other',
      libraryId: other,
      older: true
    })
    assert.deepEqual(await readdir(path.dirname(marker)), ['vault.json'])
  }))

test('LF1 layout 1: two converters reach layout 2 by changing one byte with no temporary', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    const marker = a.part('vault.json')
    const directory = path.dirname(marker)
    await put(marker, markerBytes(1, a.libraryId))
    const original = await stat(marker, { bigint: true })
    const staged = new Set<string>()
    const observe = (_: DiskStep, file: string) => {
      if (file === marker)
        for (const name of readdirSync(directory)) if (name !== 'vault.json') staged.add(name)
    }
    const first = createDiskFiles(observe)
    const second = createDiskFiles(observe)
    const results = await Promise.all([
      convertVault(first, a.root, a.libraryId),
      convertVault(second, a.root, a.libraryId)
    ])
    assert.deepEqual(results, [true, true])
    assert.deepEqual(await inspectVault(first, a.root, a.libraryId), { kind: 'ours' })
    assert.deepEqual(await inspectVault(second, a.root, a.libraryId), { kind: 'ours' })
    assert.deepEqual(
      {
        bytes: await bytesAt(marker),
        inode: (await stat(marker, { bigint: true })).ino,
        staged: [...staged],
        remaining: await readdir(directory)
      },
      {
        bytes: markerBytes(2, a.libraryId),
        inode: original.ino,
        staged: [],
        remaining: ['vault.json']
      },
      'both converters leave the original file with exactly the layout digit changed'
    )
  }))

for (const [name, layout] of [
  ['duplicate layout digits', '"layout": 1, "layout": 1'],
  ['no standalone layout digit', '"layout": 1e0']
])
  test(`LF1 layout 1: refuses a marker with ${name}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A', { vault: false })
      const marker = a.part('vault.json')
      const old = Buffer.from(`{ ${layout}, "library": "${a.libraryId}" }\r\n`)
      await put(marker, old)
      const writes: DiskStep[] = []
      const files = createDiskFiles((step, file) => {
        if (file === marker) writes.push(step)
      })
      assert.deepEqual(await inspectVault(files, a.root, a.libraryId), { kind: 'older' })
      assert.deepEqual(
        {
          converted: await convertVault(files, a.root, a.libraryId),
          bytes: await bytesAt(marker),
          writes
        },
        { converted: false, bytes: old, writes: [] }
      )
      assert.deepEqual(await readdir(path.dirname(marker)), ['vault.json'])
    }))

async function fixture(world: World, a: Computer) {
  await marker(a.root, a.libraryId, 1)
  const legacy = (file: string) => legacyPath(a.root, a.libraryId, file)
  const revision = world.newId()
  const note: NoteFileInput = {
    id: world.newId(),
    counts: { [world.newId()]: 2 },
    title: '旧構成',
    body: bodyOf('昔の本文'),
    savedAt: world.iso(),
    revision
  }
  const deleted = { ...note, id: world.newId(), body: bodyOf('削除された本文') }
  const place = (text: NoteFileInput) => `notes/${text.id}/version.json`
  const lines: LineInput[] = [
    {
      kind: 'review-settings',
      id: stableId(['review-settings', a.libraryId]),
      change: world.newId(),
      time: world.iso(),
      data: { newLimit: 13 }
    },
    {
      kind: 'note-deletion',
      id: deleted.id,
      change: world.newId(),
      time: world.iso(),
      data: { counts: deleted.counts, from: null }
    }
  ]
  const selected = lines[0]
  const superseded = {
    ...selected,
    change: world.newId(),
    time: world.iso(-1000),
    data: { newLimit: 29 }
  }
  const legacyLog = 'records/another-computer/2026-12.jsonl'
  await put(legacy(legacyLog), [...lines, superseded].map(legacyLine).join('\n') + '\n')
  await put(legacy(place(note)), legacyNote(note))
  await put(legacy(place(deleted)), legacyNote(deleted))
  const image = `images/${digestOfBytes(PNG)}.png`
  await put(legacy(image), PNG)
  const imageName = {
    kind: 'managed-asset',
    id: world.newId(),
    change: world.newId(),
    time: world.iso(),
    data: {
      revision: digestOfBytes(PNG),
      mime: 'image/png',
      size: PNG.length,
      width: 1,
      height: 1,
      name: '図.png'
    }
  }
  lines.push(imageName)
  await put(legacy(legacyLog), [...lines, superseded].map(legacyLine).join('\n') + '\n')
  const mp3 = Buffer.from('ID3 synthetic former read-aloud bytes')
  const audioName = `${'c'.repeat(64)}.${digestOfBytes(mp3)}.mp3`
  await put(legacy(`speech/${audioName}`), mp3)
  return { legacy, note, deleted, place, lines, superseded, legacyLog, image, mp3, audioName }
}

test('LF1 layout 1: older waits, and only explicit conversion enables intake and output', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    const b = await world.computer('B', { library: a.libraryId, root: a.root, vault: false })
    const seed = await fixture(world, a)
    a.createNote('ローカル', 'まだ書き出されない')
    const before = printOf(await a.tree(), true)
    const files = createDiskFiles()
    assert.deepEqual(await inspectVault(files, a.root, a.libraryId), { kind: 'older' })
    assert.deepEqual(await inspectVault(files, a.root, world.newId()), {
      kind: 'other',
      libraryId: a.libraryId,
      older: true
    })
    assert.equal(await a.folder.putVaultBack(), false)
    for (const c of [a, b])
      assert.equal((await libraryAt(c, [], confirmedDrive).pass({ full: true })).state, 'older')
    assert.deepEqual(b.notes(), [])
    assert.deepEqual(a.texts(), ['まだ書き出されない'])
    assert.deepEqual(printOf(await a.tree(), true), before)
    assert.deepEqual(
      await Promise.all([
        convertVault(files, a.root, a.libraryId),
        convertVault(files, a.root, a.libraryId)
      ]),
      [true, true]
    )
    const after = printOf(await a.tree(), true)
    const name = a.place('vault.json')
    assert.notEqual(before[name], after[name])
    delete before[name]
    delete after[name]
    assert.deepEqual(after, before, 'the marker is the only conversion write')
    assert.deepEqual(JSON.parse(await readFile(a.part('vault.json'), 'utf8')), {
      layout: 2,
      library: a.libraryId
    })
    const current = libraryAt(a, [], confirmedDrive)
    await current.pass({ full: true })
    await current.pass({ full: true })
    assert.deepEqual(a.texts(), ['まだ書き出されない', '昔の本文'].sort())
    assert.equal(a.limit(), 13)
    assert.ok(!a.notes().some(({ id }) => id === seed.deleted.id))
    assert.equal((await a.currentFile(seed.note.id)).revision, seed.note.revision)
    await unchanged(a.part(seed.image), PNG)
    await unchanged(a.part(`read-aloud/${seed.audioName}`), seed.mp3)
    if (process.platform === 'win32')
      assert.equal(
        await bytesAt(seed.legacy(seed.legacyLog)),
        null,
        'winner and deletion account for this log'
      )
  }))

for (const markerOrder of ['first', 'last', 'alone'] as const)
  test(`LF1 layout 1: marker arrives ${markerOrder}, with a fresh reader during arrival`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A', { vault: false })
      const seed = await fixture(world, a)
      const b = await world.computer('B', { library: a.libraryId, vault: false })
      if (markerOrder !== 'last') await marker(b.root, a.libraryId, 2)
      else await marker(b.root, a.libraryId, 1)
      const pass = libraryAt(b, [], confirmedDrive)
      const photo = legacyPath(b.root, a.libraryId, seed.image)
      if (markerOrder !== 'alone') await put(photo, PNG)
      const before = await pass.pass({ full: true })
      assert.equal(before.state, markerOrder === 'last' ? 'older' : 'ours')
      assert.deepEqual(b.notes(), [])
      if (markerOrder === 'last') {
        assert.equal(await bytesAt(b.part(seed.image)), null)
        await unchanged(photo, PNG)
        await marker(b.root, a.libraryId, 2)
      }
      const newerFiles = await treeOf(legacyPath(a.root, a.libraryId))
      for (const [file, entry] of newerFiles)
        await put(legacyPath(b.root, a.libraryId, file), entry.bytes)
      await pass.pass({ full: true })
      await pass.pass({ full: true })
      assert.deepEqual(b.texts(), ['昔の本文'])
      assert.equal(b.limit(), 13)
      await unchanged(b.part(seed.image), PNG)
      if (process.platform === 'win32') assert.equal(await bytesAt(photo), null)
    }))

test(
  'LF1 layout 1: an unaccounted line retains the whole log while settled lines still count',
  { skip: process.platform !== 'win32' },
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A', { vault: false })
      const seed = await fixture(world, a)
      const unknown = legacyLine({
        kind: 'future-settings',
        id: 'future',
        change: world.newId(),
        time: world.iso(),
        data: { value: 4 }
      })
      const future = legacyLine({
        ...seed.lines[0],
        format: 2,
        change: world.newId(),
        time: world.iso(1000)
      })
      const cases = new Map([
        ['damaged', 'damaged line'],
        ['held', legacyLine(seed.superseded)],
        ['newer', unknown],
        ['future-format', future],
        ['foreign', lineText({ ...seed.superseded, library: world.newId() })]
      ])
      for (const [name, input] of cases)
        await put(
          seed.legacy(`records/late/${name}.jsonl`),
          input + '\n' + legacyLine(seed.lines[1]) + '\n'
        )
      const control = seed.legacy('records/late/only-final-deletion.jsonl')
      await put(control, legacyLine(seed.lines[1]) + '\n')
      assert.equal(await convertVault(createDiskFiles(), a.root, a.libraryId), true)
      const pass = libraryAt(a, [], confirmedDrive)
      await pass.pass({ full: true })
      const report = await pass.pass({ full: true })
      assert.equal(await bytesAt(control), null, 'the confirmed deletion releases a clean log')
      for (const [name, input] of cases)
        await unchanged(
          seed.legacy(`records/late/${name}.jsonl`),
          input + '\n' + legacyLine(seed.lines[1]) + '\n'
        )
      assert.ok(report.skipped.some(({ reason }) => reason === 'damaged'))
      assert.ok(report.skipped.some(({ reason }) => reason === 'newer'))
      const content = await a.content()
      assert.ok(latest(content.lines, 'note-deletion', seed.deleted.id))
      assert.equal(
        latest(content.lines, 'review-settings', seed.lines[0].id),
        undefined,
        'held values cannot leak into output'
      )
      assert.deepEqual(a.texts(), ['昔の本文'])
    })
)

test('LF1 layout 1: expired recording and a finally deleted dictionary are not revived', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    await marker(a.root, a.libraryId, 1)
    const id = a.speak('失効した録音', { kind: 'failed', error: 'network' })
    const name = `${id}.wav`
    recordingStore(a.engine).expiry(id, name, true)
    assert.equal(recordingStore(a.engine).get(id)?.removed, 'expired')
    const original = Buffer.from('synthetic dictionary fixture')
    const digest = digestOfBytes(original)
    const registered = a.dictionaries.register(a.deviceId, {
      title: '削除済み',
      files: [{ role: 'mdx', digest, size: original.length, name: 'original.mdx' }]
    })
    assert.ok(registered.kind === 'registered')
    const dictionary = registered.record.id
    const part = path.join(a.root, 'Lingo Craft', a.libraryId)
    const glossary = `dictionaries/${dictionary}/${digest}.mdx`
    await put(path.join(part, glossary), original)
    a.purgeDictionary(dictionary)
    await put(path.join(part, 'recordings', name), wav())
    assert.equal(await convertVault(createDiskFiles(), a.root, a.libraryId), true)
    const pass = libraryAt(a)
    await pass.pass({ full: true })
    await pass.pass({ full: true })
    assert.equal(await bytesAt(a.part(`recordings/${name}`)), null)
    assert.equal(await bytesAt(a.part(glossary)), null)
    assert.deepEqual(a.dictionaryTitles(), [])
    await unchanged(path.join(part, 'recordings', name), wav())
    await unchanged(path.join(part, glossary), original)
    if (process.platform === 'win32') {
      await pass.pass({ full: true, release: true })
      assert.equal(await bytesAt(path.join(part, 'recordings', name)), null)
      assert.equal(await bytesAt(path.join(part, glossary)), null)
      assert.equal(await bytesAt(a.part(`recordings/${name}`)), null)
      assert.equal(await bytesAt(a.part(glossary)), null)
    }
  }))

test('LF1 layout 1: a returned older marker freezes converted bytes and late legacy input', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    const seed = await fixture(world, a)
    const files = createDiskFiles()
    assert.equal(await convertVault(files, a.root, a.libraryId), true)
    const pass = libraryAt(a, [], confirmedDrive, files)
    await pass.pass({ full: true })
    assert.equal((await a.currentFile(seed.note.id)).body, seed.note.body)
    await marker(a.root, a.libraryId, 1)
    const late = {
      ...seed.note,
      id: world.newId(),
      title: 'late',
      body: bodyOf('late legacy text')
    }
    await put(seed.legacy(seed.place(late)), legacyNote(late))
    a.createNote('local', 'local text during the pause')
    const before = printOf(await a.tree(), true)
    for (const options of [{ full: true }, { full: true, release: true }] as const) {
      assert.equal((await pass.pass(options)).state, 'older')
      assert.deepEqual(printOf(await a.tree(), true), before)
      assert.ok(!a.notes().some(({ id }) => id === late.id))
    }
    assert.equal(await convertVault(files, a.root, a.libraryId), true)
    await pass.pass({ full: true })
    assert.equal((await a.currentFile(late.id)).body, late.body)
    if (process.platform === 'win32') {
      await pass.pass({ full: true })
      assert.equal(await bytesAt(seed.legacy(seed.place(late))), null)
    }
    assert.deepEqual(
      a.texts(),
      ['late legacy text', 'local text during the pause', '昔の本文'].sort()
    )
  }))

test('LF1 layout 1: registered material keeps its old IDs and outside originals', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    await marker(a.root, a.libraryId, 1)
    const name = '資料.pdf'
    const bytes = Buffer.from('%PDF-1.7 synthetic original')
    const original = path.join(a.root, name)
    await put(original, bytes)
    const resource = a.addMaterial(name, bytes.length)
    a.readTo(resource.resourceId, 3)
    const word = a.saveWord('資料', 17, {
      ...resource,
      anchor: { kind: 'pdf-text', page: 2, text: '資料', rects: [[0.1, 0.1, 0.2, 0.1]] }
    })
    const before = a.look()
    assert.ok(
      Array.isArray(before.excerpts) && before.excerpts.length,
      'the fixture has an excerpt before conversion'
    )
    assert.ok(word)
    assert.equal(await convertVault(createDiskFiles(), a.root, a.libraryId), true)
    await libraryAt(a).pass({ full: true })
    await unchanged(original, bytes)
    assert.equal(await bytesAt(a.part(`files/pdf/${resource.assetId}/${name}`)), null)
    assert.deepEqual(a.look(), before)
    const peer = await world.computer('fresh', { root: a.root, library: a.libraryId })
    await libraryAt(peer).pass({ full: true })
    assert.deepEqual(peer.look(), before)
  }))

test('LF1 layout 1: reads a folder really written by v0.1.1', () =>
  withWorld(async (world) => {
    const fixture = JSON.parse(
      await readFile(path.join(__dirname, 'fixtures', 'library-v011.json'), 'utf8')
    )
    const library = JSON.parse(fixture['Lingo Craft/vault.json']).library
    const a = await world.computer('A', { library, vault: false })
    for (const [file, bytes] of Object.entries(fixture))
      await put(path.join(a.root, file), String(bytes))
    assert.equal(await convertVault(createDiskFiles(), a.root, library), true)
    await libraryAt(a).pass({ full: true })
    assert.deepEqual(a.texts(), ['0.1.1 の本文'])
    assert.deepEqual(a.headwords(), ['旧版の語'])
  }))

test('LF1 layout 1: the real v0.1.1 reader cannot write a layout-2 folder', (t) =>
  withWorld(async (world) => {
    const project = path.resolve(__dirname, '..')
    try {
      execFileSync('git', ['rev-parse', '--verify', 'v0.1.1^{commit}'], {
        cwd: project,
        stdio: 'pipe'
      })
    } catch {
      t.skip('the local v0.1.1 Git object is needed')
      return
    }
    const a = await world.computer('A', { vault: false })
    await marker(a.root, a.libraryId, 2)
    await put(a.part('learning/words/2027-01.some-device.jsonl'), 'a layout-2 input\n')
    const before = printOf(await a.tree(), true)
    const old = path.join(world.directory, 'tagged-source')
    await mkdir(old)
    const archive = path.join(world.directory, 'tagged-source.tar')
    execFileSync(
      'git',
      [
        'archive',
        '--format=tar',
        `--output=${archive}`,
        'v0.1.1',
        'src',
        'tests/folder-support.ts',
        'tests/folder-app-wav.ts'
      ],
      { cwd: project, timeout: 30_000, windowsHide: true }
    )
    execFileSync('tar', ['-xf', archive, '-C', old], { timeout: 30_000, windowsHide: true })
    const result = spawnSync(
      process.execPath,
      [
        '--require',
        require.resolve('tsx/cjs'),
        '-e',
        `
      const assert = require('node:assert/strict')
      const { withWorld } = require(process.argv[1])
      withWorld(async world => {
        const peer = await world.computer('old', { root: process.argv[2], library: process.argv[3], vault: false })
        peer.saveWord('old writer')
        peer.createNote('old writer', 'must not be written')
        const report = await peer.folder.pass({ full: true })
        assert.deepEqual([report.state, report.waiting], ['newer', 3])
      }).catch(error => { console.error(error); process.exitCode = 1 })
    `,
        path.join(old, 'tests/folder-support.ts'),
        a.root,
        a.libraryId
      ],
      {
        cwd: project,
        env: { ...process.env, NODE_PATH: path.join(project, 'node_modules') },
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true
      }
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(printOf(await a.tree(), true), before)
  }))

interface Inventory {
  readonly lines: readonly LineInput[]
  readonly notes: readonly NoteFileInput[]
  readonly files: readonly { readonly paths: readonly string[]; readonly bytes: Buffer }[]
}

// The expected data come from the written fixtures. Read actual bytes directly, independently
// of what a pass lists, what a database displays, or what the program takes as proof.
async function allAccountedFor(a: Computer, inventory: Inventory, currentOnly = false) {
  const lines: LineInput[] = []
  const notes: NoteFileInput[] = []
  for (const [file, { bytes }] of await a.tree()) {
    if (file.includes('/.~') || (currentOnly && file.startsWith(a.place(a.libraryId + '/'))))
      continue
    const raw = bytes.toString('utf8')
    if (file.endsWith('.jsonl')) {
      for (const row of raw.split('\n')) if (sumIsRight(row)) lines.push(JSON.parse(row))
    } else if (file.includes('/notes/') && sumIsRight(raw)) notes.push(JSON.parse(raw))
  }
  for (const line of inventory.lines) {
    const rivals = lines.filter(
      (found) =>
        (found.library === undefined || found.library === a.libraryId) &&
        found.kind === line.kind &&
        found.id === line.id
    )
    assert.ok(
      rivals.some(
        (found) =>
          (found.change === line.change &&
            found.time === line.time &&
            found.deleted === line.deleted &&
            JSON.stringify(found.data) === JSON.stringify(line.data)) ||
          (line.kind === 'review-settings' && found.time > line.time && found.data.newLimit === 13)
      ),
      `the inventory lost ${line.kind} ${line.change}`
    )
  }
  for (const text of inventory.notes) {
    assert.ok(
      notes.some(
        (found) =>
          (found.library === undefined || found.library === a.libraryId) &&
          found.id === text.id &&
          found.title === text.title &&
          found.body === text.body &&
          found.savedAt === text.savedAt &&
          covers(found.counts, text.counts)
      ) ||
        lines.some(
          (found) =>
            (found.library === undefined || found.library === a.libraryId) &&
            found.kind === 'note-deletion' &&
            found.id === text.id &&
            covers(found.data.counts as Counts, text.counts)
        ),
      `the inventory lost text ${text.id}`
    )
  }
  for (const { paths, bytes } of inventory.files) {
    const allowed = currentOnly ? paths.slice(0, 1) : paths
    const found = await Promise.all(allowed.map(bytesAt))
    assert.ok(
      found.some((value) => value?.equals(bytes)),
      `the inventory lost bytes at ${allowed.join(' or ')}`
    )
  }
}

const atomicWrite = [
  'temporary-written',
  'flushed',
  'renamed',
  'destination-flushed',
  'verified'
] as const
const stops: readonly StopPoint[] = [
  { kind: 'marker', step: 'layout-checked' },
  { kind: 'marker', step: 'layout-written' },
  ...(['note', 'content'] as const).flatMap((kind) => atomicWrite.map((step) => ({ kind, step }))),
  ...(['appended', 'append-flushed', 'verified'] as const).map((step) => ({
    kind: 'log' as const,
    step
  })),
  { kind: 'marker copy', step: 'publication' },
  ...(
    ['temporary-written', 'flushed', 'publication', 'destination-flushed', 'verified'] as const
  ).map((step) => ({ kind: 'content' as const, step, noLinks: true as const })),
  { kind: 'content', step: 'partial copy', noLinks: true },
  { kind: 'source', step: 'before take' },
  { kind: 'source', step: 'taken' },
  { kind: 'second source', step: 'taken' }
]
const everyDiskStep: Exclude<
  DiskStep,
  | (typeof atomicWrite)[number]
  | 'appended'
  | 'append-flushed'
  | 'copied'
  | 'moved'
  | 'layout-checked'
  | 'layout-written'
  | 'taken'
> extends never
  ? true
  : never = true
assert.ok(everyDiskStep)

const childProcess = promisify(execFile)
describe('LF1 layout 1: stop and recover', { concurrency: 4 }, () => {
  for (const stop of stops)
    for (const database of ['same', 'restored', 'none'] as const)
      test(
        `stop at ${stop.kind} / ${stop.step}${stop.noLinks ? ' without hard links' : ''}, then restart with ${database} database`,
        {
          skip:
            (stop.kind === 'source' || stop.kind === 'second source') &&
            process.platform !== 'win32'
        },
        () =>
          withWorld(async (world) => {
            const a = await world.computer('A', { vault: false })
            const seed = await fixture(world, a)
            const markerFile = a.part('vault.json')
            if (stop.kind === 'marker') await put(markerFile, markerBytes(1, a.libraryId))
            const originalMarker = await stat(markerFile, { bigint: true })
            const expected: Inventory = {
              lines: [...seed.lines, seed.superseded].map((line) => ({ ...line, deleted: false })),
              notes: [seed.note, seed.deleted],
              files: [
                { paths: [a.part(seed.image), seed.legacy(seed.image)], bytes: PNG },
                {
                  paths: [
                    a.part(`read-aloud/${seed.audioName}`),
                    seed.legacy(`speech/${seed.audioName}`)
                  ],
                  bytes: seed.mp3
                }
              ]
            }
            const local = database === 'none' ? null : a.createNote('資料庫', 'この端末だけの本文')
            const backup =
              database === 'restored'
                ? await a.engine.backup(path.join(a.directory, 'previous backup'), 1)
                : null
            const work: StopWork = {
              directory: a.directory,
              library: a.libraryId,
              device: a.deviceId,
              root: a.root,
              stop,
              note: seed.note.id,
              content: a.part(seed.image),
              sources: [seed.legacy(seed.image), seed.legacy(`speech/${seed.audioName}`)]
            }
            const request = path.join(world.directory, 'work.json')
            await put(request, JSON.stringify(work))
            a.close()

            const child = await childProcess(
              process.execPath,
              [
                '--require',
                require.resolve('tsx/cjs'),
                path.join(__dirname, 'library-stop-worker.ts'),
                request
              ],
              { timeout: 30_000, encoding: 'utf8', windowsHide: true }
            ).then(
              (result) => ({ ...result, code: 0 }),
              (error) => ({
                code: error.code,
                stdout: String(error.stdout),
                stderr: String(error.stderr)
              })
            )
            assert.equal(child.code, 73, child.stderr)
            const reached = JSON.parse(child.stdout)
            assert.equal(reached.step, stop.step)
            if (stop.kind === 'marker') {
              assert.deepEqual(
                {
                  bytes: await bytesAt(markerFile),
                  inode: (await stat(markerFile, { bigint: true })).ino,
                  names: (await readdir(path.dirname(markerFile))).sort()
                },
                {
                  bytes: markerBytes(stop.step === 'layout-checked' ? 1 : 2, a.libraryId),
                  inode: originalMarker.ino,
                  names: [a.libraryId, 'vault.json'].sort()
                },
                'the marker is whole at interruption and no temporary was made'
              )
            }
            if (stop.step === 'partial copy') {
              assert.equal((await bytesAt(reached.file))?.length, Math.floor(PNG.length / 2))
              await unchanged(work.sources[0], PNG)
            }
            if (stop.noLinks) {
              const published = await bytesAt(work.content)
              assert.ok(
                published === null || published.equals(PNG),
                `the final name must be absent or whole after ${stop.step}; found ${published?.length ?? 0} of ${PNG.length} bytes`
              )
            }
            if (stop.kind === 'second source') {
              assert.deepEqual([...reached.taken].sort(), [...work.sources].sort())
              assert.equal(reached.file, reached.taken[1])
            }
            await allAccountedFor(a, expected)
            if (database !== 'same') {
              for (const end of ['', '-wal', '-shm'])
                await rm(a.databaseFile + end, { force: true })
              if (backup) await copyFile(backup, a.databaseFile)
            }
            await a.open(undefined, work.library)
            const files = createDiskFiles()
            const state = await inspectVault(files, a.root, work.library)
            if (state.kind === 'older')
              assert.equal(await convertVault(files, a.root, work.library), true)
            else assert.equal(state.kind, 'ours')
            if (stop.kind === 'marker') await unchanged(markerFile, markerBytes(2, work.library))
            const pass = libraryAt(a, [], confirmedDrive)
            await withDiskFaults({ noLinks: stop.noLinks }, async () => {
              for (let count = 0; count < 4; count++) {
                assert.equal((await pass.pass({ full: true })).state, 'ours')
                await allAccountedFor(a, expected)
              }
            })
            await allAccountedFor(a, expected, true)
            assert.equal(a.limit(), 13)
            assert.deepEqual(
              a.texts(),
              (local ? ['昔の本文', 'この端末だけの本文'] : ['昔の本文']).sort()
            )
            if (local) assert.equal((await a.currentFile(local)).body, bodyOf('この端末だけの本文'))
          })
      )
})

test('LF1 layout 1: publication without hard links never replaces a competing file', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { vault: false })
    const seed = await fixture(world, a)
    const target = a.part(seed.image)
    const source = seed.legacy(seed.image)
    const other = Buffer.from('another writer won this final name')
    let arrived = false
    const disk = createDiskFiles((step, file) => {
      if (step === 'flushed' && file === target && !arrived) {
        writeFileSync(file, other, { flag: 'wx' })
        arrived = true
      }
    })
    assert.equal(await convertVault(disk, a.root, a.libraryId), true)
    await withDiskFaults({ noLinks: true }, async () => {
      const pass = libraryAt(a, [], confirmedDrive, disk)
      await pass.pass({ full: true })
      assert.ok(arrived, 'another file arrived after the temporary was flushed')
      await unchanged(target, other)
      await unchanged(source, PNG)
      await rm(target)
      await pass.pass({ full: true })
      await unchanged(target, PNG)
      if (process.platform === 'win32') assert.equal(await bytesAt(source), null)
    })
  }))
