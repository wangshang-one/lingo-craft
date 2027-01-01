import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createFolderStore } from '../src/main/database/folder-store'
import { recordingStore } from '../src/main/database/recordings'
import { look, type System } from '../src/main/drive/look'
import { homeOf, isWritten, libraryRoot, logFile, LOG_FOLDERS } from '../src/main/folder/layout'
import {
  bodyOf,
  homes,
  journal,
  lineText,
  logFolders,
  noteFileText,
  printOf,
  put,
  rebuilt,
  withWorld
} from './folder-support'
import { chooseSetting, settingsOf } from './library-settings-support'

test('LF1 layout: each kind written by the database has one home and rebuilds from disk', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const material = await a.addMaterial('本.pdf')
    const word = a.saveWord('桜', 1000, {
      ...material,
      anchor: { kind: 'pdf-text', page: 3, text: '桜の庭', rects: [[0.1, 0.1, 0.2, 0.1]] }
    })
    a.saveExample(word, '桜が咲く。')
    a.undo(a.answer(word, 1))
    a.answer(word, 3, { sequence: 2 })
    a.setLimit(7)
    await chooseSetting(a, 'review.kind', 'recall')
    await a.readTo(material.resourceId, 4)
    const dictionary = a.addDictionary('辞書')
    a.saveLook(dictionary, { css: 'a{}' })
    a.saveLook(dictionary, { css: 'b{}' })
    a.trashNote(a.createNote('題', '本文', [a.addImage()]))
    a.purgeNote(a.createNote('抹消', '抹消された本文'))
    const attempt = a.speak('桜', { kind: 'no_speech', engine: 'fixture' })
    assert.equal(
      recordingStore(a.engine).keep({ id: attempt, kept: true, change: null }).kind,
      'saved'
    )

    const store = createFolderStore(a.engine, { now: a.now, newId: world.newId })
    const emitted = new Set<string>()
    const upper = store.upperBound()
    let cursor = 0
    do {
      const page = store.page(false, cursor, upper)
      cursor = page.cursor
      for (const { item } of page.rows) if ('kind' in item) emitted.add(item.kind)
    } while (cursor)
    const expected = Object.values(homes).flat().sort()
    assert.deepEqual([...emitted].sort(), expected)

    assert.equal(libraryRoot(a.root), a.part())
    assert.deepEqual([...LOG_FOLDERS].sort(), [...logFolders].sort())
    assert.equal(homeOf('unrecognized-kind'), null)
    assert.equal(logFile('unrecognized-kind', world.iso(), a.id), null)
    await a.pass({ full: true })
    const content = await a.content()
    assert.deepEqual(content.vault, { layout: 2, library: a.libraryId })
    assert.deepEqual([...new Set(content.lines.map(({ kind }) => kind))].sort(), expected)
    assert.deepEqual([content.brokenLines, content.brokenNotes], [[], []])
    for (const line of content.lines) {
      const file = journal(line.kind, line.time.slice(0, 7), a.id)
      assert.equal(homeOf(line.kind), path.posix.dirname(file))
      assert.equal(logFile(line.kind, line.time, a.id), file)
      assert.equal(line.file, file)
      assert.equal(line.library, a.libraryId)
    }
    assert.ok(content.notes.length > 0)
    for (const note of content.notes) assert.equal(note.library, a.libraryId)
    const fresh = await rebuilt(a, 'fresh')
    assert.deepEqual(fresh.look(), a.look())
    assert.equal(fresh.limit(), 7)
    assert.equal(await settingsOf(fresh).read('review.kind'), 'recall')
    const take = recordingStore(a.engine).get(attempt)
    const replayed = recordingStore(fresh.engine).get(attempt)
    assert.ok(take?.kept)
    assert.deepEqual(
      [replayed?.digest, replayed?.kept, replayed?.change, replayed?.current],
      [take.digest, take.kept, take.change, take.current]
    )
  }))

test('LF1 layout: drive confirmation requires every finished path and ignores unrelated files', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const upper = 'ABCDEF01-2345-4678-9ABC-DEF012345678'
    const id = world.newId()
    const digest = 'ab'.repeat(32)
    const files = [
      ...logFolders.map((home) => `${home}/2027-01.${upper}.jsonl`),
      `notes/${upper}/${id}.json`,
      ...['png', 'jpg', 'webp'].map((ext) => `images/${digest}.${ext}`),
      `recordings/${upper}.wav`,
      `recordings/${upper}.${id}.wav`,
      `recordings/kept/${upper}.${id}.wav`,
      `read-aloud/${digest}.${digest}.mp3`,
      ...['mdx', 'mdd', 'css'].map((ext) => `dictionaries/${upper}/${digest}.${ext}`)
    ]
    const strangers = [
      `notes/index/${id}.json`,
      `notes/${id}/.~${id}.json.${upper}.tmp`,
      `learning/words/2027-01.${id}.jsonl.tmp`,
      `Learning/words/2027-01.${id}.jsonl`,
      `${a.libraryId}/records/${id}/2027-01.jsonl`,
      `speech/${digest}.${digest}.mp3`,
      'images/personal.png'
    ]
    // Case-sensitive classification is tested independently of the filesystem's casing.
    strangers.forEach((file) => assert.equal(isWritten(file), false, file))
    for (const file of [...files, ...strangers.filter((file) => !file.startsWith('Learning/'))])
      await put(a.part(file), 'drive only examines the filename')
    const system: System = { drive: () => ({ name: 'Fixture' }), ask: () => 'confirmed' }
    for (const withheld of ['vault.json', ...files]) {
      if (withheld !== 'vault.json') assert.equal(isWritten(withheld), true, withheld)
      system.ask = (file) => (file === a.part(withheld) ? 'unconfirmed' : 'confirmed')
      const finding = look(system, a.root, a.libraryId)
      assert.ok(finding && finding !== 'again', withheld)
      assert.deepEqual(finding.files, [a.place(withheld)], withheld)
    }
    const seen: string[] = []
    system.ask = (file) => {
      seen.push(path.relative(a.root, file).split(path.sep).join('/'))
      return 'confirmed'
    }
    look(system, a.root, a.libraryId)
    assert.deepEqual(seen.sort(), ['vault.json', ...files].map((file) => a.place(file)).sort())
  }))

test('LF1 layout: every log home rejects foreign lines, reads ours once and leaves the mixed log', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    assert.deepEqual(Object.keys(printOf(await a.tree())), [a.place('vault.json')])
    const word = a.saveWord('自分')
    await a.pass()
    const { lines } = await a.content()
    const own = lines.find(({ kind }) => kind === 'language-entry')!
    assert.ok(own)
    const b = await world.computer('B', { library: a.libraryId })
    const other = world.newId()
    const when = '2099-01-01T00:00:00.000Z'
    const changed = {
      ...own,
      change: world.newId(),
      time: when,
      data: { ...own.data, headword: '別の資料庫' }
    }
    for (const home of logFolders) {
      await put(
        b.part(`${home}/arrived (conflicted copy).jsonl`),
        [
          lineText({ ...changed, library: other }),
          lineText({ ...changed, library: undefined }),
          own.raw,
          ...lines.filter((line) => line !== own).map(({ raw }) => raw),
          ''
        ].join('\n')
      )
    }
    const note = {
      id: world.newId(),
      counts: { [world.newId()]: 1 },
      savedAt: when,
      title: '別の資料庫のノート',
      body: bodyOf('他の本文')
    }
    await put(b.part(`notes/${note.id}/theirs.json`), noteFileText({ ...note, library: other }))
    await put(b.part(`notes/${note.id}/unnamed.json`), noteFileText(note))
    const before = printOf(await b.tree(), true)
    const report = await b.pass({ full: true })
    assert.equal(report.foreign, logFolders.length + 2)
    assert.deepEqual(report.skipped, [])
    assert.deepEqual(b.headwords(), ['自分'])
    assert.deepEqual(b.notes(), [])
    assert.deepEqual(printOf(await b.tree(), true), before)
    const example = b.saveExample(word, '時計の確認。')
    await b.pass()
    const output = (await b.content()).lines.find(({ id }) => id === example)
    assert.ok(output && output.time < when, 'foreign input never advances the clock')
  }))

test('LF1 layout: our waiting lines append after foreign bytes at the local journal name', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('こちらの語')
    const foreign =
      lineText({
        library: world.newId(),
        kind: 'language-entry',
        id: word,
        change: world.newId(),
        time: '2099-01-01T00:00:00.000Z',
        data: {
          language: 'ja',
          headword: '別の語',
          reading: 'べつのご',
          source: null,
          createdAt: world.iso()
        }
      }) + '\n'
    const file = a.part(journal('language-entry', world.iso().slice(0, 7), a.id))
    await put(file, foreign)
    for (const full of [true, false]) {
      const report = await a.pass({ full })
      assert.equal(report.foreign, 1)
      assert.equal(report.waiting, 0)
      const written = await readFile(file, 'utf8')
      assert.equal(written.slice(0, foreign.length), foreign)
      const rows = (await a.content()).lines.filter((line) => a.part(line.file) === file)
      assert.deepEqual(rows.map(({ kind }) => kind).sort(), ['entry-save', 'language-entry'])
      assert.equal(written, foreign + rows.map(({ raw }) => raw + '\n').join(''))
      assert.equal(rows.find(({ kind }) => kind === 'language-entry')?.id, word)
      assert.deepEqual(a.headwords(), ['こちらの語'])
    }
  }))
