import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { createFolderStore } from '../src/main/database/folder-store'
import { createFolder } from '../src/main/folder'
import {
  folderHoldsAll,
  isRecords,
  lineText,
  put,
  removeLogs,
  rest,
  sameEverywhere,
  withWorld,
  type Computer,
  type World
} from './folder-support'

// One folder (0136), package 1b: what arrives from the folder removes no version of a look
// that a newer program wrote and this one does not understand. A final deletion of the
// dictionary takes all its versions, a 21st look the oldest one. Such a line waits whole:
// nothing of it is done, it is kept, and all else that came with it is done.

const VERSION = 'dictionary-style-version'
const styleOf = (color: string) => ({ css: `.entry { color: ${color}; }` })

// A program that does not understand these lines, and all others. `understood` of the store
// speaks of a whole kind; here one version must be unknown while another one of the same kind
// arrives and is understood, and no format of today is unknown to the program of today. So the
// store is told, for the time of a question, that it does not know the kind.
function without(a: Computer, ...unknown: string[]) {
  const levels: Record<string, number> = {}
  const kinds = unknown.map((raw) => (JSON.parse(raw) as { kind: string }).kind)
  const batches: string[][] = []
  const during = <T>(hidden: readonly string[], ask: () => T): T => {
    for (const kind of hidden) levels[kind] = 0
    try {
      return ask()
    } finally {
      for (const kind of hidden) delete levels[kind]
    }
  }
  const store = createFolderStore(a.engine, {
    newId: a.world.newId,
    now: a.now,
    understood: levels
  })
  a.folder = createFolder({
    files: a.files,
    images: path.join(a.directory, 'objects'),
    root: a.root,
    now: a.now,
    store: {
      ...store,
      validate: (item, text) =>
        during(
          'kind' in item && unknown.includes(lineText({ ...item, library: a.libraryId }))
            ? [item.kind]
            : [],
          () => store.validate(item, text)
        ),
      // Of these kinds nothing else is held in these tests.
      resume: (changes) => during(kinds, () => store.resume(changes)),
      intake: (batch, last, changes) => {
        batches.push(batch.map(({ raw }) => raw))
        store.intake(batch, last, changes)
      }
    }
  })
  return batches
}

// All that is stored of the dictionary itself and of its versions.
const stored = (a: Computer, id: string) => ({
  dictionary: a.sql('SELECT * FROM dictionaries WHERE id = ?', id),
  versions: a.sql(
    'SELECT * FROM dictionary_style_versions WHERE dictionary_id = ? ORDER BY id',
    id
  ),
  lines: a.sql(
    `SELECT kind, id, item FROM folder_rows WHERE (kind = 'dictionary' AND id = ?)
     OR (kind = '${VERSION}' AND json_extract(item, '$.data.dictionaryId') = ?) ORDER BY kind, id`,
    id,
    id
  )
})
// What waits, but for the forms this program knows of what is held: they wait with it when all
// is read again.
const waitingLines = (a: Computer) =>
  a
    .sql<{ raw: string }>(
      `SELECT raw FROM folder_inputs i WHERE NOT EXISTS (SELECT 1 FROM folder_newer n
       WHERE n.kind = i.kind AND n.id = i.id AND json_extract(i.raw, '$.deleted') = 0) ORDER BY raw`
    )
    .map(({ raw }) => raw)
const heldLines = (a: Computer) =>
  a.sql<{ raw: string }>('SELECT raw FROM folder_newer ORDER BY raw').map(({ raw }) => raw)

// The versions, the oldest first.
const versionsOf = (a: Computer, id: string) =>
  a
    .sql<{ id: string }>(
      'SELECT id FROM dictionary_style_versions WHERE dictionary_id = ? ORDER BY saved_at, id',
      id
    )
    .map((row) => row.id)

// The same version (or dictionary) as a later program writes it.
async function writtenLater(a: Computer, kind: string, id: string) {
  const line = (await a.content()).lines.find((line) => line.kind === kind && line.id === id)!
  return lineText({
    library: a.libraryId,
    ...line,
    time: new Date(Date.parse(line.time) + 1).toISOString(),
    data: { ...line.data, later: 'more' }
  })
}

// Two computers that show the same: a dictionary with so many looks, and another one with two.
async function begin(world: World, looks: number) {
  const { a, b, drive } = await world.pair((a) => {
    const id = a.addDictionary('甲')
    for (let look = 0; look < looks; look++) a.saveLook(id, styleOf(`rgb(${look} 0 0)`))
    const other = a.addDictionary('乙')
    a.saveLook(other, styleOf('green'))
    a.saveLook(other, styleOf('blue'))
  })
  const named = (title: string) =>
    a.sql<{ id: string }>('SELECT id FROM dictionaries WHERE title = ?', title)[0].id
  const [id, other] = [named('甲'), named('乙')]
  assert.equal(versionsOf(a, id).length, looks)
  sameEverywhere(a, b)
  return { a, b, drive, id, other }
}
async function hold(a: Computer, ...raws: string[]) {
  const batches = without(a, ...raws)
  await put(a.part('dictionaries/index/x-later.jsonl'), raws.map((raw) => `${raw}\n`).join(''))
  await a.pass()
  assert.deepEqual(heldLines(a), [...raws].sort(), 'only what this program does not know is held')
  return batches
}

const CHANGES = {
  'a final deletion of the dictionary': {
    looks: 2,
    kind: 'dictionary',
    act: (b: Computer, id: string) => b.purgeDictionary(id),
    after: (a: Computer, id: string) => {
      assert.deepEqual(versionsOf(a, id), [], 'no version is left')
      assert.ok(!a.dictionaryTitles().includes('甲'))
    }
  },
  'a 21st look': {
    looks: 20,
    kind: VERSION,
    act: (b: Computer, id: string) => void b.saveLook(id, styleOf('red')),
    after: (a: Computer, id: string) => assert.equal(versionsOf(a, id).length, 20)
  }
} as const

for (const [what, { looks, kind, act, after }] of Object.entries(CHANGES)) {
  test(`T7 ${what} arrives while a version it takes is of a newer program: it waits whole, all else is done, and the update does it`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, other } = await begin(world, looks)
      const [oldest] = versionsOf(a, id)
      const later = await writtenLater(a, VERSION, oldest)
      const batches = await hold(a, later)
      const before = stored(a, id)

      b.saveWord('前')
      act(b, id)
      b.saveExample(b.saveWord('後'), '後の例文。')
      b.purgeDictionary(other)
      await b.pass()
      const line = (await b.content()).lines
        .filter((line) => line.kind === kind && (line.id === id || line.data.dictionaryId === id))
        .sort((x, y) => (x.time < y.time ? -1 : 1))
        .at(-1)!
      batches.length = 0
      const bracketed = (await b.content()).lines
      const words = bracketed.filter(
        ({ file }) => file.startsWith('learning/words/') && file.endsWith(`.${b.id}.jsonl`)
      )
      assert.ok(words.length > 1)
      await drive.deliver((changes) => changes.filter(({ file }) => file !== a.place(line.file)))
      // Deliver one mixed log deliberately. Layout 2 routes the regular writers
      // separately, but the reader must still settle both kinds in one batch.
      const own = bracketed.filter(({ file }) => file === line.file)
      await put(
        a.part(line.file),
        [words[0], ...own, words.at(-1)!].map(({ raw }) => raw + '\n').join('')
      )
      await a.pass()
      const batch = batches.find((raws) => raws.includes(line.raw))!
      const place = batch.indexOf(line.raw)
      assert.ok(place > 0 && place < batch.length - 1, 'it came in the middle of one batch')

      const untouched = (when: string) => {
        assert.deepEqual(stored(a, id), before, `${when}: nothing of the line is done`)
        assert.deepEqual(waitingLines(a), [line.raw], `${when}: the line is kept, and it alone`)
        assert.deepEqual(heldLines(a), [later], `${when}: what is not understood is kept`)
        assert.ok(a.dictionaryTitles().includes('甲'), `${when}: the dictionary is there`)
        assert.deepEqual(a.headwords(), ['前', '後'].sort(), `${when}: the words are there`)
        assert.equal(a.sql('SELECT id FROM word_examples WHERE deleted = 0').length, 1, when)
        assert.ok(!a.dictionaryTitles().includes('乙'), `${when}: the other deletion is done`)
        assert.deepEqual(versionsOf(a, other), [], `${when}: with its versions`)
      }
      untouched('as it comes')
      assert.equal((await a.pass()).waiting, 0)
      untouched('at the next look')
      a.saveWord('自分')
      await a.pass()
      a.unsaveWord(a.words.list().find((word) => word.headword === '自分')!.entryId)
      await a.pass({ full: true })
      untouched('when all is read again')
      const files = await a.tree()
      await removeLogs(a)
      await a.pass({ full: true })
      untouched('with the files gone')
      await a.restart()
      without(a, later)
      await a.pass()
      untouched('after a restart')
      for (const [name, { bytes, modified }] of files)
        if (isRecords(name)) await put(`${a.root}/${name}`, bytes, new Date(modified))

      await a.restart()
      await rest(drive, a, b)
      assert.deepEqual([heldLines(a), waitingLines(a)], [[], []], 'the update takes both in')
      after(a, id)
      assert.ok(!versionsOf(a, id).includes(oldest), 'the oldest version is gone')
      sameEverywhere(a, b)
      await folderHoldsAll(a, 'fresh')
    }))
}

test('T7 a final deletion that waits behind a hold of the dictionary itself waits on for the version', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await begin(world, 2)
    const version = await writtenLater(a, VERSION, versionsOf(a, id)[0])
    const dictionary = await writtenLater(a, 'dictionary', id)
    await hold(a, version, dictionary)
    b.purgeDictionary(id)
    await b.pass()
    const line = (await b.content()).lines.find((line) => line.id === id && line.deleted)!
    await drive.deliver()
    await a.pass()
    assert.deepEqual(waitingLines(a), [line.raw])
    const { versions } = stored(a, id)
    assert.equal(versions.length, 2)

    // An update that knows the dictionary, and still not the version.
    await a.restart()
    without(a, version)
    b.saveWord('後')
    await b.pass()
    await drive.deliver()
    for (const full of [false, true]) {
      await a.pass({ full })
      assert.deepEqual(heldLines(a), [version])
      assert.deepEqual(waitingLines(a), [line.raw], 'only the deletion waits')
      assert.deepEqual(stored(a, id).versions, versions, 'no version is gone')
      assert.ok(a.dictionaryTitles().includes('甲'), 'the dictionary is there')
      assert.deepEqual(a.headwords(), ['後'], 'the rest is done')
    }

    await a.restart()
    await rest(drive, a, b)
    assert.deepEqual([heldLines(a), waitingLines(a), versionsOf(a, id)], [[], [], []])
    sameEverywhere(a, b)
    await folderHoldsAll(a, 'fresh')
  }))

test('T7 a 21st look that takes another version than the one held is done at once', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await begin(world, 20)
    const [oldest, second] = versionsOf(a, id)
    const later = await writtenLater(a, VERSION, second)
    await hold(a, later)
    b.saveLook(id, styleOf('red'))
    await b.pass()
    await drive.deliver()
    await a.pass()
    assert.deepEqual([heldLines(a), waitingLines(a)], [[later], []])
    const now = versionsOf(a, id)
    assert.equal(now.length, 20)
    assert.ok(!now.includes(oldest) && now.includes(second))
    assert.deepEqual(now, versionsOf(b, id))
  }))

for (const [what, { looks, act, after }] of Object.entries(CHANGES))
  test(`T7 ${what} with no version of the dictionary held is done as it comes`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, other } = await begin(world, looks)
      // What is held belongs to another dictionary.
      const later = await writtenLater(a, VERSION, versionsOf(a, other)[0])
      await hold(a, later)
      const [oldest] = versionsOf(a, id)
      act(b, id)
      await b.pass()
      await drive.deliver()
      await a.pass()
      assert.deepEqual([heldLines(a), waitingLines(a)], [[later], []], 'nothing of it waits')
      after(a, id)
      assert.ok(!versionsOf(a, id).includes(oldest))
      assert.equal(versionsOf(a, other).length, 2, 'the other dictionary stays as it is')
      assert.deepEqual(a.dictionaryTitles(), b.dictionaryTitles())
    }))
