import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { chatToSave } from '../src/main/use-cases/chats'
import { openChatFiles } from '../src/main/chats/chat-files'
import {
  bodyOf,
  copyIdOf,
  folderHoldsAll,
  gone,
  lineText,
  lockReading,
  lockWriting,
  nameOfCounts,
  noteFileText,
  printOf,
  put,
  rest,
  sameEverywhere,
  savedFrom,
  settle,
  treeOf,
  unlock,
  withSum,
  withWorld,
  type Computer,
  type World
} from './folder-support'

// One folder (0136), package 1a. T7: an older program loses nothing of a newer one.
// T11: no key, chat, local path or raw error of a service lies in the folder.

// A change the program must refuse, with the reason of the database.
function refused(a: Computer, what: string, change: () => unknown) {
  const shown = a.look()
  const { time } = a.world
  a.failures.length = 0
  let result: unknown
  try {
    result = change()
  } catch {
    result = undefined
  }
  const done = result as { kind?: string; ok?: boolean } | undefined
  assert.ok(
    !done || !(done.ok === true || done.kind === 'committed' || done.kind === 'saved'),
    `${what}: is not carried out`
  )
  assert.ok(
    a.failures.some((error) => (error as { code?: string }).code === 'record_newer'),
    `${what}: refused with record_newer, not ${JSON.stringify(result)} ${String(a.failures[0])}`
  )
  // What is due next depends on the hour, so both looks are taken at the same time.
  const after = a.world.time
  a.world.time = time
  assert.deepEqual(a.look(), shown, `${what}: nothing is saved`)
  a.world.time = after
}

async function withNewer(world: World) {
  const { a } = await world.pair((a) => {
    a.setLimit(9)
    a.saveExample(a.saveWord('桜', 1000), '新しくなる例文。')
    a.createNote('題', '新しくなる本文')
    a.createNote('題', '新しい塊')
    a.createNote('題', '普通の本文')
  })
  const word = a.words.list()[0].entryId
  const example = a.words.detail(word)!.examples[0]
  const find = (text: string) => a.notes().find((note) => note.text === text)!.id
  const [{ id: settings }] = a.sql<{ id: string }>('SELECT id FROM review_settings')
  const later = world.newId()
  const time = world.iso(1000)
  const lines = [
    { kind: 'grammar-point', id: world.newId(), format: 1, data: { anything: [1, { a: 'b' }] } },
    {
      kind: 'word-example',
      id: example.id,
      format: 99,
      data: { entryId: word, ja: '新しい形。', parts: ['新しい', '形'] }
    },
    { kind: 'review-settings', id: settings, format: 99, data: { limits: { new: 3 } } }
  ].map((line) => lineText({ library: a.libraryId, ...line, change: world.newId(), time }))
  const newBlock = JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [{ type: 'mindMap', attrs: { blockId: 'm' }, nodes: [{ text: '新' }] }]
    }
  })
  const notes: [string, string][] = []
  for (const [id, format, body] of [
    [find('新しくなる本文'), 99, bodyOf('新しい形の本文')],
    [find('新しい塊'), 1, newBlock]
  ] as const) {
    const [file] = await a.noteFiles(id)
    const counts = { ...file.counts, [later]: 1 }
    notes.push([
      `notes/${id}/${nameOfCounts(counts)}`,
      noteFileText(savedFrom(file, { format, counts, savedAt: time, body }))
    ])
  }
  const files: [string, string][] = [
    [`learning/words/2026-12.${later}.jsonl`, lines.map((line) => `${line}\n`).join('')],
    ...notes
  ]
  return { a, word, example, find, files }
}

test('T7 newer records and notes stay byte for byte and cannot be changed here; all else goes on', () =>
  withWorld(async (world) => {
    const { a, word, example, find, files } = await withNewer(world)
    await a.pass()
    for (const [name, content] of files) await put(a.part(name), content)
    const shown = a.look()
    const report = await a.pass()
    const newer = report.skipped.filter(({ reason }) => reason === 'newer')
    assert.equal(newer.length, 5, JSON.stringify(report.skipped))
    assert.equal(report.skipped.length, 5, 'newer is not damaged')
    assert.deepEqual(a.look(), shown, 'the state here stays as it is')

    const note = find('新しくなる本文')
    const block = find('新しい塊')
    refused(a, 'a note of a newer format, its text', () => a.tryEdit(note, '上書き'))
    refused(a, 'a note of a newer format, its trash state', () => a.tryLife(note, true))
    refused(a, 'a note with an unknown block', () => a.tryEdit(block, '上書き'))
    refused(a, 'an example of a newer format', () => a.words.deleteExample(a.caller, example.id))
    refused(a, 'the settings of a newer format', () => a.review.settings(a.caller, 5))

    const usual = find('普通の本文')
    a.editNote(usual, '直した本文')
    a.saveExample(word, '次の例文。')
    a.deleteExample(a.saveExample(word, 'もう一つ。'))
    assert.equal((await a.pass()).waiting, 0, 'other changes are written')
    assert.equal((await a.currentFile(usual)).body, bodyOf('直した本文'))
    for (let date = 0; date < 2; date++) {
      const tree = await a.tree()
      for (const [name, content] of files)
        assert.equal(tree.get(a.place(name))?.bytes.toString('utf8'), content, name)
      world.tick(48 * 3_600_000)
      await a.restart()
      await a.pass()
    }
    refused(a, 'also after a restart', () => a.tryEdit(note, '上書き'))
  }))

test('T7 a newer record that never was here cannot be made here either', () =>
  withWorld(async (world) => {
    const { a, b } = await world.pair()
    // The id of a word in the dictionary is the same on both computers.
    const entry = b.saveWord('桜', 1000)
    await b.pass()
    const save = (await b.content()).lines.find((line) => line.kind === 'entry-save')!
    await put(
      a.part('learning/words/x-1.jsonl'),
      `${lineText({ ...save, sum: undefined, format: 99, data: { list: 'later' } })}\n`
    )
    await a.pass()
    refused(a, 'the word of a newer format', () => a.saveWord('桜', 1000))
    assert.equal(a.words.detail(entry), null, 'the whole transaction is taken back')
    a.saveWord('梅', 1001)
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(a.headwords(), ['梅'])
  }))

test('T7 a folder with a higher layout number: nothing at all is written or removed', () =>
  withWorld(async (world) => {
    const { a, word, files } = await withNewer(world)
    await a.pass()
    a.saveExample(word, '待つ例文。')
    a.purgeNote(a.createNote('題', '消す'))
    for (const [name, content] of files) await put(a.part(name), content)
    await put(a.part(`.~old.json.${world.newId()}.tmp`), 'x', new Date('2020-01-01T00:00:00Z'))
    await put(a.part('vault.json'), JSON.stringify({ layout: 3, library: a.libraryId }))
    const before = printOf(await treeOf(a.root), true)
    const shown = a.look()
    a.forget()
    for (const options of [undefined, { full: true }]) {
      world.tick(48 * 3_600_000)
      const report = await a.folder.pass(options)
      assert.equal(report.state, 'newer')
      assert.ok(report.waiting > 0)
    }
    assert.equal(await a.folder.putVaultBack(), false)
    assert.deepEqual(a.changed(), [], 'the disk is not asked to change anything')
    assert.deepEqual(printOf(await treeOf(a.root), true), before, 'byte for byte the same')
    assert.deepEqual((a.look() as { notes: unknown }).notes, (shown as { notes: unknown }).notes)
    // After the update the folder is read and written again.
    await put(a.part('vault.json'), JSON.stringify({ layout: 2, library: a.libraryId }))
    assert.equal((await a.pass()).waiting, 0)
  }))

test('T7 the update: what an older program set aside is taken in, with no file changed since', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => {
      a.saveExample(a.saveWord('桜', 1000), '初めの例文。')
      a.createNote('題', '初めの本文')
    })
    const word = a.words.list()[0].entryId
    const note = a.notes()[0].id
    // An older program: it understands no example, no answer and no text of a note.
    const older = { 'word-example': 0, 'review-event': 1, 'note-file': 0, 'note-deletion': 0 }
    const c = await world.join(b, 'C', { understood: older })
    const first = await c.pass()
    assert.ok(first.skipped.every(({ reason }) => reason === 'newer'))
    assert.deepEqual([c.wordExamples(word), c.notes()], [[], []])

    a.editNote(note, '新しい本文')
    a.saveExample(word, '新しい例文。')
    a.answer(word, 3)
    a.trashNote(a.createNote('題', 'ごみ箱の本文'))
    a.purgeNote(a.createNote('題', '消した本文'))
    await rest(drive, a, b)
    const between = await a.content()
    for (const file of [...between.notes, ...between.lines])
      await put(
        c.part(file.file),
        (await a.tree()).get(a.place(file.file))!.bytes,
        new Date('2026-12-27T00:00:00Z')
      )
    const before = printOf(await c.tree(), true)
    const older2 = await c.pass()
    assert.ok(older2.skipped.some(({ reason }) => reason === 'newer'))
    assert.deepEqual([c.wordExamples(word), c.answersCounted(), c.notes()], [[], 0, []])
    assert.deepEqual(printOf(await c.tree(), true), before, 'it writes nothing over them')

    await c.restart()
    await c.pass()
    assert.deepEqual(c.look(), a.look(), 'the first pass after the update reads everything')
    c.editNote(note, '更新の後')
    assert.equal((await c.pass()).waiting, 0, 'and it can be changed again')
    sameEverywhere(a, b)
  }))

// --- T11 --------------------------------------------------------------------------

test('T11 no key, path, error text or chat is in any file; what may be there is there', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    const key = 'sk-planted-0123456789abcdef'
    const localPath = 'C:\\Users\\planted\\secret.sqlite'
    const errorText = 'planted: 401 https://api.example.invalid/?key=1'
    const chat = '秘密の会話 planted'
    const signs = [key, localPath, errorText, chat, a.databaseFile, a.root, world.directory]

    // A conversation, as the assistant saves it.
    const saved = chatToSave({
      id: 'chat-1',
      items: [{ role: 'user', content: chat, purpose: 'chat', state: 'done' }]
    })
    assert.ok(saved.kind === 'ok')
    const chats = await openChatFiles(path.join(a.directory, 'chats'), {
      now: () => a.now().getTime()
    })
    chats.save(saved.chat)
    assert.ok(JSON.stringify(chats.open('chat-1')).includes(chat), 'planted: the conversation')
    chats.close()
    // A long task remembers where it works.
    a.tasks.begin('planted.task', { file: localPath, key }, 'start')

    const material = a.addMaterial('本.pdf')
    const word = a.saveWord('桜', 1000)
    a.saveExample(word, '桜が咲く。')
    a.answer(word, 3)
    a.createNote('題', '本文', [a.addImage()])
    const dictionary = a.addDictionary('辞書')
    a.saveLook(dictionary, { css: 'a{}' })
    a.readTo(material.resourceId, 5)
    const source = {
      resourceId: material.resourceId,
      assetId: material.assetId,
      assetSize: material.assetSize,
      anchor: { kind: 'pdf-text', page: 3, text: '桜の庭', rects: [[0.1, 0.1, 0.2, 0.1]] },
      name: '本.pdf',
      file: localPath
    }
    // What a service answered: fields the app does not know, and its own words.
    const assessed = a.speak(
      '桜の庭',
      {
        kind: 'assessed',
        engine: 'test-engine',
        result: {
          pronunciation: 86.3,
          accuracy: 82.5,
          fluency: 90,
          completeness: 100,
          recognized: '桜の庭。',
          words: [{ word: '桜', accuracy: 41, errorType: 'Mispronunciation', raw: key }],
          raw: { headers: { key }, errorText }
        } as never
      },
      source
    )
    const limited = a.speak('梅', { kind: 'failed', error: 'rate_limited' })
    const raw = a.speak('竹', { kind: 'failed', error: errorText as never })
    const open = a.speak('草')
    // The case is real: the database of this computer does hold the signs.
    const kept = [...a.sql('SELECT * FROM speaking_attempts'), ...a.sql('SELECT * FROM tasks')]
      .flatMap((row) => Object.values(row))
      .join('\n')
    for (const sign of [errorText, key, JSON.stringify(localPath).slice(1, -1)])
      assert.ok(kept.includes(sign), `planted: ${sign}`)
    await rest(drive, a, b)

    const files = [...(await treeOf(a.root)), ...(await treeOf(b.root))]
    const everything = files.map(([name, { bytes }]) => `${name}\n${bytes.toString('utf8')}`)
    const found = (sign: string) =>
      everything.some((text) =>
        [sign, JSON.stringify(sign).slice(1, -1), sign.replaceAll('\\', '/')].some((form) =>
          text.includes(form)
        )
      )
    for (const sign of signs) assert.ok(!found(sign), `in the folder: ${sign}`)
    for (const wanted of ['桜の庭。', '桜が咲く。', '86.3', 'rate_limited', 'Mispronunciation'])
      assert.ok(found(wanted), `the search finds what may be there: ${wanted}`)

    const lines = (await a.content()).lines.filter((line) => line.kind === 'speaking-attempt')
    const last = (id: string) => lines.filter((line) => line.id === id).at(-1)!.data
    for (const line of lines)
      assert.deepEqual(
        Object.keys(line.data).sort(),
        [
          'createdAt',
          'durationMs',
          'engine',
          'error',
          'language',
          'recording',
          'recordingDigest',
          'result',
          'source',
          'status',
          'text'
        ],
        'these fields and no others'
      )
    // The page leaves open whether these two are objects or JSON in a string.
    const object = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)
    const result = last(assessed)
    assert.deepEqual(object(result.result), {
      pronunciation: 86.3,
      accuracy: 82.5,
      fluency: 90,
      completeness: 100,
      recognized: '桜の庭。',
      words: [{ word: '桜', accuracy: 41, errorType: 'Mispronunciation' }]
    })
    const { file: _, ...clean } = source
    assert.deepEqual(object(result.source), clean)
    assert.deepEqual(
      [result.text, result.language, result.status, result.engine, result.durationMs, result.error],
      ['桜の庭', 'ja-JP', 'assessed', 'test-engine', 1500, null]
    )
    assert.equal(result.recording, `${assessed}.wav`, 'a name, no path')
    assert.equal(last(limited).error, 'rate_limited')
    assert.equal(last(raw).error, null, 'the words of a service are no code')
    assert.deepEqual(
      [last(open).result, last(open).error, last(open).status],
      [null, null, 'pending']
    )
    sameEverywhere(a, b)
  }))

test('T7 a newer note that cannot be opened later on is still one: an older deletion does not take it', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    await a.pass()
    const mine = await a.currentFile(note)
    const counts = { ...mine.counts, [world.newId()]: 1 }
    const newer = `notes/${note}/${nameOfCounts(counts)}`
    await put(a.part(newer), noteFileText({ ...mine, format: 99, counts }))
    await a.pass()
    const shown = a.look()
    await put(
      a.part('notes/index/x-1.jsonl'),
      `${lineText({
        library: a.libraryId,
        kind: 'note-deletion',
        id: note,
        change: world.newId(),
        time: world.iso(5000),
        data: { counts: mine.counts, from: null }
      })}\n`
    )
    lockReading(a, (file) => file === a.place(newer))
    for (const full of [true, false]) {
      await a.pass({ full })
      assert.deepEqual(a.look(), shown)
      assert.ok((await a.noteFiles(note)).some(({ raw }) => raw === mine.raw))
    }
  }))

// What an older program cannot read, and a deletion it can read, of one note. Whatever the
// drive takes back afterwards, the update finds both.
const comings = ['the deletion', 'the newer text', 'both in one pass'] as const
const goings = [
  'both stay',
  'the text is withdrawn',
  'the deletion is withdrawn',
  'both are withdrawn',
  'the text is cut',
  'neither can be opened'
] as const
for (const first of comings)
  for (const then of goings)
    test(`T7 a newer text of a note and its deletion, first ${first}, then ${then}; restarts, and the update`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('題', '見た本文')
        a.createNote('他', '他の本文')
        a.trashNote(id)
        await a.pass()
        const own = await a.currentFile(id)
        const counts = { ...own.counts, [world.newId()]: 1 }
        const unseen = savedFrom(own, {
          counts,
          savedAt: world.iso(1000),
          body: bodyOf('見ていない本文')
        })
        const text = `notes/${id}/${nameOfCounts(counts)}`
        const record = 'notes/index/x-1.jsonl'
        const deletion = lineText({
          library: a.libraryId,
          kind: 'note-deletion',
          id,
          change: world.newId(),
          time: world.iso(2000),
          data: { counts: own.counts, from: null }
        })
        const contents = { [text]: noteFileText(unseen), [record]: `${deletion}\n` }
        // The older program reads no text of a note, so its own files go first: nothing of
        // this note is held before the case.
        await rm(a.part('notes'), { recursive: true })
        const older = { 'note-file': 0 }
        await a.restart(older)
        const order = {
          'the deletion': [[record], [text]],
          'the newer text': [[text], [record]],
          'both in one pass': [[text, record]]
        }[first]
        for (const files of order) {
          for (const file of files) await put(a.part(file), contents[file])
          await a.pass()
          if (first === 'the deletion' && files[0] === record)
            assert.equal(a.catalog.details(id).kind, 'missing', 'nothing newer is known yet')
        }

        const held = first !== 'the deletion'
        const check = (when: string) => {
          const texts = held ? ['他の本文', '見た本文'] : ['他の本文']
          assert.deepEqual(a.texts(), texts.sort(), when)
          if (!held) return
          refused(a, `${when}: restore`, () => a.tryLife(id, false))
          refused(a, `${when}: delete for good`, () => a.tryPurge(id))
        }
        check('with both files')
        const [cut, goes] = [
          then === 'the text is cut',
          {
            'the text is withdrawn': [text],
            'the deletion is withdrawn': [record],
            'both are withdrawn': [text, record]
          }[then as string] ?? []
        ]
        for (const file of goes) await rm(a.part(file))
        if (cut) await put(a.part(text), contents[text].slice(0, 80))
        const close = () => {
          if (then === 'neither can be opened')
            lockReading(a, (file) => file.endsWith(record) || file.endsWith(text))
        }
        const there = async () => {
          const tree = await a.tree()
          for (const [file, content] of Object.entries(contents))
            assert.equal(
              tree.get(a.place(file))?.bytes.toString('utf8'),
              goes.includes(file)
                ? undefined
                : cut && file === text
                  ? content.slice(0, 80)
                  : content,
              file
            )
        }
        close()
        await a.pass({ full: true })
        check('after a full pass')
        await a.restart(older)
        close()
        await a.pass()
        check('after a restart')
        await there()

        // The update. What was read once is enough.
        await a.restart()
        close()
        const report = await a.pass()
        const copy = copyIdOf(unseen)
        const settled = () =>
          assert.deepEqual(
            a
              .notes()
              .map(({ id, text, trashed }) => [text, trashed, id === copy])
              .sort(),
            [
              ['他の本文', false, false],
              ['見ていない本文', false, true]
            ].sort()
          )
        settled()
        assert.ok(report.notes.includes(copy), 'the page is told')
        const again = await a.pass()
        assert.deepEqual([again.notes, again.copies], [[], []], 'once')
        unlock(a)
        assert.equal((await a.pass()).waiting, 0)
        settled()
        await gone(a, id, '見た本文')
        assert.ok(
          (await a.content()).lines.some(({ raw }) => raw === deletion),
          'the deletion lies in the folder as it came'
        )
        await folderHoldsAll(a, 'fresh')
      }))

test('T7 newer records whose file is withdrawn are kept through restarts and taken in after the update', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.setLimit(9)
    const word = a.saveWord('桜')
    a.saveExample(word, '前の例文。')
    await a.pass()
    const older = { 'word-example': 0, 'review-settings': 0 }
    await a.restart(older)
    const [{ id }] = a.sql<{ id: string }>('SELECT id FROM review_settings')
    const { data } = (await a.content()).lines.find(({ kind }) => kind === 'word-example')!
    const change = () => ({ change: world.newId(), time: world.iso(3000) })
    const example = lineText({
      library: a.libraryId,
      kind: 'word-example',
      id: world.newId(),
      ...change(),
      data: { ...data, ja: '後の例文。' }
    })
    const settings = lineText({
      library: a.libraryId,
      kind: 'review-settings',
      id,
      ...change(),
      data: { newLimit: 33 }
    })
    await put(a.part('learning/words/x-newer.jsonl'), `${example}\n${settings}\n`)
    const { skipped } = await a.pass()
    assert.equal(
      skipped.filter(({ file, reason }) => file.endsWith('newer.jsonl') && reason === 'newer')
        .length,
      2
    )
    await rm(a.part('learning/words/x-newer.jsonl'))
    for (const restart of [false, true]) {
      if (restart) await a.restart(older)
      await a.pass({ full: true })
      assert.deepEqual([a.limit(), a.wordExamples(word)], [9, ['前の例文。']])
      refused(a, 'the settings', () => a.review.settings(a.caller, 5))
    }
    await a.restart()
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual([a.limit(), a.wordExamples(word)], [33, ['前の例文。', '後の例文。'].sort()])
    const raws = (await a.content()).lines.map(({ raw }) => raw)
    for (const raw of [example, settings]) assert.ok(raws.includes(raw), 'as it came')
    await folderHoldsAll(a, 'fresh')
  }))

test('T7 something newer comes for what waits here: the change is kept and told, and not written', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const example = a.saveExample(word, '例文。')
    const note = a.createNote('題', '一')
    await a.pass()
    const base = await a.currentFile(note)
    const { data } = (await a.content()).lines.find(({ id }) => id === example)!
    lockWriting(a)
    a.deleteExample(example)
    a.editNote(note, '二')
    const counts = { ...base.counts, [world.newId()]: 1 }
    const newer = `notes/${note}/${nameOfCounts(counts)}`
    await put(a.part(newer), noteFileText(savedFrom(base, { counts, format: 99 })))
    const line = { kind: 'word-example', id: example, change: world.newId(), time: world.iso(5000) }
    await put(
      a.part('learning/words/x-1.jsonl'),
      `${lineText({ library: a.libraryId, ...line, format: 99, data })}\n`
    )
    assert.equal((await a.pass()).waiting, 2)
    unlock(a)
    a.saveExample(word, '別の例文。')
    for (const what of ['there', 'withdrawn', 'after a restart']) {
      if (what === 'withdrawn') {
        await rm(a.part(newer))
        await rm(a.part('learning/words/x-1.jsonl'))
      }
      if (what === 'after a restart') await a.restart()
      assert.equal((await a.pass({ full: true })).waiting, 2, what)
      assert.deepEqual([a.texts(), a.wordExamples(word)], [['二'], ['別の例文。']], what)
      const { lines, notes } = await a.content()
      assert.ok(!lines.some(({ id, deleted }) => id === example && deleted), what)
      assert.ok(!notes.some(({ body }) => body === bodyOf('二')), what)
      assert.ok(
        notes.some(({ raw }) => raw === base.raw),
        `${what}: every file of the note stays`
      )
      assert.ok(
        lines.some(({ data }) => data.ja === '別の例文。'),
        `${what}: another change is written`
      )
      refused(a, `${what}: the text`, () => a.tryEdit(note, '三'))
    }
  }))

for (const there of [
  'a text the waiting one goes on from',
  'a text it does not go on from'
] as const)
  test(`T7 L6 a text of a newer format lies under the own name, ${there}: it stays, and nothing of the note is written until the update`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('桜')
      const id = a.createNote('題', '一')
      await a.pass()
      const own = await a.currentFile(id)
      a.editNote(id, '二')
      a.saveExample(word, '例文。')
      const follows = there === 'a text the waiting one goes on from'
      const text = follows
        ? own
        : savedFrom(own, {
            counts: { ...own.counts, [world.newId()]: 1 },
            savedAt: world.iso(-30_000),
            body: bodyOf('別の本文')
          })
      const raw = noteFileText(text)
      await put(a.part(own.file), raw)
      // For this program the format of today is a newer one.
      const older = { 'note-file': 0 }
      for (const when of ['at first', 'again', 'after a restart']) {
        if (when !== 'again') await a.restart(older)
        const report = await a.pass({ full: when === 'again' })
        assert.equal(report.waiting, 1, `${when}: the text waits, the example does not`)
        assert.ok(
          report.skipped.some(({ file, reason }) => reason === 'newer' && file.endsWith(own.name)),
          `${when}: it is told`
        )
        assert.deepEqual(
          (await a.noteFiles(id)).map((file) => [file.file, file.raw]),
          [[own.file, raw]],
          `${when}: byte for byte the same, and no file beside it`
        )
        assert.deepEqual(a.texts(), ['二'], when)
        refused(a, `${when}: the text`, () => a.tryEdit(id, '三'))
      }
      await a.restart()
      const reports = await settle(a)
      const copies = reports.flatMap((report) => report.copies)
      const files = await a.noteFiles(id)
      assert.equal((await a.currentFile(id)).body, bodyOf('二'))
      if (follows) {
        assert.deepEqual(copies, [])
        assert.deepEqual(
          files.map(({ file, counts }) => [file, Object.values(counts)]),
          [[own.file, [2]]],
          'the line went on: the text took the place of the older one'
        )
      } else {
        assert.deepEqual(copies, [{ noteId: id, copyId: copyIdOf(text) }])
        assert.deepEqual(a.texts(), ['二', '別の本文'].sort(), 'both are notes')
        assert.equal(files.length, 2, 'the own text lies under a new name')
        assert.equal(await readFile(a.part(own.file), 'utf8'), raw, 'and this one stays')
      }
      await folderHoldsAll(a, 'fresh')
    }))

// A later format may keep its text in another way. The place, the id and the sum are enough to
// know whose text it is; no program of today can release it.
const unlike: Record<string, (id: string) => Record<string, unknown>> = {
  'without counts': (id) => ({ v: 1, id, format: 99, savedAt: FUTURE, title: '題', body: '新' }),
  'with nothing but its numbers and its id': (id) => ({ v: 2, id, format: 1 }),
  'with a kind and data like a line': (id) => ({
    v: 1,
    kind: 'word-example',
    id,
    format: 99,
    data: { text: '新' }
  }),
  // Of a dictionary format 2 is the one of today: the place decides what a file is, not a field.
  'with the kind of a dictionary and its format of today': (id) => ({
    v: 1,
    kind: 'dictionary',
    id,
    format: 2,
    title: '題',
    body: '新'
  }),
  'like a whole line of a dictionary': (id) => lineOf('dictionary', id, 2)
}
const lineOf = (kind: string, id: string, format: number) => ({
  v: 1,
  kind,
  id,
  format,
  deleted: false,
  device: '00000000-0000-4000-a000-0000000000dd',
  change: '00000000-0000-4000-a000-0000000000cc',
  time: '2026-12-27T00:00:00.000Z',
  data:
    kind === 'dictionary'
      ? {
          title: '辞書ではない',
          files: '[]',
          createdAt: '2026-12-27T00:00:00.000Z',
          enabled: 1,
          position: 0,
          trashedAt: null
        }
      : { trashed: true }
})
const FUTURE = '2031-05-05T05:05:05.000Z'
for (const [what, make] of Object.entries(unlike))
  test(`T7 a note file of a newer format, ${what}: it is held under its note, and nothing of the note is written, removed or changed`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('桜')
      const id = a.createNote('題', '一')
      await a.pass()
      const newer = `notes/${id}/${world.newId()}.json`
      const { v, ...fields } = make(id)
      const raw = withSum({ v, library: a.libraryId, ...fields })
      a.editNote(id, '二')
      await put(a.part(newer), raw)
      const folder = async () =>
        printOf(new Map([...(await a.tree())].filter(([file]) => file.includes('/notes/'))), true)
      const before = await folder()
      for (const when of ['at first', 'in a full pass', 'after a restart', 'withdrawn']) {
        if (when === 'after a restart') await a.restart()
        if (when === 'withdrawn') await rm(a.part(newer))
        a.saveExample(word, `例文 ${when}`)
        const report = await a.pass({ full: when === 'in a full pass' })
        assert.equal(report.waiting, 1, `${when}: the text waits, the example does not`)
        if (when !== 'withdrawn') {
          assert.deepEqual(
            report.skipped.map(({ file, reason }) => [file.endsWith(path.basename(newer)), reason]),
            [[true, 'newer']],
            `${when}: it is told`
          )
          assert.deepEqual(await folder(), before, `${when}: byte for byte the same`)
        }
        assert.deepEqual(a.texts(false), ['二'], when)
        assert.deepEqual(a.sql('SELECT id FROM dictionaries'), [], `${when}: no record`)
        refused(a, `${when}: the text`, () => a.tryEdit(id, '三'))
        refused(a, `${when}: the trash`, () => a.tryLife(id, true))
        assert.ok(
          a
            .sql('SELECT * FROM folder_newer')
            .some((row) => ['note', id, raw].every((value) => Object.values(row).includes(value))),
          `${when}: its bytes are kept for the update, under the note`
        )
      }
      // The note of another id is not concerned.
      const other = a.createNote('他', '他の本文')
      assert.equal((await a.pass()).waiting, 1)
      assert.equal((await a.noteFiles(other)).length, 1)
    }))

// With the numbers of today nothing says that it is newer: a new field raises the format. So the
// file is a text of a note that lacks what a text must have.
for (const kind of ['dictionary', 'note', 'a kind of later'])
  test(`T7 a file of a note in the format of today that looks like a line, ${kind}: it is damaged, and the note goes on`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '一')
      await a.pass()
      const name = `notes/${id}/${world.newId()}.json`
      const { v, ...fields } = lineOf(kind, id, 1)
      const raw = withSum({ v, library: a.libraryId, ...fields })
      await put(a.part(name), raw)
      for (const text of ['二', '三']) {
        a.editNote(id, text)
        const report = await a.pass()
        assert.equal(report.waiting, 0, text)
        assert.deepEqual(
          report.skipped.map(({ file, reason }) => [file.endsWith(path.basename(name)), reason]),
          [[true, 'damaged']]
        )
        assert.deepEqual([a.texts(false), a.sql('SELECT id FROM dictionaries')], [[text], []])
        await a.restart()
      }
      assert.deepEqual(a.sql('SELECT * FROM folder_newer'), [], 'nothing is held')
      assert.equal(await readFile(a.part(name), 'utf8'), raw, 'it is not touched')
    }))

for (const moment of ['before the replacement', 'when the new bytes are flushed'] as const)
  test(`T7 L6 a text of a newer format comes under the own name ${moment}: nothing of the note is written any more`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const [id, other] = [a.createNote('題', '一'), a.createNote('他', '他の本文')]
      await a.pass()
      const own = await a.currentFile(id)
      const raw = noteFileText(savedFrom(own, { format: 99, body: bodyOf('新しい形') }))
      a.editNote(id, '二')
      let came = 0
      let mine = false
      a.at = ({ when, what, file }) => {
        if (when === 'before' && what === 'replace') mine = file.includes(id)
        const now =
          moment === 'before the replacement'
            ? when === 'before' && what === 'replace'
            : when === 'step' && what === 'flushed'
        if (!now || !mine || came) return
        came++
        writeFileSync(a.part(own.file), raw)
      }
      assert.equal((await a.pass()).waiting, 1)
      unlock(a)
      assert.equal(came, 1, 'the case is met')
      a.editNote(other, '他の続き')
      for (const restart of [false, false, true]) {
        if (restart) await a.restart()
        assert.equal((await a.pass()).waiting, 1)
        assert.deepEqual(
          (await a.noteFiles(id)).map((file) => [file.file, file.raw]),
          [[own.file, raw]],
          'as it came, and nothing beside it'
        )
        assert.equal(
          (await a.currentFile(other)).body,
          bodyOf('他の続き'),
          'another note is written'
        )
        refused(a, 'the text', () => a.tryEdit(id, '三'))
      }
      assert.deepEqual(a.texts(), ['二', '他の続き'].sort())
    }))
