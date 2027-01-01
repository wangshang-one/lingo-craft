import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, renameSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { appendFile, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  bodyOf,
  copyIdOf,
  DAY,
  folderHoldsAll,
  isRecords,
  latest,
  lineText,
  lockWriting,
  nameOfCounts,
  noteFileText,
  printOf,
  put,
  readPart,
  rebuilt,
  rest,
  sameEverywhere,
  savedFrom,
  settle,
  shuffled,
  sumIsRight,
  twoNotes,
  unlock,
  withWorld,
  type Computer,
  type Point,
  type FoundLine,
  type World
} from './folder-support'
import { createNoteStore } from '../src/main/database/notes'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'

// One folder (0136), package 1a, T1: what was saved last reaches the folder, and T2:
// the state is the same in whatever order lines and files come.

// --- T1 ---------------------------------------------------------------------------

test('T1 a change made while its own write is under way is not taken for written', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const note = a.createNote('題', '一')
    await a.pass()
    // With a file that cannot be opened nothing is filled up, so only the mark can
    // bring the later change into the folder.
    await put(a.part('learning/words/foreign-locked.jsonl'), 'x\n')
    for (const locked of [false, true])
      for (const when of ['before', 'after'] as const) {
        const what = `${when}, ${locked ? 'one file locked' : 'all open'}`
        const example = a.saveExample(word, `例文 ${what}`)
        a.editNote(note, `書く間 ${what}`)
        const met = { append: 0, replace: 0 }
        const lock = (point: Point) => {
          if (locked && point.when === 'before' && point.file.endsWith('locked.jsonl'))
            throw Object.assign(new Error('EBUSY (test)'), { code: 'EBUSY' })
        }
        a.at = (point) => {
          lock(point)
          if (point.when !== when) return
          if (point.what === 'append' && !met.append++) a.deleteExample(example)
          if (point.what === 'replace' && !met.replace++) a.editNote(note, `その後 ${what}`)
        }
        const later = async () => {
          const { lines, notes } = await a.content()
          return (
            latest(lines, 'word-example', example)?.deleted === true &&
            notes.some((file) => file.body === bodyOf(`その後 ${what}`))
          )
        }
        await put(a.part('learning/words/foreign-locked.jsonl'), `${what}\n`)
        const first = await a.pass()
        assert.ok(met.append && met.replace, 'both were being written')
        assert.ok(
          first.waiting > 0 || (await later()),
          `${what}: nothing waits only when the later change is in the folder`
        )
        a.at = lock
        assert.equal((await a.pass()).waiting, 0)
        assert.ok(await later(), `${what}: the later change is in the folder`)
        assert.equal((await a.currentFile(note)).body, bodyOf(`その後 ${what}`))
      }
    a.at = null
    await rm(a.part('learning/words/foreign-locked.jsonl'))
    await a.pass()
    await folderHoldsAll(a, 'fresh')
  }))

test('T1 the disk refuses: every change waits, is told, and goes at the next pass', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await a.pass()
    const word = a.saveWord('桜')
    a.createNote('題', '本文')
    const saved = a.look()
    const before = printOf(await a.tree())
    lockWriting(a, 'ENOSPC')
    for (let time = 0; time < 2; time++) {
      const report = await a.pass()
      // The entry, its place in the word list, and the text of the note.
      assert.equal(report.waiting, 3)
      assert.deepEqual(printOf(await a.tree()), before)
    }
    unlock(a)
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(a.look(), saved)
    assert.ok(a.words.detail(word))
    await folderHoldsAll(a, 'fresh')
  }))

test('T1 the flush fails after half a line: the line is written again on a line of its own', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.saveWord('桜')
    await a.pass()
    a.saveWord('梅')
    const saved = a.look()
    // A disk that fails in the middle of a write cannot be ordered here: half of the
    // bytes are really written, then the error comes.
    const { append } = a.files
    let failed = 0
    let failing = true
    const files = a.files as { append: typeof append }
    files.append = async (file, bytes, inspect) => {
      if (!failing) return append(file, bytes, inspect)
      if (!failed++) await appendFile(file, bytes.subarray(0, Math.floor(bytes.length * 0.7)))
      throw Object.assign(new Error('EIO: the flush failed (test)'), { code: 'EIO' })
    }
    const report = await a.pass()
    failing = false
    assert.ok(failed > 0, 'the case is met')
    assert.ok(report.waiting > 0, 'what may not be on the disk still waits')
    assert.equal((await a.pass()).waiting, 0)
    const { brokenLines } = await a.content()
    assert.equal(brokenLines.length, 1, 'the half line stands alone and spoils no other')
    assert.deepEqual(a.look(), saved)
    const fresh = await rebuilt(a, 'fresh')
    assert.deepEqual(fresh.look(), saved)
  }))

test('T1 the mark cannot be taken away: the change is in the folder and counts once', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await a.pass()
    const word = a.saveWord('桜')
    a.answer(word, 3)
    const note = a.createNote('題', '本文')
    const saved = a.look()
    a.at = ({ when, what }) => {
      if (when === 'after' && (what === 'append' || what === 'replace')) a.refuse = true
    }
    await a.folder.pass().catch(() => undefined)
    assert.ok(a.refused > 0, 'the database was asked after the write')
    a.at = null
    a.refuse = false
    await a.restart()
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(a.look(), saved)
    assert.equal(a.answersCounted(), 1)
    const { lines } = await a.content()
    const byChange = new Map<string, string>()
    for (const line of lines) {
      const key = `${line.kind} ${line.id} ${line.change}`
      assert.equal(byChange.get(key) ?? line.raw, line.raw, 'the same change is the same line')
      byChange.set(key, line.raw)
    }
    assert.deepEqual(Object.values((await a.currentFile(note)).counts), [1])
    await folderHoldsAll(a, 'fresh')
  }))

for (const how of ['away', 'locked'] as const)
  test(`T1 the folder is ${how} for days: counts rise with the edits, not with the tries`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('桜')
      const note = a.createNote('題', '一')
      const other = a.createNote('他', '他の本文')
      await a.pass()
      const away = `${a.root}-away`
      if (how === 'away') await rename(a.root, away)
      else lockWriting(a, 'EBUSY')
      const tries = async (waiting: number) => {
        for (let hour = 0; hour < 3; hour++) {
          world.tick(DAY / 3)
          const report = await a.folder.pass()
          assert.equal(report.state, how === 'away' ? 'missing' : 'ours')
          assert.equal(report.waiting, waiting)
        }
      }
      a.editNote(note, '二')
      await tries(1)
      const example = a.saveExample(word, '間の例文。')
      a.trashNote(other)
      await tries(3)
      a.restoreNote(other)
      a.editNote(note, '三')
      a.deleteExample(example)
      // One text, one trash state, one record: twice changed is still one thing.
      await tries(3)
      await a.restart()
      if (how === 'locked') lockWriting(a, 'EBUSY')
      await tries(3)
      const saved = a.look()
      if (how === 'away') await rename(away, a.root)
      else unlock(a)
      assert.equal((await a.pass()).waiting, 0)
      assert.deepEqual(a.look(), saved)
      const file = await a.currentFile(note)
      assert.deepEqual(Object.values(file.counts), [3], 'made once and changed twice')
      assert.equal(file.body, bodyOf('三'))
      assert.deepEqual(Object.values((await a.currentFile(other)).counts), [1])
      const { lines } = await a.content()
      assert.equal(latest(lines, 'word-example', example)?.deleted, true)
      assert.deepEqual(latest(lines, 'note', other)?.data, { trashed: false })
      await folderHoldsAll(a, 'fresh')
    }))

test('T1 a transaction that is rolled back leaves no count, no time and no line', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    await a.pass()
    const before = printOf(await a.tree(), true)
    const store = createNoteStore(a.engine)
    const failing = createNoteOperations({
      // The app's own save; only the last step of its transaction, the receipt, fails.
      store: {
        transaction: (work) =>
          store.transaction((tx) =>
            work({
              ...tx,
              saveReceipt() {
                throw new Error('no receipt (test)')
              }
            })
          )
      },
      newId: world.newId,
      now: a.now,
      requestBudget: defaultNoteBudgets.request,
      bodyBudget: defaultNoteBudgets.body
    })
    const { note: now } = a.noteNow(note)
    for (let time = 0; time < 3; time++) {
      world.tick()
      const result = failing.submit(
        { source: 'ui', ...a.caller },
        {
          contractVersion: 1,
          libraryId: a.libraryId,
          requestId: world.newId(),
          useCase: 'notes.update',
          useCaseVersion: 1,
          input: {
            contractVersion: 1,
            libraryId: a.libraryId,
            noteId: note,
            changes: { body: { expectedRevision: now.bodyRevision, json: bodyOf('戻された') } }
          }
        }
      )
      assert.equal(result.kind, 'unresolved')
    }
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(printOf(await a.tree(), true), before)
    a.editNote(note, '二')
    await a.pass()
    assert.deepEqual(Object.values((await a.currentFile(note)).counts), [2])
  }))

test('T1 a restart before the first pass: everything saved before it still goes', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    a.saveExample(word, '桜が咲く。')
    a.answer(word, 3)
    a.trashNote(a.createNote('題', '本文'))
    const saved = a.look()
    await a.restart()
    await a.restart()
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(a.look(), saved)
    await folderHoldsAll(a, 'fresh')
  }))

test('T1 a save here is not reported as a change from elsewhere', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    const note = a.createNote('題', '本文')
    a.saveWord('桜')
    const own = await a.pass()
    assert.deepEqual([own.notes, own.other, own.copies], [[], false, []])
    assert.deepEqual([(await a.pass()).notes, (await a.pass()).other], [[], false])
    await drive.deliver()
    const taken = await b.pass()
    assert.deepEqual([taken.notes, taken.other], [[note], true], 'and there it is')
    const again = await b.pass()
    assert.deepEqual([again.notes, again.other], [[], false], 'once')
  }))

// --- T2 ---------------------------------------------------------------------------

// Two computers fill a folder with every kind of record; many are changed twice.
async function full(world: World) {
  const { a, b, drive } = await world.pair()
  const material = a.addMaterial('本.pdf')
  const word = a.saveWord('桜', 1000, {
    resourceId: material.resourceId,
    assetId: material.assetId,
    assetSize: material.assetSize,
    anchor: { kind: 'pdf-text', page: 3, text: '桜の庭', rects: [[0.1, 0.1, 0.2, 0.1]] }
  })
  a.saveExample(word, '桜が咲く。')
  a.deleteExample(a.saveExample(word, '消した例文。'))
  a.unsaveWord(a.saveWord('梅', 1001))
  a.answer(word, 3)
  a.readTo(material.resourceId, 4)
  a.addImage()
  const dictionaries = ['一', '二', '三'].map((title) => a.addDictionary(title))
  a.saveLook(dictionaries[0], { css: 'a{}' })
  a.saveLook(dictionaries[0], { css: 'b{}' })
  const note = a.createNote('題', '本文', [a.addImage('note.png')])
  a.trashNote(a.createNote('ごみ箱', 'ごみ箱の本文'))
  await a.pass()
  await drive.deliver()
  await b.pass()
  b.readTo(material.resourceId, 9)
  b.changeDictionary({ kind: 'move', id: dictionaries[2], direction: 'up' })
  b.purgeDictionary(dictionaries[1])
  b.setLimit(7)
  b.undo(b.answer(word, 1))
  b.answer(word, 4, { sequence: 2 })
  b.editNote(note, '本文 B')
  b.speak('桜', { kind: 'failed', error: 'network' })
  await rest(drive, a, b)
  sameEverywhere(a, b)
  return { a, b, drive, word, note, material }
}
const inFile = (lines: readonly string[]) => lines.map((line) => `${line}\n`).join('')

test('T2 lines in any order, twice, in files with other names, all at once or little by little', () =>
  withWorld(async (world) => {
    const { a } = await full(world)
    const shown = a.look()
    const { lines, notes } = await a.content()
    const kinds = new Set(lines.map((line) => line.kind))
    for (const kind of [
      'resource',
      'asset',
      'reading-position',
      'dictionary',
      'dictionary-style',
      'dictionary-style-version',
      'language-entry',
      'entry-save',
      'excerpt',
      'encounter',
      'exercise',
      'review-event',
      'review-retraction',
      'review-settings',
      'speaking-attempt',
      'word-example',
      'managed-asset',
      'note'
    ])
      assert.ok(kinds.has(kind), `the folder holds a record of the kind ${kind}`)
    for (let run = 0; run < 6; run++) {
      const c = await world.computer(`C${run}`, { library: a.libraryId })
      const order = shuffled(world.random, [...lines, ...lines.slice(0, 20)])
      const steps = run === 0 ? 1 : 12
      const size = Math.ceil(order.length / steps)
      const texts = shuffled(world.random, notes)
      for (let step = 0; step < steps; step++) {
        const part = order.slice(step * size, (step + 1) * size).map((line) => line.raw)
        const name = [
          `learning/words/2026-12.${a.id}.jsonl`,
          `learning/words/2026-12.${a.id} (conflicted copy ${step}).jsonl`,
          `settings/alternate-${step}.jsonl`
        ][step % 3]
        const file = c.part(name)
        const before = await readFile(file, 'utf8').catch(() => '')
        await put(file, before + inFile(part))
        for (const note of texts.splice(0, Math.ceil(notes.length / steps)))
          await put(c.part(note.file), note.raw)
        await c.pass()
      }
      for (const note of texts) await put(c.part(note.file), note.raw)
      await c.pass()
      assert.deepEqual(c.look(), shown, `run ${run}`)
      c.close()
    }
  }))

// Which of two lines of one record counts, whatever the order they come in.
const example = (world: World, entryId: string, id: string, ja: string, time: string) => ({
  kind: 'word-example',
  id,
  change: world.newId(),
  time,
  data: {
    entryId,
    ja,
    reading: null,
    zh: null,
    source: 'user',
    model: null,
    edited: 1,
    createdAt: '2026-12-01T00:00:00.000Z'
  }
})

test('T2 the later line counts; at equal times the greater id of the change', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    await a.pass()
    const early = world.iso(-5000)
    const late = world.iso(-4000)
    const [low, high] = [
      '10000000-0000-4000-a000-000000000000',
      'f0000000-0000-4000-a000-000000000000'
    ]
    const cases: [string, ReturnType<typeof example>[]][] = [
      [
        '後',
        [
          { ...example(world, word, '', '前', early), change: high },
          { ...example(world, word, '', '後', late), change: low }
        ]
      ],
      [
        '大',
        [
          { ...example(world, word, '', '小', late), change: low },
          { ...example(world, word, '', '大', late), change: high }
        ]
      ]
    ]
    let file = 0
    for (const [wanted, lines] of cases)
      for (const order of [lines, [...lines].reverse()])
        for (const together of [true, false]) {
          const id = world.newId()
          const texts = order.map((line) => lineText({ library: a.libraryId, ...line, id }))
          const path = a.part(`learning/words/foreign-${file++}.jsonl`)
          await put(path, `${texts[0]}\n${together ? `${texts[1]}\n` : ''}`)
          await a.pass()
          if (!together) {
            await put(path, inFile(texts))
            await a.pass()
          }
          const shown = a.sql<{ ja: string; updated_at: string }>(
            'SELECT ja, updated_at FROM word_examples WHERE id = ?',
            id
          )
          assert.deepEqual(
            shown.map((row) => ({ ...row })),
            [{ ja: wanted, updated_at: late }]
          )
        }
  }))

test('T2 an exercise stays as it was first asked: the earliest line counts', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.saveWord('桜', 1000))
    const word = a.words.list()[0].entryId
    a.answer(word, 3, { meaning: '先の意味' })
    b.answer(word, 1, { meaning: '後の意味' })
    await rest(drive, b, a)
    for (const computer of [a, b, await rebuilt(b, 'fresh')]) {
      const [row] = computer.sql<{ prompt_json: string }>('SELECT prompt_json FROM exercises')
      assert.ok(row.prompt_json.includes('先の意味'), `${computer.name}: as it was first asked`)
      assert.equal(computer.answersCounted(), 2, 'both answers count')
    }
    sameEverywhere(a, b)
    // At equal times the smaller id of the change.
    const [{ id, prompt_json }] = a.sql<{ id: string; prompt_json: string }>(
      'SELECT id, prompt_json FROM exercises'
    )
    const time = world.iso(-DAY)
    const asked = (meaning: string, change: string) =>
      lineText({
        library: a.libraryId,
        kind: 'exercise',
        id,
        change,
        time,
        data: {
          entryId: word,
          kind: 'recognition',
          prompt: prompt_json.replace('先の意味', meaning),
          createdAt: time
        }
      })
    await put(
      a.part('learning/words/foreign-1.jsonl'),
      inFile([asked('大', 'f0000000-0000-4000-a000-000000000000')])
    )
    await a.pass()
    await put(
      a.part('learning/words/foreign-2.jsonl'),
      inFile([asked('小', '10000000-0000-4000-a000-000000000000')])
    )
    await a.pass()
    const [after] = a.sql<{ prompt_json: string }>('SELECT prompt_json FROM exercises')
    assert.ok(after.prompt_json.includes('小'))
  }))

test('T2 the last line cut at every byte: no other line is lost, and it counts when it is whole', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    await a.pass()
    const first = lineText({
      ...example(world, word, world.newId(), '初めの行。', world.iso()),
      library: a.libraryId
    })
    const id = world.newId()
    const last = Buffer.from(
      `${lineText({ ...example(world, word, id, '最後の行。', world.iso()), library: a.libraryId })}\n`
    )
    const file = a.part('learning/words/2026-12.foreign.jsonl')
    for (let length = 0; length <= last.length; length++) {
      await put(file, Buffer.concat([Buffer.from(`${first}\n`), last.subarray(0, length)]))
      await a.pass()
      const shown = a.wordExamples(word)
      assert.ok(shown.includes('初めの行。'), `cut after ${length} bytes`)
      // A whole line whose line end has not come yet may count already.
      if (length < last.length - 1) assert.ok(!shown.includes('最後の行。'), `${length} bytes`)
      if (length === last.length) assert.ok(shown.includes('最後の行。'), 'whole')
    }
    assert.equal(a.saveExample(word, '次の例文。').length, 36)
    assert.equal((await a.pass()).waiting, 0)
  }))

test('T2 the own file of records cut in its last line: what is lost is written again', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    a.saveExample(word, '初めの例文。')
    await a.pass()
    a.saveExample(word, '最後の例文。')
    await a.pass()
    const saved = a.look()
    const file = a.part(`learning/words/2026-12.${a.id}.jsonl`)
    const whole = await readFile(file)
    const start = whole.lastIndexOf('\n', whole.length - 2) + 1
    const wanted = new Set(whole.toString('utf8').split('\n').filter(Boolean))
    // Every place near both ends of the line, and one in nine between.
    for (
      let length = start;
      length < whole.length;
      length += length - start > 5 && whole.length - length > 25 ? 9 : 1
    ) {
      await put(file, whole.subarray(0, length))
      const report = await a.pass()
      assert.equal(report.waiting, 0)
      const { lines } = await a.content()
      const found = new Set(lines.map((line) => line.raw))
      for (const line of wanted) assert.ok(found.has(line), `cut at byte ${length}: ${line}`)
    }
    assert.deepEqual(a.look(), saved)
  }))

test('T2 a line damaged in the middle is passed over and told; the others count', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.saveWord('桜'))
    const word = a.words.list()[0].entryId
    for (const text of ['一。', '二。', '三。']) a.saveExample(word, text)
    await a.pass()
    await drive.deliver()
    const file = b.part(`learning/words/2026-12.${a.id}.jsonl`)
    const whole = await readFile(file)
    const damaged = Buffer.from(whole)
    damaged[whole.indexOf('二。') + 1] ^= 1
    await put(file, damaged)
    const report = await b.pass()
    assert.deepEqual(b.wordExamples(word), ['一。', '三。'])
    const told = report.skipped.filter(({ reason }) => reason === 'damaged')
    assert.equal(told.length, 1, JSON.stringify(report.skipped))
    assert.ok(told[0].file === b.part(`learning/words/2026-12.${a.id}.jsonl`))
    assert.deepEqual(await readFile(file), damaged, 'a foreign file is not touched')

    // The same damage in the file of the computer that wrote it: written again.
    await put(a.part(`learning/words/2026-12.${a.id}.jsonl`), damaged)
    await a.pass()
    assert.deepEqual(a.wordExamples(word), ['一。', '三。', '二。'])
    const { lines } = await a.content()
    assert.ok(lines.some((line) => line.data.ja === '二。'))
  }))

// U+FFFD is a sign like any other; it is also what a reader makes of bytes that are no text.
for (const how of ['inside a sign', 'where it then reads like its text'] as const)
  test(`T2 a line broken ${how} beside a line that holds the sign U+FFFD: only the broken one is passed over`, () =>
    withWorld(async (world) => {
      const { a } = await world.pair((a) => void a.saveWord('桜'))
      const word = a.words.list()[0].entryId
      const line = (text: string) =>
        Buffer.from(
          inFile([
            lineText({
              ...example(world, word, world.newId(), text, world.iso()),
              library: a.libraryId
            })
          ])
        )
      const sign = Buffer.from('\ufffd')
      const whole = line(how === 'inside a sign' ? '壊れた。' : '壊\ufffdれた。')
      const at = how === 'inside a sign' ? whole.indexOf('壊') + 1 : whole.indexOf(sign)
      const length = how === 'inside a sign' ? 1 : sign.length
      const broken = Buffer.concat([
        whole.subarray(0, at),
        Buffer.from(how === 'inside a sign' ? [] : [0xff]),
        whole.subarray(at + length)
      ])
      const lines = [line('前の\ufffd。'), broken, line('後の\ufffd。'), line('普通。')]
      const name = 'learning/words/2026-12.foreign.jsonl'
      await put(a.part(name), Buffer.concat(lines))
      const wanted = ['前の\ufffd。', '後の\ufffd。', '普通。'].sort()
      const told = [[true, 2, 'damaged']]
      const check = async (computer: Computer, full: boolean) => {
        const { skipped } = await computer.pass({ full })
        assert.deepEqual(computer.wordExamples(word), wanted, computer.name)
        assert.deepEqual(
          skipped.map(({ file, line, reason }) => [
            file.endsWith('2026-12.foreign.jsonl'),
            line,
            reason
          ]),
          told,
          `${computer.name}: only that line is told`
        )
      }
      await check(a, false)
      await check(a, true)
      await check(await rebuilt(a, 'fresh'), true)
      assert.deepEqual(await readFile(a.part(name)), Buffer.concat(lines), 'it is not touched')
    }))

test('T1 T2 a line of the own file is broken where it then reads like its text: it is written again whole, and only then counts as written', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    a.saveExample(word, '壊\ufffdれた。')
    a.saveExample(word, '普通。')
    await a.pass()
    const log = a.part(`learning/words/2026-12.${a.id}.jsonl`)
    const whole = await readFile(log)
    const sign = Buffer.from('\ufffd')
    const at = whole.indexOf(sign)
    const line = whole.subarray(whole.lastIndexOf('\n', at) + 1, whole.indexOf('\n', at) + 1)
    const broken = Buffer.concat([
      whole.subarray(0, at),
      Buffer.from([0xff]),
      whole.subarray(at + sign.length)
    ])
    assert.equal(broken.toString('utf8'), whole.toString('utf8'), 'the case: it reads the same')
    await put(log, broken)
    for (const restart of [false, true]) {
      if (restart) await a.restart()
      lockWriting(a)
      assert.equal((await a.pass()).waiting, 1, 'it is due, and nothing was written')
      assert.deepEqual(await readFile(log), broken)
    }
    unlock(a)
    const report = await a.pass()
    const now = await readFile(log)
    assert.ok(now.includes(line), 'the whole line lies in the file, byte for byte')
    assert.deepEqual(now, Buffer.concat([broken, line]), 'added once, nothing changed')
    assert.equal(report.waiting, 0)
    assert.equal((await a.pass({ full: true })).waiting, 0)
    assert.deepEqual(await readFile(log), now, 'and not again')
    await folderHoldsAll(a, 'fresh')
  }))

test('T2 a line with a right sum whose fields fail their check is passed over, nothing else', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    await a.pass()
    const good = example(world, word, world.newId(), '良い。', world.iso())
    const id = world.newId()
    const bad = {
      ...example(world, word, id, '悪い。', world.iso()),
      data: { ...good.data, ja: 7 }
    }
    const path = {
      kind: 'asset',
      id: world.newId(),
      change: world.newId(),
      time: world.iso(),
      data: {
        resourceId: 'r',
        relativePath: '../outside.pdf',
        originalName: 'outside.pdf',
        size: 1,
        fingerprint: null
      }
    }
    await put(
      a.part('learning/words/foreign-1.jsonl'),
      inFile([
        lineText({ ...bad, library: a.libraryId }),
        lineText({ ...path, library: a.libraryId }),
        lineText({ ...good, library: a.libraryId })
      ])
    )
    const report = await a.pass()
    assert.deepEqual(a.wordExamples(word), ['良い。'])
    assert.deepEqual(a.sql('SELECT * FROM word_examples WHERE id = ?', id), [])
    assert.deepEqual(a.resources.list(), [])
    assert.equal(report.skipped.length, 2)
  }))

test('T2 a clock set back by a year: the later change still counts, also after a restart', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.saveWord('桜'))
    const word = a.words.list()[0].entryId
    const dictionary = a.addDictionary('一')
    const example = a.saveExample(word, '例文。')
    await rest(drive, a, b)
    let before = latest((await a.content()).lines, 'dictionary', dictionary)!
    const steps: [string, Computer, boolean][] = [
      ['二', a, false],
      ['三', a, true],
      // This one never wrote; it has only read lines of the later time.
      ['四', b, true]
    ]
    for (const [title, computer, restart] of steps) {
      computer.skew = -365 * DAY
      if (restart) await computer.restart()
      computer.changeDictionary({ kind: 'rename', id: dictionary, title })
      await rest(drive, a, b)
      assert.deepEqual([a.dictionaryTitles(), b.dictionaryTitles()], [[title], [title]])
      const now = latest((await a.content()).lines, 'dictionary', dictionary)!
      assert.ok(now.time > before.time, `${title}: later than every line before`)
      assert.ok(
        path.posix.basename(now.file).startsWith(`${now.time.slice(0, 7)}.`),
        'in the file of its month'
      )
      before = now
    }
    b.deleteExample(example)
    const note = a.createNote('題', '一')
    a.editNote(note, '二')
    await rest(drive, a, b)
    assert.deepEqual(a.wordExamples(word), [])
    const file = await a.currentFile(note)
    assert.ok(file.savedAt > before.time, 'the time of a text follows the same clock')
    sameEverywhere(a, b)
  }))

test('T2 the clock goes back between two changes that both wait, with a restart: the second is later', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const note = a.createNote('題', '一')
    const id = a.addDictionary('一')
    await a.pass()
    // Nothing of these reaches the folder, so only this database knows their time.
    const time = (table: string, row: string) =>
      a.sql<{ updated_at: string }>(`SELECT updated_at FROM ${table} WHERE id = ?`, row)[0]
        .updated_at
    a.world.tick(DAY)
    a.changeDictionary({ kind: 'rename', id, title: '二' })
    a.editNote(note, '二')
    const before = [time('dictionaries', id), time('notes', note)].sort().at(-1)!
    a.skew = -365 * DAY
    await a.restart()
    a.changeDictionary({ kind: 'rename', id, title: '三' })
    a.editNote(note, '三')
    const example = a.saveExample(word, '例文。')
    await a.pass()
    const { lines } = await a.content()
    assert.ok(latest(lines, 'dictionary', id)!.time > before, 'the record')
    assert.ok(latest(lines, 'word-example', example)!.time > before, 'another record')
    assert.ok((await a.currentFile(note)).savedAt > before, 'the text')
  }))

const FUTURE = '2031-05-05T05:05:05.000Z'
// What came with the greatest time and does not count itself, or counts for something else.
const passedOver: Record<
  string,
  (a: Computer, word: string, mine: string) => Promise<[string, string]>
> = {
  'an exercise asked later': async (a, word) => {
    a.answer(word, 3)
    const [{ id, prompt_json }] = a.sql<{ id: string; prompt_json: string }>(
      'SELECT id, prompt_json FROM exercises'
    )
    const data = { entryId: word, kind: 'recognition', prompt: prompt_json, createdAt: FUTURE }
    return line(a, { kind: 'exercise', id, change: a.world.newId(), time: FUTURE, data })
  },
  'fields that fail their check': async (a, word) => {
    const bad = example(a.world, word, a.world.newId(), '', FUTURE)
    return line(a, { ...bad, data: { ...bad.data, ja: 7 } })
  },
  'the time a record was made': async (a, word) => {
    const made = example(a.world, word, a.world.newId(), '来た。', a.world.iso())
    return line(a, { ...made, data: { ...made.data, createdAt: FUTURE } })
  },
  'a newer format': async (a, word, mine) =>
    line(a, { ...example(a.world, word, mine, '新しい版。', FUTURE), format: 99 }),
  'an unknown kind': async (a) =>
    line(a, {
      kind: 'grammar-point',
      id: a.world.newId(),
      change: a.world.newId(),
      time: FUTURE,
      data: {}
    }),
  'the time a text was saved': (a) => textAt(a, { savedAt: FUTURE }),
  'the time a note was made': (a) => textAt(a, { savedAt: a.world.iso(), createdAt: FUTURE })
}
const line = (a: Computer, value: Parameters<typeof lineText>[0]): [string, string] => [
  'learning/words/2031-05.foreign.jsonl',
  inFile([lineText({ ...value, library: a.libraryId })])
]
async function textAt(
  a: Computer,
  times: { savedAt: string; createdAt?: string }
): Promise<[string, string]> {
  const [id, counts] = [a.world.newId(), { [a.world.newId()]: 1 }]
  const text = noteFileText({
    library: a.libraryId,
    id,
    counts,
    title: '題',
    body: bodyOf('来た本文'),
    ...times
  })
  return [`notes/${id}/${nameOfCounts(counts)}`, text]
}
for (const [what, make] of Object.entries(passedOver))
  test(`T2 the time of everything that was read counts: ${what}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('桜')
      const mine = a.saveExample(word, '自分の。')
      const [file, content] = await make(a, word, mine)
      await a.pass()
      const time = (id: string) =>
        a.sql<{ updated_at: string }>('SELECT updated_at FROM word_examples WHERE id = ?', id)[0]
          .updated_at
      // Damaged, it says nothing.
      await put(a.part(file), content.replace(/"sum":"./, '"sum":"x'))
      await a.pass()
      assert.ok(time(a.saveExample(word, '前の。')) < FUTURE, 'a wrong sum gives no time')
      // Of the same size: with a time of its own it is seen as another file.
      await put(a.part(file), content, new Date(FUTURE))
      await a.pass()
      await rm(a.part(file))
      await a.restart()
      const next = a.saveExample(word, '次の。')
      assert.ok(time(next) > FUTURE, `${time(next)} is later than ${FUTURE}`)
      await a.pass()
      const written = latest((await a.content()).lines, 'word-example', next)!
      assert.equal(written.time, time(next))
      assert.equal(written.file, `learning/words/2031-05.${a.id}.jsonl`)
    }))

test('T2 an answer before its exercise and an undo before its answer', () =>
  withWorld(async (world) => {
    const { a } = await world.pair((a) => void a.saveWord('桜'))
    const word = a.words.list()[0].entryId
    a.answer(word, 3)
    a.undo(a.answer(word, 1, { sequence: 2 }))
    await a.pass()
    const { lines } = await a.content()
    const only = (kind: string) => inFile(lines.filter((l) => l.kind === kind).map((l) => l.raw))
    const c = await world.computer('C', { library: a.libraryId })
    const steps: [string, number][] = [
      ['review-retraction', 0],
      ['review-event', 0],
      ['exercise', 1],
      ['language-entry', 1],
      ['entry-save', 1]
    ]
    for (const [kind, counted] of steps) {
      await put(c.part(`learning/words/late-${kind}.jsonl`), only(kind))
      await c.pass()
      assert.equal(c.answersCounted(), counted, `after ${kind}`)
    }
    assert.deepEqual(c.look(), a.look())
  }))

test('T2 an undo written again by the other computer still counts', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.saveWord('桜'))
    const word = a.words.list()[0].entryId
    a.undo(a.answer(word, 1))
    await rest(drive, a, b)
    assert.equal(b.answersCounted(), 0)
    // Every file of the first computer is gone; the second one has the records.
    for (const file of (await b.tree()).keys())
      if (isRecords(file) && file.endsWith(`.${a.id}.jsonl`)) await rm(path.join(b.root, file))
    await b.pass()
    const { lines } = await b.content()
    assert.ok(lines.length > 0 && lines.every((line) => line.file.endsWith(`.${b.id}.jsonl`)))
    const undo = lines.find((line) => line.kind === 'review-retraction')!
    assert.equal(undo.device, a.deviceId, 'the device of the record, not of who writes the line')
    const fresh = await rebuilt(b, 'fresh')
    assert.equal(fresh.answersCounted(), 0, 'the answer is still taken back')
    assert.deepEqual(fresh.look(), b.look())
  }))

// Nothing can be written here. What came is compared at once, and then the drive takes it
// back, the program ends and the other computer is never seen again.
for (const winner of ['what came', 'what is here'] as const)
  test(`T1 T2 nothing can be written, lines come and are withdrawn, the program ends: ${winner} counts, at once and for good`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      a.saveExample(a.saveWord('桜', 1000), '例文。')
      a.addDictionary('一')
      const note = a.createNote('題', '初め')
      a.createNote('題', '残る本文')
      await a.pass()
      const word = a.words.list()[0].entryId
      const [mine] = a.words.detail(word)!.examples
      const base = await a.currentFile(note)
      const dictionary = (await a.content()).lines.find(({ kind }) => kind === 'dictionary')!

      lockWriting(a, 'EBUSY')
      world.tick()
      const early = world.iso()
      a.deleteExample(mine.id)
      a.changeDictionary({ kind: 'rename', id: dictionary.id, title: '待つ名' })
      a.answer(word, 3, { meaning: 'ここの意味' })
      a.editNote(note, '待つ本文')
      world.tick()
      const late = world.iso()
      const comes = winner === 'what came'
      const [time, asked] = comes ? [late, early] : [early, late]
      const [{ id: exercise, prompt_json }] = a.sql<{ id: string; prompt_json: string }>(
        'SELECT id, prompt_json FROM exercises'
      )
      const foreign = {
        example: lineText({
          ...example(world, word, mine.id, '来た例文。', time),
          library: a.libraryId
        }),
        dictionary: lineText({
          ...dictionary,
          change: world.newId(),
          time,
          data: { ...dictionary.data, title: '来た名' }
        }),
        exercise: lineText({
          library: a.libraryId,
          kind: 'exercise',
          id: exercise,
          change: world.newId(),
          time: asked,
          data: {
            entryId: word,
            kind: 'recognition',
            prompt: prompt_json.replace('ここの意味', '来た意味'),
            createdAt: asked
          }
        }),
        // It has seen the text this computer went on from, and a line of edits of its own.
        deletion: lineText({
          library: a.libraryId,
          kind: 'note-deletion',
          id: note,
          change: world.newId(),
          time,
          data: { counts: { ...base.counts, [world.newId()]: 3 }, from: null }
        })
      }
      await put(a.part('learning/words/foreign-1.jsonl'), inFile(Object.values(foreign)))
      const [key] = Object.keys(base.counts)
      const copy = copyIdOf({ ...base, counts: { [key]: 2 }, body: bodyOf('待つ本文') })
      const check = (when: string) => {
        assert.deepEqual(a.wordExamples(word), comes ? ['来た例文。'] : [], when)
        assert.deepEqual(a.dictionaryTitles(), [comes ? '来た名' : '待つ名'], when)
        const [row] = a.sql<{ prompt_json: string }>('SELECT prompt_json FROM exercises')
        assert.ok(row.prompt_json.includes(comes ? '来た意味' : 'ここの意味'), when)
        assert.equal(a.answersCounted(), 1, when)
        for (const [table, raw] of [
          ['word_examples', foreign.example],
          ['dictionaries', foreign.dictionary],
          ['exercises', foreign.exercise]
        ]) {
          const { id, change, time } = JSON.parse(raw)
          const [stamp] = a.sql(`SELECT change_id, updated_at FROM ${table} WHERE id = ?`, id)
          const same = stamp.change_id === change && stamp.updated_at === time
          assert.equal(same, comes, `${when}: ${table} has the id and the time of the winner`)
        }
        assert.deepEqual(
          a
            .notes()
            .map(({ id, text, trashed }) => [text, trashed, id === copy])
            .sort(),
          [
            ['待つ本文', false, true],
            ['残る本文', false, false]
          ].sort(),
          `${when}: the deletion holds, and the text it has not seen is a note of its own`
        )
      }
      assert.ok((await a.pass()).waiting > 0)
      check('in the pass that read them')
      await rm(a.part('learning/words/foreign-1.jsonl'))
      await a.restart()
      check('after the end of the program')
      lockWriting(a, 'EBUSY')
      const second = await a.pass({ full: true })
      assert.ok(second.waiting > 0)
      assert.deepEqual([second.notes, second.copies, second.other], [[], [], false])
      check('in a full pass without the files')
      unlock(a)
      assert.equal((await a.pass()).waiting, 0)
      check('when it can write again')
      const raws = (await a.content()).lines.map(({ raw }) => raw)
      const [wins, always] = [
        [foreign.example, foreign.dictionary, foreign.exercise],
        foreign.deletion
      ]
      assert.ok(raws.includes(always), 'a deletion is written again as it was')
      if (comes) for (const raw of wins) assert.ok(raws.includes(raw), 'byte for byte as it came')
      assert.equal(new Set(raws).size, raws.length)
      await folderHoldsAll(a, 'fresh')
    }))

test('T2 a change made here after the foreign line was seen is the later one', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.addDictionary('一'))
    const [{ id }] = a.dictionaries.list()
    b.skew = 3 * DAY
    lockWriting(a)
    a.changeDictionary({ kind: 'rename', id, title: '待つ名' })
    b.changeDictionary({ kind: 'rename', id, title: '三日後の名' })
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    await a.pass()
    assert.deepEqual(a.dictionaryTitles(), ['三日後の名'], 'it counts at once')
    a.changeDictionary({ kind: 'rename', id, title: '見た後の名' })
    unlock(a)
    await rest(drive, a, b)
    assert.deepEqual([a.dictionaryTitles(), b.dictionaryTitles()], [['見た後の名'], ['見た後の名']])
  }))

for (const how of ['on the next date', 'by a full pass'] as const)
  test(`T2 a file changed inside with the same size and time is found ${how}`, () =>
    withWorld(async (world) => {
      const { a } = await world.pair((a) => {
        a.saveExample(a.saveWord('桜'), '自分の例文。')
      })
      const word = a.words.list()[0].entryId
      const at = new Date('2026-12-20T00:00:00.000Z')
      const foreign = a.part('learning/words/foreign-1.jsonl')
      const ids = [world.newId(), world.newId()]
      const line = (id: string, ja: string) =>
        `${lineText({ ...example(world, word, id, ja, world.iso()), library: a.libraryId })}\n`
      await put(foreign, line(ids[0], '甲の例文。'), at)
      const own = a.part(`learning/words/2026-12.${a.id}.jsonl`)
      await put(own, await readFile(own), at)
      await a.pass({ full: true })
      const { size } = await stat(foreign)

      await put(foreign, line(ids[1], '乙の例文。'), at)
      assert.equal((await stat(foreign)).size, size, 'the same size')
      assert.equal((await stat(foreign)).mtimeMs, at.getTime(), 'and the same time')
      const text = await readFile(own, 'utf8')
      await put(own, text.replace('自分の例文。', '自分の例六。'), at)

      if (how === 'on the next date') world.tick(2 * DAY)
      assert.equal((await a.pass({ full: how === 'by a full pass' })).waiting, 0)
      assert.ok(a.wordExamples(word).includes('乙の例文。'), 'found')
      const { lines } = await a.content()
      for (const ja of ['自分の例文。', '甲の例文。', '乙の例文。'])
        assert.ok(
          lines.some((found) => found.data.ja === ja),
          `${ja}: its line is there again`
        )
    }))

test('T2 a full reading can be asked for; a pass with nothing new reads no file again', () =>
  withWorld(async (world) => {
    const { a } = await full(world)
    a.forget()
    await a.pass()
    assert.deepEqual(
      a.points.filter(
        ({ when, what, file }) =>
          when === 'before' && what === 'read' && !file.endsWith('vault.json')
      ),
      [],
      'known files are not read again'
    )
    assert.deepEqual(a.changed(), [], 'and nothing is written')
    a.forget()
    await a.pass({ full: true })
    const read = new Set(a.points.filter(({ what }) => what === 'read').map(({ file }) => file))
    for (const file of (await a.tree()).keys())
      if (/\.jsonl?$/.test(file)) assert.ok(read.has(file), `${file} is read when all is asked`)
  }))

test('T2 a computer appends only to its own files and never changes a line', () =>
  withWorld(async (world) => {
    const { a, b, drive, word } = await full(world)
    const lines = (found: readonly FoundLine[], file: string) =>
      found.filter((line) => line.file === file).map((line) => line.raw)
    const before = await a.content()
    a.forget()
    b.forget()
    a.saveExample(word, '追加。')
    b.saveExample(word, '追加 B。')
    await rest(drive, a, b)
    for (const computer of [a, b])
      for (const { file } of computer.changed('append'))
        assert.ok(isRecords(file) && file.endsWith(`.${computer.id}.jsonl`), file)
    const after = await readPart(a.root)
    for (const file of new Set(before.lines.map((line) => line.file)))
      assert.deepEqual(
        lines(after.lines, file).slice(0, lines(before.lines, file).length),
        lines(before.lines, file),
        `${file} only grows`
      )
    const raw = await readFile(a.part(`learning/words/2026-12.${a.id}.jsonl`), 'utf8')
    assert.ok(raw.split('\n').filter(Boolean).every(sumIsRight))
  }))

// --- what a pass must look at again ------------------------------------------------

test('T1 the disk refuses the file of records: every note is written all the same', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const old = a.createNote('題', '一')
    await a.pass()
    a.saveWord('桜')
    a.editNote(old, '二')
    const fresh = a.createNote('新しい題', '新しい本文')
    a.at = ({ when, what }) => {
      if (when === 'before' && what === 'append')
        throw Object.assign(new Error('EBUSY (test)'), { code: 'EBUSY' })
    }
    const report = await a.pass()
    assert.ok(report.waiting > 0, 'the word waits')
    assert.deepEqual(
      [await a.noteFiles(old), await a.noteFiles(fresh)].map((files) =>
        files.some(({ body }) => [bodyOf('二'), bodyOf('新しい本文')].includes(body))
      ),
      [true, true],
      'both notes are in the folder'
    )
    unlock(a)
    assert.equal((await a.pass()).waiting, 0)
    await folderHoldsAll(a, 'fresh')
  }))

// The own file changes while a line is added to it. Every fault is real and comes at its
// moment: before the file is opened, after its bytes were looked at, before the flush, and
// after the flush before the last look.
const moments = {
  'before it is opened': ['cut'],
  'after it was looked at': ['cut'],
  'before the flush': ['cut', 'gone', 'another'],
  'after the flush': ['cut', 'gone', 'another']
} as const
for (const [moment, faults] of Object.entries(moments))
  for (const fault of faults)
    for (const locked of [false, true])
      test(`T1 T4 the own file of records is ${{ cut: 'cut', gone: 'moved away', another: 'replaced by its older state' }[fault]} ${moment}${locked ? ', another file is locked' : ''}`, () =>
        withWorld(async (world) => {
          const a = await world.computer('A')
          const word = a.saveWord('桜')
          a.saveExample(word, '初めの例文。')
          await a.pass()
          const own = a.part(`learning/words/2026-12.${a.id}.jsonl`)
          const old = await readFile(own)
          if (locked) await put(a.part('learning/words/foreign-locked.jsonl'), 'x\n')
          const added = a.saveExample(word, '次の例文。')
          const [{ change_id: change }] = a.sql<{ change_id: string }>(
            'SELECT change_id FROM word_examples WHERE id = ?',
            added
          )
          let met = 0
          const strike = (now: string) => {
            if (now !== moment || met++) return
            if (fault === 'cut') return truncateSync(own, statSync(own).size - 20)
            renameSync(own, path.join(a.directory, 'moved.jsonl'))
            if (fault === 'another') writeFileSync(own, old)
          }
          const { append } = a.files
          ;(a.files as { append: typeof append }).append = (file, bytes, inspect) =>
            append(file, bytes, (actual) => {
              const go = inspect(actual)
              strike('after it was looked at')
              return go
            })
          const closed = (point: Point) => {
            if (locked && point.when === 'before' && point.file.endsWith('locked.jsonl'))
              throw Object.assign(new Error('EBUSY (test)'), { code: 'EBUSY' })
          }
          a.at = (point) => {
            closed(point)
            if (point.when === 'before' && point.what === 'append') strike('before it is opened')
            if (point.when !== 'step') return
            if (point.what === 'appended') strike('before the flush')
            if (point.what === 'append-flushed') strike('after the flush')
          }
          const stands = async () =>
            (await a.content()).lines.filter((found) => found.change === change).length
          const first = await a.pass()
          assert.ok(met > 0, 'the case is met')
          if (moment.endsWith('flush'))
            assert.ok(first.waiting > 0, 'what does not lie under its name still waits')
          else assert.ok(first.waiting > 0 || (await stands()) === 1, 'no mark goes too early')
          await a.restart()
          a.at = closed
          assert.equal((await a.pass()).waiting, 0)
          assert.equal(await stands(), 1, 'the line stands whole and once')
          unlock(a)
          await a.pass()
          const { lines } = await a.content()
          const raws = lines.map(({ raw }) => raw)
          assert.equal(new Set(raws).size, raws.length, 'no line stands twice')
          for (const raw of old.toString('utf8').split('\n').filter(Boolean))
            assert.ok(raws.includes(raw), `what was lost beside it is there again: ${raw}`)
          if (locked) await rm(a.part('learning/words/foreign-locked.jsonl'))
          await a.pass()
          await folderHoldsAll(a, 'fresh')
        }))

test('T1 T4 a line in the own file becomes another one of the same length just before an addition: the next pass finds both', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const mine = a.saveExample(word, '甲の例文。')
    await a.pass()
    const own = a.part(`learning/words/2026-12.${a.id}.jsonl`)
    const before = await readFile(own, 'utf8')
    const line = (await a.content()).lines.find(({ id }) => id === mine)!
    const other = lineText({
      ...line,
      id: world.newId(),
      change: world.newId(),
      data: { ...line.data, ja: '乙の例文。' }
    })
    const after = before.replace(line.raw, other)
    assert.equal(Buffer.byteLength(after), Buffer.byteLength(before), 'the same length')
    a.saveExample(word, '次の例文。')
    let met = 0
    a.at = async ({ when, what }) => {
      if (when === 'before' && what === 'append' && !met++) await writeFile(own, after)
    }
    await a.pass()
    unlock(a)
    assert.equal(met, 1, 'the case is met')
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(a.wordExamples(word), ['乙の例文。', '次の例文。', '甲の例文。'].sort())
    const raws = (await a.content()).lines.map(({ raw }) => raw)
    for (const raw of [line.raw, other]) assert.equal(raws.filter((one) => one === raw).length, 1)
    await folderHoldsAll(a, 'fresh')
  }))

for (const at of ['renamed', 'destination-flushed'] as const)
  for (const fault of ['cut', 'gone', 'another'] as const)
    test(`T1 a note file is ${{ cut: 'cut', gone: 'moved away', another: 'replaced' }[fault]} ${at === 'renamed' ? 'before' : 'after'} its flush: its text still waits`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const note = a.createNote('題', '一')
        await a.pass()
        const { file } = await a.currentFile(note)
        const target = a.part(file)
        a.editNote(note, '二')
        let met = 0
        a.at = ({ when, what }) => {
          if (when !== 'step' || what !== at || met++) return
          if (fault === 'cut') return truncateSync(target, 40)
          renameSync(target, path.join(a.directory, 'moved.json'))
          if (fault === 'another') writeFileSync(target, 'something else')
        }
        const { waiting } = await a.pass()
        assert.equal(met, 1, 'the case is met')
        assert.equal(waiting, 1, 'what does not lie under its name still waits')
        const there = await readFile(target, 'utf8').catch(() => null)
        await a.restart()
        await settle(a, 3)
        const now = await a.currentFile(note)
        assert.equal(now.body, bodyOf('二'))
        if (fault === 'gone') assert.equal(now.file, file, 'nothing is there: the same name')
        else {
          assert.notEqual(now.file, file, 'the text goes under a new name')
          assert.equal(await readFile(target, 'utf8'), there, 'the damaged bytes stay')
        }
        assert.equal((await a.noteFiles(note)).length, 1, 'the text lies whole there once')
        await folderHoldsAll(a, 'fresh')
      }))

// The database refuses one transaction and works again: the one with which a question of the
// disk takes in what it has just read. It is no fault of the path: the pass ends there.
function refusesOne(computer: Computer, place: number) {
  let count = 0
  Object.defineProperty(computer, 'refuse', {
    configurable: true,
    get: () => ++count === place,
    set: () => undefined
  })
  return () => count >= place
}
for (const call of ['append', 'replace'] as const)
  test(`T2 what ${call} has just read cannot be saved: the pass stops and tells it, nothing counts as written, and the next pass does it`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('桜')
      const id = a.createNote('題', '一')
      await a.pass()
      const log = `learning/words/2026-12.${a.id}.jsonl`
      const own = await a.currentFile(id)
      if (call === 'append') a.saveExample(word, '自分の。')
      else a.editNote(id, '自分の本文')
      const came =
        call === 'append'
          ? inFile([
              lineText({
                ...example(world, word, world.newId(), '来た。', world.iso()),
                library: a.libraryId
              })
            ])
          : noteFileText(
              savedFrom(own, {
                counts: { ...own.counts, [world.newId()]: 1 },
                savedAt: world.iso(-60_000),
                body: bodyOf('来た本文')
              })
            )
      let met = () => false
      a.at = ({ when, what, file }) => {
        // Just before the bytes are read: something new lies there.
        const now = call === 'append' ? when === 'before' && what === 'append' : what === 'flushed'
        if (!now || met() || !file.endsWith(call === 'append' ? log : own.name)) return
        if (call === 'append') appendFileSync(a.part(log), came)
        else writeFileSync(a.part(own.file), came)
        // `replace` first asks whether its text is still the one that is due.
        met = refusesOne(a, call === 'append' ? 1 : 2)
        a.forget()
      }
      const result: unknown = await a.folder.pass().catch((error: unknown) => error)
      assert.ok(met(), 'the case is met')
      assert.ok(
        result instanceof Error,
        `the pass stops with the failure, and does not go on to ${JSON.stringify(result)}`
      )
      assert.deepEqual(a.changed(), [], 'after it nothing is asked of the disk')
      const waiting = a.sql<{ item: string }>('SELECT item FROM folder_rows WHERE waiting = 1')
      assert.equal(waiting.length, 1, 'the mark stays')
      assert.ok(waiting[0].item.includes('自分の'))
      a.at = null
      for (const pass of await settle(a)) assert.deepEqual(pass.skipped, [])
      if (call === 'append') {
        assert.deepEqual(a.wordExamples(word), ['来た。', '自分の。'].sort())
        const { lines } = await a.content()
        for (const text of ['来た。', '自分の。'])
          assert.equal(lines.filter(({ data }) => data.ja === text).length, 1, text)
      } else {
        assert.deepEqual(a.texts(), ['来た本文', '自分の本文'].sort())
        assert.equal(await readFile(a.part(own.file), 'utf8'), came, 'what came stays')
      }
      await folderHoldsAll(a, 'fresh')
    }))

test('T2 a save while a later file is still being read: later than all that was read, and nothing newer is changed', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const known = a.saveExample(word, '新しい版がある。')
    const note = a.createNote('題', '一')
    await a.pass()
    const future = ['2031-05-05T05:05:05.000Z', '2032-05-05T05:05:05.000Z']
    await put(
      a.part('learning/words/x-1.jsonl'),
      inFile([
        lineText({
          ...example(world, word, world.newId(), '未来の。', future[0]),
          library: a.libraryId
        }),
        lineText({
          ...example(world, word, world.newId(), 'もっと先の。', future[1]),
          library: a.libraryId
        }),
        lineText({
          library: a.libraryId,
          ...example(world, word, known, '新しい版。', world.iso()),
          format: 99
        })
      ])
    )
    await put(
      a.part('learning/words/x-2.jsonl'),
      inFile([
        lineText({
          ...example(world, word, world.newId(), '後の。', world.iso()),
          library: a.libraryId
        })
      ])
    )
    let mine = ''
    let refused = ''
    let times: string[] = []
    let read = false
    a.at = ({ when, what, file }) => {
      if (when !== 'before' || what !== 'read' || !file.endsWith('x-2.jsonl') || mine) return
      read = a.points.some((point) => point.when === 'after' && point.file.endsWith('x-1.jsonl'))
      mine = a.saveExample(word, '読む間の。')
      a.editNote(note, '読む間')
      times = a
        .sql<{ updated_at: string }>(
          `SELECT updated_at FROM word_examples WHERE id = ?
           UNION ALL SELECT updated_at FROM notes WHERE id = ?`,
          mine,
          note
        )
        .map((row) => row.updated_at)
      try {
        a.deleteExample(known)
        refused = 'not refused'
      } catch {
        refused = 'refused'
      }
    }
    await a.pass()
    unlock(a)
    assert.ok(mine && read, 'the case is met: the first file was read before')
    assert.equal(times.length, 2)
    assert.ok(
      times.every((time) => time > future[1]),
      `${times} at the moment of the save`
    )
    await a.pass()
    const line = latest((await a.content()).lines, 'word-example', mine)!
    assert.ok(line.time > future[1], `the record: ${line.time} is later than ${future[1]}`)
    assert.ok((await a.currentFile(note)).savedAt > future[1], 'the text too')
    assert.equal(refused, 'refused', 'the record of which something newer was read')
    assert.ok(
      !(await a.content()).lines.some(
        ({ id, format, deleted }) => id === known && format === 1 && deleted
      ),
      'and no line of it was written'
    )
  }))

test('T2 a save while one long file is still being read: later than what was read of it, and nothing newer is changed', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const known = a.saveExample(word, '新しい版がある。')
    await a.pass()
    const future = '2031-05-05T05:05:05.000Z'
    await put(
      a.part('learning/words/x-1.jsonl'),
      inFile([
        lineText({
          ...example(world, word, world.newId(), '未来の。', future),
          library: a.libraryId
        }),
        lineText({
          library: a.libraryId,
          ...example(world, word, known, '新しい版。', world.iso()),
          format: 99
        }),
        ...Array.from({ length: 700 }, (_, at) =>
          lineText({
            ...example(world, word, world.newId(), `例文 ${at}。`, world.iso()),
            library: a.libraryId
          })
        )
      ])
    )
    let mine = ''
    let refused = ''
    let time = ''
    let read = false
    a.at = ({ when, what, file }) => {
      if (when !== 'after' || what !== 'read' || !file.endsWith('x-1.jsonl') || mine) return
      // The pass gives way for the first time within the lines of this file.
      setImmediate(() => {
        read = a.points.at(-1)!.file.endsWith('x-1.jsonl')
        mine = a.saveExample(word, '読む間の。')
        ;[{ updated_at: time }] = a.sql<{ updated_at: string }>(
          'SELECT updated_at FROM word_examples WHERE id = ?',
          mine
        )
        try {
          a.deleteExample(known)
          refused = 'not refused'
        } catch {
          refused = 'refused'
        }
      })
    }
    await a.pass()
    unlock(a)
    await a.pass()
    assert.ok(mine && read, 'the case is met')
    assert.ok(time > future, `${time} at the moment of the save`)
    const line = latest((await a.content()).lines, 'word-example', mine)!
    assert.ok(line.time > future, `${line.time} is later than ${future}`)
    assert.equal(refused, 'refused', 'the record of which something newer was read')
  }))

// The same thing is saved here once before its write and once at some moment after it,
// while a pass goes through a folder with many things. What came from the other computer
// for it may be passed over then, but not forgotten.
type Meanwhile = {
  // Makes the thing here; what this folder has beside it.
  make(a: Computer, round: number): string
  change(a: Computer, id: string, text: string): void
  // What the other computer wrote about it, and many other things before it.
  come(a: Computer, id: string, round: number): Promise<void>
  met(a: Computer, id: string, round: number, saved: string): void
}
const deletionsOf = ({ world, libraryId }: Computer, ...ids: string[]) =>
  ids.map((id) =>
    lineText({
      library: libraryId,
      kind: 'note-deletion',
      id,
      change: world.newId(),
      time: world.iso(),
      data: { counts: { [world.newId()]: 1 }, from: null }
    })
  )
const ids = (world: World, count: number) => Array.from({ length: count }, () => world.newId())
const meanwhile: Record<string, Meanwhile> = {
  'another text': {
    make: (a, round) => a.createNote(`題 ${round}`, '初め'),
    change: (a, id, text) => a.editNote(id, text),
    async come(a, id, round) {
      const { world } = a
      // As many notes as pushes this one behind the first hundred, whatever its id.
      if (!round)
        for (const other of ids(world, 250))
          await put(
            a.part(`notes/${other}/${nameOfCounts({ [other]: 1 })}`),
            noteFileText({
              library: a.libraryId,
              id: other,
              counts: { [other]: 1 },
              savedAt: world.iso(),
              title: '他',
              body: bodyOf('他の本文')
            })
          )
      const [base] = await a.noteFiles(id)
      const counts = { ...base.counts, [world.newId()]: 1 }
      // Written before the text that waits here, which so keeps the id.
      const savedAt = world.iso(-500)
      const text = savedFrom(base, { counts, savedAt, body: bodyOf(`乙 ${round}`) })
      await put(a.part(`notes/${id}/${nameOfCounts(counts)}`), noteFileText(text))
    },
    met(a, id, round, saved) {
      const texts = a.texts()
      assert.ok(texts.includes(`乙 ${round}`), 'the other text is a note')
      assert.ok(texts.includes(saved), 'and so is what was saved last here')
    }
  },
  'a final deletion of the note': {
    make: (a, round) => a.createNote(`題 ${round}`, '初め'),
    change: (a, id, text) => a.editNote(id, text),
    come: (a, id, round) =>
      put(
        a.part(`learning/words/x-${round}.jsonl`),
        inFile(deletionsOf(a, ...ids(a.world, 150), id))
      ),
    met(a, id, _round, saved) {
      assert.equal(a.catalog.details(id).kind, 'missing', 'the note is deleted')
      assert.ok(a.texts().includes(saved), 'what the deletion had not seen is a note')
    }
  },
  'a final deletion of the dictionary': {
    make: (a, round) => a.addDictionary(`辞書 ${round}`),
    change: (a, id, title) => a.changeDictionary({ kind: 'rename', id, title }),
    async come(a, id, round) {
      const { world } = a
      const line = latest((await a.content()).lines, 'dictionary', id)!
      const word = a.words.list()[0].entryId
      // Read before the own lines, so that the dictionary comes behind the many others.
      const file = a.part('learning/words/0-all.jsonl')
      const before = round ? await readFile(file, 'utf8') : ''
      await put(
        file,
        before +
          inFile([
            ...ids(world, 300).map((one) =>
              lineText({ ...example(world, word, one, '他。', world.iso()), library: a.libraryId })
            ),
            lineText({ ...line, deleted: true, change: world.newId(), time: world.iso() })
          ])
      )
    },
    met: (a, id) =>
      assert.ok(!a.dictionaries.list().some((one) => one.id === id), 'the dictionary is deleted')
  }
}
for (const [what, { make, change, come, met }] of Object.entries(meanwhile))
  test(`T2 ${what} comes while the same thing is saved around its write: met by the next pass at the latest`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      a.saveWord('桜')
      const rounds = 6
      const things = Array.from({ length: rounds }, (_, round) => make(a, round))
      await a.pass()
      const forgotten: string[] = []
      for (const [round, id] of things.entries()) {
        change(a, id, `甲の前 ${round}`)
        await come(a, id, round)
        // The second save comes so many turns of the program after the write.
        let written = 0
        let after = (_turns: number) => {}
        const saved = new Promise<string>((done) => {
          after = (turns) => {
            if (turns) return void setImmediate(after, turns - 1)
            try {
              change(a, id, `甲 ${round}`)
              done(`甲 ${round}`)
            } catch {
              // The deletion was met before: there is nothing left to save on.
              done(`甲の前 ${round}`)
            }
          }
          a.at = ({ when, what }) => {
            if (when === 'after' && ['append', 'replace'].includes(what) && !written++) after(round)
          }
        })
        await a.pass()
        // Nothing had to be written, because what came had won at once: it is saved now.
        if (!written) after(0)
        const last = await saved
        unlock(a)
        // Nothing in the folder changes any more.
        await a.pass()
        try {
          met(a, id, round, last)
        } catch (error) {
          forgotten.push(`saved ${round} turns after the write: ${(error as Error).message}`)
        }
      }
      assert.deepEqual(forgotten, [])
    }))

test('T1 T2 a text and a setting come while others wait here: compared at once, and kept when their files go', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => {
      a.createNote('題', '初め')
      a.setLimit(9)
    })
    const [{ id }] = a.notes()
    b.editNote(id, '乙')
    a.editNote(id, '甲')
    a.setLimit(7)
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    const theirs = (await b.currentFile(id)).file
    await put(
      a.part('learning/words/x-1.jsonl'),
      inFile([
        lineText({
          library: a.libraryId,
          kind: 'review-settings',
          id: a.sql<{ id: string }>('SELECT id FROM review_settings')[0].id,
          change: world.newId(),
          time: world.iso(5000),
          data: { newLimit: 33 }
        })
      ])
    )
    lockWriting(a)
    assert.ok((await a.pass()).waiting > 0)
    const check = () => {
      twoNotes(id, '甲', '乙', a)
      assert.equal(a.limit(), 33, 'the later one counts at once')
    }
    check()
    // The drive takes both files back, and the other computer does not come again.
    await rm(a.part(theirs))
    await rm(a.part('learning/words/x-1.jsonl'))
    await a.restart()
    check()
    lockWriting(a)
    assert.ok((await a.pass()).waiting > 0)
    unlock(a)
    await a.pass()
    twoNotes(id, '甲', '乙', a)
    assert.equal(a.limit(), 33)
    await a.pass()
    await folderHoldsAll(a, 'fresh')
  }))

test('T1 the own file is cut between the look at it and the flush: the mark goes with the line in the file only', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.saveWord('桜')
    await a.pass()
    a.saveWord('梅')
    a.at = ({ when, what }) => {
      if (when === 'step' && what === 'appended')
        throw Object.assign(new Error('EIO: the flush failed (test)'), { code: 'EIO' })
    }
    assert.ok((await a.pass()).waiting > 0)
    const whole = (await a.content()).lines
    let cut = 0
    a.at = async ({ when, what, file }) => {
      if (when !== 'before' || what !== 'append' || cut++) return
      const text = await readFile(path.join(a.root, file), 'utf8')
      await writeFile(path.join(a.root, file), text.slice(0, text.lastIndexOf('{')))
    }
    assert.equal((await a.pass()).waiting, 0)
    unlock(a)
    assert.equal(cut, 1, 'the case is met')
    const raws = (lines: readonly FoundLine[]) => lines.map(({ raw }) => raw).sort()
    assert.deepEqual(raws((await a.content()).lines), raws(whole))
  }))
