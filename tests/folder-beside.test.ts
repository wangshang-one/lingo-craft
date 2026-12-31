import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { createDiskFiles, inspectVault, startVault } from '../src/main/folder'
import {
  DAY,
  PART,
  bodyOf,
  folderHoldsAll,
  isTemporary,
  lineText,
  nameOfCounts,
  noteFileText,
  placeOf,
  printOf,
  put,
  savedFrom,
  settle,
  treeOf,
  withWorld,
  type Computer,
  type NoteFile,
  type World
} from './folder-support'

// One folder (0136): "A library reads, writes and removes only in the folder with its own id. A
// drive brings files one by one, so notes of another library can come before the marker that
// names it; they lie in its own folder and are never taken in here." What lies elsewhere in
// `Lingo Craft/` is an unknown file. (Every test of folder-*.test.ts checks at its end, too, that
// the disk was asked for nothing but the marker and the folder of the own library.)

const old = new Date('2020-02-02T02:02:02.000Z')
const printed = async (root: string) => printOf(await treeOf(root), true)
// The file of a note, wherever in `Lingo Craft/` the program wrote it: the name in its folder.
async function lying(computer: Computer, id: string): Promise<NoteFile & { file: string }> {
  for (const [name, { bytes }] of await treeOf(path.join(computer.root, PART))) {
    const file = new RegExp(`(?:^|/)(notes/${id}/[^/]+)$`).exec(name)?.[1]
    if (file && !isTemporary(file)) return { ...JSON.parse(bytes.toString()), file }
  }
  throw new Error('The program wrote no file for the note')
}
// Two libraries, each with a folder of its own and one of everything in it.
async function two(world: World) {
  const [a, b] = [await world.computer('A'), await world.computer('B')]
  for (const [computer, sign] of [
    [a, '甲'],
    [b, '乙']
  ] as const) {
    const id = computer.createNote(sign, `${sign}の本文`)
    computer.saveExample(computer.saveWord(`${sign}語`), `${sign}の例文。`)
    computer.setLimit(sign === '甲' ? 7 : 31)
    computer.trashNote(computer.createNote(sign, `${sign}の捨てた本文`))
    computer.purgeNote(computer.createNote(sign, `${sign}の消した本文`))
    await settle(computer)
    assert.ok(await lying(computer, id))
  }
  return { a, b }
}
// The drive brings what the program of B wrote, wherever it wrote it, but not yet the marker.
async function filesCome(from: Computer, to: Computer): Promise<string[]> {
  const names: string[] = []
  for (const [name, { bytes }] of await treeOf(path.join(from.root, PART))) {
    if (name === 'vault.json') continue
    names.push(`${PART}/${name}`)
    await put(path.join(to.root, PART, name), bytes, old)
  }
  assert.ok(names.length >= 3, 'notes and a log of B')
  return names
}
async function only(root: string, names: readonly string[]) {
  const print = await printed(root)
  return Object.fromEntries(names.map((name) => [name, print[name]]))
}

test('F1 the files of another library come while the marker names this one: nothing of them is taken in, changed or removed', () =>
  withWorld(async (world) => {
    const { a, b } = await two(world)
    const theirs = await filesCome(b, a)
    const before = await only(a.root, theirs)
    for (const when of ['at once', 'when all is read again', 'after a restart', 'on another day']) {
      if (when === 'after a restart') await a.restart()
      if (when === 'on another day') world.tick(3 * DAY)
      const shown = a.look()
      const { state, skipped, notes, other, copies, waiting } = await a.folder.pass({
        full: when === 'when all is read again'
      })
      assert.deepEqual(a.look(), shown, `${when}: nothing of B comes into A`)
      assert.deepEqual(
        [state, waiting, skipped, notes, other, copies],
        ['ours', 0, [], [], false, []]
      )
      assert.deepEqual(await only(a.root, theirs), before, `${when}: B is as it came`)
    }
    a.createNote('甲', '続きの本文')
    await settle(a)
    assert.deepEqual(await only(a.root, theirs), before)
    await folderHoldsAll(a, 'fresh')
  }))

test('F1 the marker of another library comes before its files, or after them: this one writes nothing more, and the other finds its own', () =>
  withWorld(async (world) => {
    const { a, b } = await two(world)
    const marker = await readFile(b.part('vault.json'))
    const mine = await a.content()
    a.createNote('甲', '待つ本文')
    a.saveWord('待つ')
    await put(a.part('vault.json'), marker)
    const refused = async (what: string) => {
      const before = await printed(a.root)
      const texts = a.texts()
      const report = await a.folder.pass({ full: true })
      assert.equal(report.state, 'other', what)
      assert.ok(report.waiting >= 2, 'what waits goes on waiting')
      assert.deepEqual(a.texts(), texts, `${what}: nothing of B comes into A`)
      assert.deepEqual(await printed(a.root), before, `${what}: nothing is written or removed`)
    }
    await refused('the marker alone')
    await filesCome(b, a)
    await refused('the marker and the files')

    // B on another computer opens the same folder, in which that of A still lies.
    const root = path.join(world.directory, 'C', 'cloud')
    for (const [name, { bytes, modified }] of await treeOf(a.root))
      await put(path.join(root, name), bytes, new Date(modified))
    const c = await world.computer('C', { library: b.libraryId, root })
    await settle(c)
    assert.deepEqual(c.look(), b.look(), 'B has all of its own and nothing of A')
    c.createNote('乙', '乙の続き')
    c.purgeNote(c.notes().find(({ text }) => text === '乙の本文')!.id)
    await settle(c)
    for (const { file, raw } of mine.notes)
      assert.equal(
        await readFile(path.join(root, placeOf(a.libraryId, file)), 'utf8'),
        raw,
        'A stays as it was'
      )
    // The marker of A is there again, and A goes on beside B.
    await put(
      path.join(root, PART, 'vault.json'),
      JSON.stringify({ layout: 1, library: a.libraryId })
    )
    const there = await printed(path.join(root, placeOf(b.libraryId)))
    a.root = root
    await a.restart()
    await settle(a)
    assert.deepEqual(a.texts(), ['待つ本文', '甲の捨てた本文', '甲の本文'].sort())
    assert.deepEqual(await printed(path.join(root, placeOf(b.libraryId))), there, 'B stays')
    await folderHoldsAll(a, 'fresh')
  }))

// Files as they lay before there was a folder for each library, and as another program could
// put them there: whole ones, that speak of the notes of this library.
async function direct(world: World, a: Computer, id: string): Promise<string[]> {
  const { file, sum: _, ...mine } = await lying(a, id)
  const counts = { ...mine.counts, [world.newId()]: 1 }
  const time = world.iso(60_000)
  const line = { id, change: world.newId(), time }
  const files = {
    // The own text of today under its own name, and one that goes on from it.
    [file]: noteFileText(mine),
    [`notes/${id}/${nameOfCounts(counts)}`]: noteFileText(
      savedFrom(mine, { counts, savedAt: time, body: bodyOf('よその続き') })
    ),
    [`records/${a.id}/2026-12.jsonl`]: `${lineText({ ...line, kind: 'note', data: { trashed: true } })}\n`,
    'records/x/2026-12.jsonl': `${lineText({
      ...line,
      kind: 'note-deletion',
      data: { counts, from: null }
    })}\n`,
    [`notes/${id}/.~${world.newId()}.json.${world.newId()}.tmp`]: 'half a text',
    [`records/x/.~1.jsonl.${world.newId()}.tmp`]: 'half a line',
    [`.~vault.json.${world.newId()}.tmp`]: '{"layo'
  }
  for (const [name, content] of Object.entries(files))
    await put(path.join(a.root, PART, name), content, old)
  return Object.keys(files).map((name) => `${PART}/${name}`)
}

test('F1 files directly in Lingo Craft/notes and Lingo Craft/records are neither read nor changed nor removed', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '自分の本文')
    await a.pass()
    const names = await direct(world, a, id)
    const before = await only(a.root, names)
    const same = async (what: string) =>
      assert.deepEqual(await only(a.root, names), before, `${what}: they stay as they are`)
    const { skipped } = await a.pass({ full: true })
    assert.deepEqual(
      [a.notes().map(({ text, trashed }) => [text, trashed]), skipped],
      [[['自分の本文', false]], []],
      'nothing of them is taken in'
    )
    await same('a pass')
    a.editNote(id, '次の本文')
    world.tick(3 * DAY)
    await settle(a)
    await same('the next text, and the clean-up of another day')

    await rm(a.part('vault.json'))
    assert.equal((await a.folder.pass()).state, 'arriving')
    assert.equal(await a.folder.putVaultBack(), true, 'they are no folder of another library')
    await a.pass()
    await same('the marker put back')
    assert.deepEqual(a.texts(), ['次の本文'])

    // The own file goes with its note, but not the one that has its name elsewhere.
    const own = await a.currentFile(id)
    a.purgeNote(id)
    await settle(a)
    assert.equal(existsSync(a.part(own.file)), false, 'the own file goes')
    await same('the note deleted for good')
  }))

test('F1 the marker is not put back while the folder of another library lies there', () =>
  withWorld(async (world) => {
    const { a, b } = await two(world)
    const theirs = await filesCome(b, a)
    const texts = a.texts()
    await rm(a.part('vault.json'))
    for (const mine of ['with the own folder', 'with nothing of the own']) {
      if (mine === 'with nothing of the own') await rm(a.part(), { recursive: true })
      const before = await printed(a.root)
      assert.equal((await a.folder.pass()).state, 'arriving', mine)
      assert.equal(await a.folder.putVaultBack(), false, `${mine}: its marker can be on the way`)
      assert.equal((await a.folder.pass({ full: true })).state, 'arriving')
      assert.deepEqual(await printed(a.root), before, `${mine}: nothing is written`)
    }
    for (const name of theirs) await rm(path.join(a.root, name))
    await rm(path.join(a.root, placeOf(b.libraryId)), { recursive: true, force: true })
    assert.equal(await a.folder.putVaultBack(), true, 'it has gone again')
    await settle(a)
    assert.deepEqual(a.texts(), texts)
    await folderHoldsAll(a, 'fresh')
  }))

// Decision 13 makes no exception for a folder without files: a drive makes the folder first.
test('F1 the marker is not put back while the empty folder of another library lies there', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.createNote('甲', '甲の本文')
    await settle(a)
    const texts = a.texts()
    const theirs = path.join(a.root, placeOf(world.newId()))
    await rm(a.part('vault.json'))
    for (const inside of ['', 'notes', 'records']) {
      await mkdir(path.join(theirs, inside), { recursive: true })
      const before = await printed(a.root)
      const what = inside || 'nothing'
      assert.equal(await a.folder.putVaultBack(), false, `${what} in it`)
      assert.equal((await a.folder.pass({ full: true })).state, 'arriving')
      assert.equal(existsSync(a.part('vault.json')), false)
      assert.deepEqual(await printed(a.root), before, `${what} in it: nothing is written`)
    }
    await rm(theirs, { recursive: true })
    assert.equal(await a.folder.putVaultBack(), true, 'it has gone again')
    await settle(a)
    assert.deepEqual(a.texts(), texts)
    await folderHoldsAll(a, 'fresh')
  }))

test('F2 "Start here" is refused where files lie directly in notes or records, or the folder of a library', () =>
  withWorld(async (world) => {
    const files = createDiskFiles()
    for (const [place, name] of [
      'notes/n/x.json',
      'records/c/2026-12.jsonl',
      `${world.newId()}/notes/n/x.json`,
      `${world.newId()}/records/c/2026-12.jsonl`
    ].entries()) {
      const root = path.join(world.directory, `used ${place}`)
      await put(path.join(root, PART, name), '{"cut":')
      const before = await printed(root)
      assert.deepEqual(await inspectVault(files, root, world.newId()), { kind: 'arriving' }, name)
      assert.equal(await startVault(files, root, world.newId()), false, name)
      assert.deepEqual(await printed(root), before, `${name}: nothing is written`)
    }
  }))
