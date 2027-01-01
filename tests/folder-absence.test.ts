import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { computerId, newComputer } from '../src/main/database/folder-store'
import { APPLICATION_ID, migrations } from '../src/main/database/migrations'
import {
  bodyOf,
  copyFolder,
  DAY,
  Drive,
  folderHoldsAll,
  isOwnTemporary,
  lineText,
  lockReading,
  openPlain,
  PART,
  printOf,
  removeLogs,
  isRecords,
  put,
  randomFrom,
  rebuilt,
  rest,
  sameEverywhere,
  shuffled,
  textOf,
  treeOf,
  unlock,
  vanishing,
  withWorld,
  type Computer,
  type FoundLine,
  type FoundNote,
  type World
} from './folder-support'

// One folder (0136), package 1a. T4: absence deletes nothing. T8: the user's own files
// are never touched. T9: a database built from the folder equals the old one.

// The one line of edits in which the first is ahead of the second.
function lineOf(first: FoundNote, second: FoundNote): string {
  const keys = Object.keys(first.counts).filter(
    (key) => first.counts[key] > (second.counts[key] ?? 0)
  )
  assert.equal(keys.length, 1, 'one line of edits')
  return keys[0]
}

async function full(world: World) {
  const { a, b, drive } = await world.pair()
  const material = await a.addMaterial('本.pdf')
  const source = {
    resourceId: material.resourceId,
    assetId: material.assetId,
    edition: material.edition,
    anchor: { kind: 'pdf-text', page: 3, text: '桜の庭', rects: [[0.1, 0.1, 0.2, 0.1]] }
  }
  const word = a.saveWord('桜', 1000, source)
  a.saveExample(word, '桜が咲く。')
  a.deleteExample(a.saveExample(word, '消した例文。'))
  a.unsaveWord(a.saveWord('梅', 1001))
  a.answer(word, 3)
  await a.readTo(material.resourceId, 4)
  const dictionaries = ['一', '二', '三'].map((title) => a.addDictionary(title))
  a.saveLook(dictionaries[0], { css: 'a{}' })
  a.saveLook(dictionaries[0], { css: 'b{}' })
  const note = a.createNote('題', '本文', [a.addImage('note.png')])
  a.trashNote(a.createNote('ごみ箱', 'ごみ箱の本文'))
  const forever = a.createNote('消した', '消した本文')
  await rest(drive, a, b)
  world.tick(DAY)
  b.purgeNote(forever)
  b.changeDictionary({ kind: 'move', id: dictionaries[2], direction: 'up' })
  b.purgeDictionary(dictionaries[1])
  b.setLimit(7)
  b.undo(b.answer(word, 1))
  b.answer(word, 2, { sequence: 2 })
  b.editNote(note, '本文 B')
  b.speak('桜', { kind: 'failed', error: 'network' })
  b.speak('桜の庭', {
    kind: 'assessed',
    engine: 'test-engine',
    result: {
      pronunciation: 86.3,
      accuracy: 82.5,
      fluency: 90,
      completeness: null,
      recognized: '桜の庭',
      words: [{ word: '桜', accuracy: 41, errorType: 'Mispronunciation' }]
    }
  })
  await rest(drive, a, b)
  sameEverywhere(a, b)
  return { a, b, drive, word, note, dictionaries, material }
}

// --- T4 ---------------------------------------------------------------------------

const missing: Record<string, (a: Computer, note: string) => Promise<void>> = {
  'one version of a note': async (a, note) => {
    await rm(a.part((await a.currentFile(note)).file))
  },
  'all of notes': async (a) => {
    for (const name of await readdir(a.part('notes')))
      if (name !== 'index') await rm(a.part(`notes/${name}`), { recursive: true })
  },
  'a month of records': async (a) => {
    for (const file of (await a.tree()).keys())
      if (isRecords(file) && path.posix.basename(file).startsWith('2026-12.'))
        await rm(path.join(a.root, file))
  },
  'all records': removeLogs,
  'everything but vault.json': async (a) => {
    for (const name of await readdir(a.part()))
      if (name !== 'vault.json') await rm(a.part(name), { recursive: true })
  },
  'half of a note file': async (a, note) => {
    const file = await a.currentFile(note)
    await put(a.part(file.file), Buffer.from(file.raw).subarray(0, 200))
  }
}
for (const [what, take] of Object.entries(missing))
  for (const first of ['A', 'B'] as const)
    test(`T4 missing: ${what}; nothing is deleted, and it is written again; first ${first}`, () =>
      withWorld(async (world) => {
        const { a, b, drive, note, word } = await full(world)
        const shown = a.look()
        const before = (await a.content()).lines
        await take(a, note)
        const order = first === 'A' ? [a, b] : [b, a]
        // The removal reaches the other computer before anybody looks.
        await drive.deliver()
        for (const computer of order) {
          const report = await computer.pass()
          assert.deepEqual([report.notes, report.other, report.copies], [[], false, []])
          assert.deepEqual(computer.look(), shown, `${computer.name}: nothing is lost here`)
        }
        await rest(drive, ...order)
        for (const computer of order) {
          assert.deepEqual(computer.look(), shown)
          await folderHoldsAll(computer, `fresh ${computer.name}`)
        }
        const after = new Set((await a.content()).lines.map((line) => line.raw))
        for (const line of counting(before))
          assert.ok(after.has(line), `written again with its id and its time: ${line}`)
        // Both go on.
        a.editNote(note, '続き A')
        a.saveExample(word, '続き。')
        await rest(drive, ...order)
        b.editNote(note, '続き B')
        await rest(drive, ...order)
        sameEverywhere(a, b)
        assert.ok(a.texts().includes('続き B') && !a.texts().includes('本文 B'))
      }))
// Of these lines the ones that must be in the folder again: the last one of each
// record; of an exercise the first, of a deletion each one, of a deleted note no trash
// state.
function counting(lines: readonly FoundLine[]): string[] {
  const deleted = new Set(lines.filter((l) => l.kind === 'note-deletion').map(({ id }) => id))
  return lines
    .filter((line) => !(line.kind === 'note' && deleted.has(line.id)))
    .filter(
      (line) =>
        line.kind === 'note-deletion' ||
        !lines.some(
          (other) =>
            other.kind === line.kind &&
            other.id === line.id &&
            (line.kind === 'exercise' ? other.time < line.time : other.time > line.time)
        )
    )
    .map((line) => line.raw)
}

test('T4 everything is gone, vault.json too: nothing is deleted here and nothing is written', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await full(world)
    const shown = a.look()
    await rm(path.join(a.root, PART), { recursive: true })
    await drive.deliver()
    for (const computer of [a, b, a]) {
      const report = await computer.folder.pass()
      // Whether empty folders that are left count as something is not said.
      assert.ok(['none', 'arriving'].includes(report.state), report.state)
      assert.deepEqual([...(await computer.tree()).keys()], [])
      assert.deepEqual(computer.look(), shown)
    }
    assert.equal(await b.folder.putVaultBack(), true)
    await b.pass()
    await rest(drive, a, b)
    assert.deepEqual([a.look(), b.look()], [shown, shown])
    await folderHoldsAll(a, 'fresh')
  }))

test('T4 a file that cannot be opened holds up only the filling up', () =>
  withWorld(async (world) => {
    const { a, b, drive, note, word } = await full(world)
    const trashed = a.notes().find((seen) => seen.trashed)!
    const lost = await a.currentFile(trashed.id)
    await rm(a.part(lost.file))
    b.saveExample(word, '届いた例文。')
    const come = b.createNote('来た', '届いた本文')
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    await rm(a.part(lost.file), { force: true })
    a.editNote(note, '自分の続き')
    a.saveExample(word, '自分の例文。')
    // The locked file is a foreign one that has just come.
    const locked = a.place('learning/words/locked-1.jsonl')
    await put(
      path.join(a.root, locked),
      `${lineText({
        library: a.libraryId,
        kind: 'review-settings',
        id: a.sql<{ id: string }>('SELECT id FROM review_settings')[0].id,
        change: world.newId(),
        time: world.iso(5000),
        data: { newLimit: 33 }
      })}\n`
    )
    lockReading(a, (file) => file === locked)
    for (let time = 0; time < 2; time++) {
      const report = await a.pass()
      assert.ok(
        report.skipped.some(({ file, reason }) => reason === 'unopened' && file.endsWith('1.jsonl'))
      )
      assert.equal(report.waiting, 0, 'the own changes are written')
      assert.ok(a.wordExamples(word).includes('届いた例文。'), 'the others are taken in')
      assert.ok(a.notes().some((seen) => seen.id === come))
      assert.deepEqual(await a.noteFiles(trashed.id), [], 'nothing is filled up')
      assert.equal(a.limit(), 7)
    }
    assert.equal((await a.currentFile(note)).body.includes('自分の続き'), true)
    unlock(a)
    await a.pass()
    assert.equal(a.limit(), 33, 'read as soon as it can be opened, with the same size and time')
    assert.equal((await a.currentFile(trashed.id)).raw, lost.raw, 'and now it is filled up')
    await rest(drive, a, b)
    sameEverywhere(a, b)
  }))

test('T4 lost records are written again by the pass that can open every file again', () =>
  withWorld(async (world) => {
    const { a, note } = await full(world)
    // The order of the lines says nothing: the files are read in the order of the computers.
    const own = counting((await a.content()).lines).sort()
    const { file } = await a.currentFile(note)
    lockReading(a, (other) => other === a.place(file))
    await removeLogs(a)
    for (let time = 0; time < 2; time++) {
      const { skipped } = await a.pass({ full: !time })
      assert.ok(skipped.some(({ reason }) => reason === 'unopened'))
      assert.deepEqual((await a.content()).lines, [], 'nothing is filled up')
    }
    unlock(a)
    await a.pass()
    assert.deepEqual(counting((await a.content()).lines).sort(), own)
  }))

// A locked file, one without the right to read, and what the disk says of a file that a
// cloud drive cannot bring now.
for (const code of ['EBUSY', 'EACCES', 'UNKNOWN'])
  test(`T4 a note file that cannot be opened (${code}) is not taken for missing or for older`, () =>
    withWorld(async (world) => {
      const { a, b, drive, note } = await full(world)
      b.editNote(note, '新しい本文')
      await b.pass()
      await drive.deliver()
      const file = await a.fileWith(note, '新しい本文')
      lockReading(a, (name) => name.endsWith(file.name), code)
      a.forget()
      const report = await a.pass()
      assert.ok(report.skipped.some(({ reason }) => reason === 'unopened'))
      assert.deepEqual(a.changed('remove'), [])
      assert.ok(a.texts().includes('本文 B'), 'what is here stays')
      assert.deepEqual(a.changed('replace'), [], 'and nothing is filled up')
      unlock(a)
      await a.pass()
      assert.ok(a.texts().includes('新しい本文') && !a.texts().includes('本文 B'))
      await rest(drive, a, b)
      sameEverywhere(a, b)
    }))

// --- T8 ---------------------------------------------------------------------------

test('T8 the files of the user and unknown files are the same after everything', () =>
  withWorld(async (world) => {
    const old = new Date('2020-02-02T02:02:02.000Z')
    const { a, b, drive, note } = await full(world)
    const strangers = [
      '本.pdf',
      '音声/第一課 😀.mp3',
      '.~mine.tmp',
      'notes/mine.json',
      `${PART}/read me.txt`,
      `${PART}/.~draft.tmp`,
      a.place('learning/words/.~draft.tmp'),
      a.place(`notes/${note}/.~draft.tmp`),
      a.place(`notes/${note}/.~old.json.tmp`),
      `${PART}/desktop.ini`,
      a.place('notes/mine.txt'),
      a.place(`notes/${note}/picture.png`),
      a.place(`notes/${note}/mine.tmp`),
      a.place('notes/folder of mine/draft.json.bak'),
      a.place('learning/words/mine.txt'),
      a.place(`learning/words/2026-12.${a.id}.jsonl.bak`),
      a.place('images/x.png'),
      a.place('dictionaries/d/x.mdx'),
      a.place('recordings/kept/x.wav'),
      a.place('read-aloud/x.mp3'),
      a.place('later version/anything.json')
    ]
    const copy = a.notes().find((seen) => seen.trashed)!.id
    strangers.push(a.place(`notes/${copy}/unknown.txt`))
    for (const computer of [a, b])
      for (const name of strangers) await put(path.join(computer.root, name), `mine: ${name}`, old)
    const mine = async (computer: Computer) => {
      const tree = await computer.tree()
      for (const name of strangers) assert.ok(tree.has(name), `${computer.name}: ${name} is there`)
      return printOf(new Map(strangers.map((name) => [name, tree.get(name)!])), true)
    }
    const wanted = await mine(a)
    const check = async (what: string) => {
      for (const computer of [a, b])
        assert.deepEqual(await mine(computer), wanted, `${computer.name}: ${what}`)
    }
    await rest(drive, a, b)
    await check('a pass')
    a.editNote(note, '甲')
    b.editNote(note, '乙')
    await rest(drive, a, b)
    await check('two texts')
    a.purgeNote(copy)
    a.purgeNote(note)
    await rest(drive, a, b)
    await check('deleted for good')

    // A left ignored name of the program goes after a day, by the clock of the program and
    // only below its own part.
    const left = (age: number) => new Date(world.time - age)
    const young = `notes/${note}/.~young.json.${world.newId()}.tmp`
    await put(a.part(`notes/${note}/.~old.json.${world.newId()}.tmp`), 'x', left(2 * DAY))
    // "The clean-up of temporary files stays inside" the folder of the library.
    const beside = `${PART}/.~vault.json.${world.newId()}.tmp`
    await put(path.join(a.root, beside), 'x', left(2 * DAY))
    await put(a.part(young), 'x', left(DAY / 2))
    await a.pass({ full: true })
    assert.deepEqual(
      [...(await a.tree()).keys()].filter(isOwnTemporary),
      [beside, a.place(young)].sort(),
      'what is left of a write goes, but not one that may be under way, nor one beside it'
    )
    await check('cleaning')

    await rm(a.part('vault.json'))
    assert.equal((await a.folder.pass()).state, 'arriving')
    await check('the marker is missing')
    assert.equal(await a.folder.putVaultBack(), true)
    await removeLogs(a)
    for (const name of strangers.filter((name) => name.startsWith(a.place('learning/words/'))))
      await put(path.join(a.root, name), `mine: ${name}`, old)
    await a.pass()
    await check('written back')
    await folderHoldsAll(a, 'fresh')
  }))

// --- T9 ---------------------------------------------------------------------------

test('T9 a database built from the folder shows the same, and building it writes nothing', () =>
  withWorld(async (world) => {
    const { a, dictionaries } = await full(world)
    const before = printOf(await a.tree())
    const fresh = await rebuilt(a, 'fresh')
    assert.deepEqual(fresh.look(), a.look())
    assert.deepEqual(printOf(await fresh.tree()), before, 'what is there is not written again')
    const look = a.look() as { queue: { due: unknown[]; counts: unknown }; looks: unknown[] }
    assert.ok(look.looks.length === 2, 'the case holds what it speaks of')
    assert.ok(a.answersCounted() === 2 && a.limit() === 7)
    // The due times were compared above; one of them is really there.
    const later = world.time + 60 * DAY
    world.time = later
    assert.equal(fresh.review.queue({ dayStart: world.dayStart }).due.length, 1)
    assert.deepEqual(fresh.look(), a.look(), 'and what is due later is the same too')
    assert.notEqual(fresh.id, a.id, 'a new database is another computer')
    assert.equal(fresh.libraryId, a.libraryId)
    assert.ok(!fresh.dictionaries.list().some(({ id }) => id === dictionaries[1]))
  }))

test('T9 the newest 20 earlier looks, in their order, whatever order the lines come in', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.addDictionary('一')
    const revisions: string[] = []
    for (let count = 0; count < 26; count++) {
      revisions.push(a.saveLook(id, { css: `v${count}{}` }))
      if (count % 5 === 0) await a.pass()
    }
    await a.pass()
    const wanted = revisions.slice(-20).reverse()
    const earlier = (computer: Computer) => {
      const found = computer.dictionaries.styleOf({ id })
      assert.ok(found.kind === 'found')
      return found.versions.map(({ revision }) => revision)
    }
    assert.deepEqual(earlier(a), wanted)
    const { lines } = await a.content()
    for (let run = 0; run < 4; run++) {
      const c = await world.computer(`C${run}`, { library: a.libraryId })
      const order = shuffled(randomFrom(run), lines)
      for (let step = 0; step < 5; step++) {
        const part = order.filter((_, index) => index % 5 === step)
        await put(
          c.part(`learning/words/x-${step}.jsonl`),
          part.map((line) => `${line.raw}\n`).join('')
        )
        await c.pass()
      }
      assert.deepEqual(earlier(c), wanted, `run ${run}`)
      assert.deepEqual(c.look(), a.look())
      c.saveLook(id, { css: 'after{}' })
      assert.equal(earlier(c).length, 20)
      assert.deepEqual(earlier(c).slice(1), wanted.slice(0, 19), 'the oldest one goes')
    }
  }))

test('T9 a lost database built from an older state of the folder, then both go on', () =>
  withWorld(async (world) => {
    const { a, b, drive, note, word } = await full(world)
    const own = a.id
    const old = path.join(world.directory, 'old')
    await copyFolder(a.root, old)
    const [example] = a.words.detail(word)!.examples
    a.deleteExample(example.id)
    a.editNote(note, '後で書いた A')
    const later = a.createNote('後', '後で作った')
    await rest(drive, a, b)
    a.close()

    // The database is lost and the folder is as it was some time ago.
    const c = await world.computer('C', { library: b.libraryId, root: old })
    await c.pass()
    assert.notEqual(c.id, own, 'a new database never uses the counts of the lost one')
    assert.ok(c.texts().includes('本文 B') && c.wordExamples(word).includes('桜が咲く。'))
    c.editNote(note, '続きを書いた C')
    c.saveExample(word, '続き C。')
    b.saveExample(word, '続き B。')
    b.editNote(later, '後で作って B で直した')
    const again = new Drive(c.root, b.root)
    await rest(again, c, b)
    sameEverywhere(b, c)
    const texts = c.texts()
    const files = await b.noteFiles(note)
    for (const text of ['続きを書いた C', '後で書いた A', '後で作って B で直した'])
      assert.equal(texts.filter((other) => other === text).length, 1, text)
    assert.ok(!texts.includes('本文 B'), 'the text both came from is no note of its own')
    assert.deepEqual(c.wordExamples(word), ['続き B。', '続き C。'], 'the deletion came back')
    // Both went on from one text; each line of edits has a count of its own.
    const [ofC, ofA] = ['続きを書いた C', '後で書いた A'].map((text) =>
      files.find(({ body }) => textOf(body) === text)!
    )
    const last = lineOf(ofC, ofA)
    assert.equal(ofC.counts[last], 1, 'the new database began a new one')
    assert.ok(lineOf(ofA, ofC) !== last)
    await folderHoldsAll(c, 'fresh')
  }))

test('T9 a copy of the database put back: a new computer id, new counts, a new file', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    const word = a.saveWord('桜')
    await a.pass()
    const first = a.id
    const backup = await a.engine.backup(path.join(a.directory, 'copies'), 3)
    a.editNote(note, '二')
    a.saveExample(word, '後の例文。')
    await a.pass()
    const lost = await a.currentFile(note)
    a.close()
    for (const end of ['', '-wal', '-shm']) await rm(a.databaseFile + end, { force: true })
    await copyFile(backup, a.databaseFile)
    await a.open()
    assert.equal(a.id, first, 'the copy itself still has the old id')
    const second = newComputer(a.engine)
    assert.notEqual(second, first)
    assert.equal(computerId(a.engine), second)
    await a.restart()
    assert.equal(a.id, second, 'it lasts')

    const file = `learning/words/2026-12.${first}.jsonl`
    const before = printOf(await a.tree())
    a.editNote(note, '一から書き直した')
    a.saveExample(word, '戻した後の例文。')
    await a.pass()
    const after = printOf(await a.tree())
    assert.equal(after[a.place(file)], before[a.place(file)], 'the old file stays')
    assert.ok(after[a.place(`learning/words/2026-12.${second}.jsonl`)], 'a file of its own')
    assert.deepEqual(
      a.texts(),
      ['一から書き直した', '二'].sort(),
      'no text took the place of another'
    )
    assert.deepEqual(a.wordExamples(word), ['後の例文。', '戻した後の例文。'].sort())
    const stays = await a.currentFile(note)
    const line = lineOf(stays, lost)
    const [old] = Object.keys(lost.counts)
    assert.deepEqual(stays.counts, { [old]: 1, [line]: 1 }, 'a new count beside the old one')
    a.editNote(note, '三')
    await a.pass()
    assert.deepEqual((await a.currentFile(note)).counts, { [old]: 1, [line]: 2 })
    await folderHoldsAll(a, 'fresh')
  }))

test('T9 a database of the format before gets a computer id, and its rows go to the folder', () =>
  withWorld(async (world) => {
    // Written as the version before wrote it: its own migrations and its own rows.
    const directory = path.join(world.directory, 'old')
    const file = path.join(directory, 'library.sqlite')
    await put(file, '')
    const db = openPlain(file)
    const before = migrations.slice(0, 17)
    for (const migration of before) migration.up(db)
    const [library, note, trashed, entry] = Array.from({ length: 4 }, () => world.newId())
    db.prepare('INSERT INTO library_meta VALUES (1, ?, ?)').run(library, world.iso())
    db.exec('INSERT INTO sync_state (singleton) VALUES (1)')
    const insert = db.prepare(
      `INSERT INTO notes (id, revision, title_revision, body_revision, title, body_json, created_at,
       server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
       VALUES (?, 'r1', 'r1', 'r1', '題', ?, ?, 5, ?, 0, ?, 'd', ?, 1)`
    )
    const at = world.iso(-DAY)
    insert.run(note, bodyOf('前からの本文'), at, world.newId(), 0, at)
    insert.run(trashed, bodyOf('前からのごみ箱'), at, world.newId(), 1, at)
    db.prepare(
      `INSERT INTO language_entries (id, language, headword, reading, source_json, created_at,
       server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
       VALUES (?, 'ja', '桜', 'さくら', NULL, ?, 6, ?, 0, 0, 'd', ?, 1)`
    ).run(entry, at, world.newId(), at)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = 17`)
    db.close()

    const a = await world.computer('old')
    assert.equal(a.libraryId, library)
    const id = a.id
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual([a.texts(false), a.texts(true)], [['前からの本文'], ['前からのごみ箱']])
    await folderHoldsAll(a, 'fresh')
    assert.ok((await a.content()).lines.some((line) => line.id === entry))
    await a.restart()
    assert.equal(a.id, id)
  }))

test('T9 the user’s folder is found again under another path, and another library is not mixed in', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.createNote('題', '本文')
    await a.pass()
    const moved = path.join(a.directory, 'moved')
    await rename(a.root, moved)
    a.root = moved
    await a.restart()
    a.createNote('題', '次の本文')
    assert.equal((await a.pass()).waiting, 0)
    assert.equal((await a.content()).notes.length, 2)

    const other = await world.computer('other')
    other.createNote('題', '別の庫')
    await other.pass()
    const before = printOf(await treeOf(other.root), true)
    const report = await a.folderAt(other.root).pass()
    assert.equal(report.state, 'other')
    assert.deepEqual(printOf(await treeOf(other.root), true), before)
    assert.ok(!a.texts().includes('別の庫'))
    assert.ok((await stat(a.part('vault.json'))).isFile())
  }))

// --- the folder changes while it is listed -----------------------------------------

test('T4 a file vanishes between the names and the look: the others of its directory count', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    a.saveExample(word, '自分の例文。')
    await a.pass()
    const line = (ja: string) =>
      `${lineText({
        library: a.libraryId,
        kind: 'word-example',
        id: world.newId(),
        change: world.newId(),
        time: world.iso(),
        data: { ...exampleData, ja }
      })}\n`
    const [{ data: exampleData }] = (await a.content()).lines.filter(
      ({ kind }) => kind === 'word-example'
    )
    // The first of two foreign files goes, and one beside the own file.
    await put(a.part('learning/words/foreign-1.jsonl'), line('消える例文。'))
    await put(a.part('learning/words/foreign-2.jsonl'), line('届いた例文。'))
    await put(a.part(`learning/words/2025-01.${a.id}.jsonl`), line('これも消える例文。'))
    a.forget()
    const went = await vanishing(
      (file) => /(foreign.1|2025-01\.[^.]+)\.jsonl$/.test(file),
      () => a.pass()
    )
    assert.equal(went.length, 2, 'the case is met')
    assert.deepEqual(a.wordExamples(word), ['届いた例文。', '自分の例文。'].sort())
    assert.deepEqual(a.changed(), [], 'no line is written twice')
    const raws = (await a.content()).lines.map(({ raw }) => raw)
    assert.equal(new Set(raws).size, raws.length)
  }))

test('T4 one file cannot be opened from the start on: a second pass reads no unchanged file again', () =>
  withWorld(async (world) => {
    const { a, b, drive, word } = await full(world)
    await rest(drive, a, b)
    b.saveExample(word, '届いた例文。')
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    const locked = a.place(`learning/words/2026-12.${b.id}.jsonl`)
    const lock = () => lockReading(a, (file) => file === locked)
    await a.restart()
    lock()
    await a.pass()
    for (let time = 0; time < 2; time++) {
      a.forget()
      const report = await a.pass()
      assert.ok(report.skipped.some(({ reason }) => reason === 'unopened'))
      assert.deepEqual(
        a.points
          .filter(({ when, what }) => when === 'before' && what === 'read')
          .map(({ file }) => file)
          .filter((file) => file !== locked && !file.endsWith('vault.json')),
        [],
        'only the locked file is tried again'
      )
      assert.ok(!a.wordExamples(word).includes('届いた例文。'))
    }
    unlock(a)
    await a.pass()
    assert.ok(a.wordExamples(word).includes('届いた例文。'), 'taken in when it can be opened')
    await rest(drive, a, b)
    sameEverywhere(a, b)
  }))

test('T4 the full reading of a new date meets one file that cannot be opened: every other file is read once, and the gap is filled as soon as it opens', () =>
  withWorld(async (world) => {
    const { a, b } = await full(world)
    // A damaged file that can be read is read once too.
    await put(a.part('learning/words/x-damaged.jsonl'), 'damaged\n')
    await a.pass()
    await a.pass()
    const lost = await a.currentFile(a.notes().find(({ trashed }) => trashed)!.id)
    world.tick(DAY)
    await rm(a.part(lost.file))
    const locked = a.place(`learning/exercises/2026-12.${b.id}.jsonl`)
    assert.ok((await a.tree()).has(locked), 'the lock targets an existing journal of B')
    const files = [...(await a.tree()).keys()].filter(
      (file) =>
        ((file.includes('/notes/') && file.endsWith('.json')) || isRecords(file)) && file !== locked
    )
    assert.ok(files.length >= 3, 'the case holds several files')
    lockReading(a, (file) => file === locked)
    const reads = () =>
      a.points
        .filter(({ when, what, file }) => {
          return when === 'before' && what === 'read' && !file.endsWith('vault.json')
        })
        .map(({ file }) => file)
        .sort()
    a.forget()
    for (let time = 0; time < 3; time++) {
      const { skipped } = await a.pass()
      assert.ok(skipped.some(({ reason }) => reason === 'unopened'))
      assert.ok(
        skipped.some(({ file, reason }) => reason === 'damaged' && file.endsWith('damaged.jsonl')),
        'the damage is told every time'
      )
      assert.deepEqual(await a.noteFiles(lost.id), [], 'nothing is filled up')
    }
    assert.deepEqual(
      reads(),
      [...files, locked, locked, locked].sort(),
      'the others once that day, the locked one in every pass'
    )
    unlock(a)
    a.forget()
    await a.pass()
    assert.deepEqual(reads(), [locked])
    assert.equal((await a.currentFile(lost.id)).raw, lost.raw, 'filled up in this very pass')
  }))
