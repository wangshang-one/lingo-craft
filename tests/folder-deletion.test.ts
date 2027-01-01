import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import {
  bodyOf,
  copyIdOf,
  Drive,
  folderHoldsAll,
  gone,
  holdsAlone,
  isNoteFile,
  isRecords,
  kept,
  lineText,
  nameOfCounts,
  noteFileText,
  others,
  put,
  removeLogs,
  rebuilt,
  refuseWriting,
  rest,
  sameEverywhere,
  savedFrom,
  settle,
  unlock,
  withDiskFaults,
  withWorld,
  type Computer,
  type DriveChange,
  type World
} from './folder-support'

// One folder (0136), package 1a, T5: what was deleted for good stays deleted on every
// computer; a text the deletion has not seen is kept.

async function shared(world: World, title = '題', text = '初め') {
  const { a, b, drive } = await world.pair((a) => {
    a.createNote(title, text, [a.addImage()])
    a.createNote('他', '他の本文')
  })
  const id = a.notes().find((note) => note.text === text)!.id
  return { a, b, drive, id }
}
const isRecord = ({ file }: DriveChange) => isRecords(file)
const isRemoval = ({ remove }: DriveChange) => remove
const toB = ({ to }: DriveChange) => to === 'b'
const toA = ({ to }: DriveChange) => to === 'a'

const ways: Record<string, (drive: Drive, b: Computer) => Promise<void>> = {
  'the record before the file goes': async (drive, b) => {
    await drive.deliver((changes) => changes.filter(isRecord))
    await b.pass()
  },
  'the file goes before the record comes': async (drive, b) => {
    assert.ok(await drive.deliver((changes) => changes.filter(isRemoval)), 'A took its file away')
    await b.pass()
    assert.ok(b.texts().includes('消す本文'), 'not there is never taken for deleted')
    assert.equal(
      (await b.content()).notes.filter((note) => note.body.includes('消す本文')).length,
      1,
      'it lies there, written again where it was gone'
    )
  },
  'everything at once': async () => undefined
}
for (const writer of ['the one that deletes it', 'the other'] as const)
  for (const [name, first] of Object.entries(ways))
    test(`T5 deleted for good on one computer: gone on both; ${name}; the last text was written by ${writer}`, () =>
      withWorld(async (world) => {
        const { a, b, drive, id } = await shared(world, '消す題', '前の本文')
        ;(writer === 'the other' ? b : a).editNote(id, '消す本文')
        await rest(drive, a, b)
        const file = await a.currentFile(id)
        a.purgeNote(id)
        await a.pass()
        await gone(a, id, '消す本文', '前の本文')
        const deletion = (await a.content()).lines.filter((line) => line.kind === 'note-deletion')
        assert.deepEqual(
          deletion.map(({ id, format, deleted, data }) => ({ id, format, deleted, data })),
          [{ id, format: 1, deleted: false, data: { counts: file.counts, from: null } }],
          'the record names what was seen, from before the text was emptied'
        )
        const back = [file.file, file.file.replace('.json', ' (conflicted copy).json')]
        const stays = async (computer: Computer) => {
          assert.deepEqual(computer.changed('remove'), [], `${computer.name}: nothing is removed`)
          assert.deepEqual(
            (await computer.noteFiles(id)).map(({ file, raw }) => [file, raw]).sort(),
            back.map((name) => [name, file.raw]).sort(),
            `${computer.name}: what came back stays byte for byte`
          )
        }
        await first(drive, b)
        for (let time = 0; time < 2; time++) {
          await rest(drive, a, b)
          await gone(a, id, '消す本文', '前の本文')
          await gone(b, id, '消す本文', '前の本文')
          if (!time)
            for (const computer of [a, b])
              assert.deepEqual(
                await computer.noteFiles(id),
                [],
                `${computer.name}: each computer took its own files away`
              )
          // Everything twice: the old file, a conflict copy of it and the lines once more, on
          // both. The deletion was finished, so what the drive brings back stays as it is.
          for (const computer of [a, b]) {
            for (const name of back) await put(computer.part(name), file.raw)
            await put(computer.part(`notes/index/again-${time}.jsonl`), `${deletion[0].raw}\n`)
            computer.forget()
            await computer.pass()
            await computer.restart()
            await computer.pass({ full: true })
            await stays(computer)
            await gone(computer, id, '消す本文', '前の本文')
          }
        }
        for (const computer of [a, b]) computer.forget()
        await rest(drive, a, b)
        for (const computer of [a, b]) await stays(computer)
        sameEverywhere(a, b)
        assert.deepEqual([a.texts(), others(a)], [['他の本文'], []])
        const fresh = await rebuilt(a, 'fresh')
        await gone(fresh, id)
        assert.deepEqual(fresh.look(), a.look())
        // On a new computer the file may also come first.
        const late = await world.computer('late', { library: a.libraryId })
        await put(late.part(file.file), file.raw)
        await late.pass()
        assert.deepEqual(late.texts(), ['消す本文'], 'without the record it is a note')
        await put(late.part('notes/index/x-1.jsonl'), `${deletion[0].raw}\n`)
        const report = await late.pass()
        assert.deepEqual(report.notes, [id], 'the page is told')
        await gone(late, id, '消す本文')
      }))

test('T5 a deletion is final: later lines of the other computer do not bring the note back', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.trashNote(id)
    await rest(drive, a, b)
    a.purgeNote(id)
    world.tick(60_000)
    b.restoreNote(id)
    await rest(drive, a, b)
    await gone(a, id, '初め')
    await gone(b, id, '初め')
    assert.deepEqual([others(a), others(b)], [[], []], 'nothing it had not seen')
    const fresh = await rebuilt(b, 'fresh')
    await gone(fresh, id)
    await folderHoldsAll(a, 'fresh-2')
  }))

test('T5 the text changed on one computer and the note put into the trash on the other: both hold', () =>
  withWorld(async (world) => {
    for (const trashFirst of [true, false]) {
      const one = await world.computer(`A ${trashFirst}`)
      const id = one.createNote('題', '初め')
      await one.pass()
      const two = await world.join(one, `B ${trashFirst}`)
      await two.pass()
      const drive = new Drive(one.root, two.root)
      if (trashFirst) two.trashNote(id)
      one.editNote(id, '書き足した')
      if (!trashFirst) two.trashNote(id)
      await rest(drive, one, two)
      sameEverywhere(one, two)
      assert.deepEqual(
        one.notes().map(({ text, trashed }) => ({ text, trashed })),
        [{ text: '書き足した', trashed: true }]
      )
      two.restoreNote(id)
      await rest(drive, one, two)
      assert.deepEqual([one.texts(false), two.texts(false)], [['書き足した'], ['書き足した']])
    }
  }))

test('T5 an unseen text arrives while the page asks: the deletion is refused and the text is there', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    // Saved before the note goes into the trash, so its time alone would not show it.
    b.editNote(id, '見ていない本文')
    a.trashNote(id)
    await rest(drive, a)
    const asked = a.noteNow(id).note.revision
    await b.pass()
    await drive.deliver(toChanges(toA))
    const report = await a.pass()
    assert.deepEqual(report.notes, [id])
    assert.deepEqual(a.tryPurge(id, asked), { ok: false, code: 'conflict' })
    assert.deepEqual(a.tryLife(id, false, asked), { ok: false, code: 'conflict' })
    assert.deepEqual(a.texts(true), ['見ていない本文'])
    await rest(drive, a, b)
    sameEverywhere(a, b)
    assert.deepEqual(b.texts(true), ['見ていない本文'])
  }))
const toChanges =
  (...filters: ((change: DriveChange) => boolean)[]) =>
  (changes: DriveChange[]) =>
    changes.filter((change) => filters.every((filter) => filter(change)))

test('T5 an unseen text was read and the answer comes before the pass is through: the deletion is refused', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    b.editNote(id, '見ていない本文')
    await b.pass()
    const unseen = await b.fileWith(id, '見ていない本文')
    a.trashNote(id)
    await a.pass()
    const asked = a.noteNow(id).note.revision
    await put(a.part(unseen.file), unseen.raw)
    let read = false
    let answer: unknown = null
    a.at = ({ when, what, file }) => {
      if (what !== 'read') return
      // The next file is asked for: the text is taken in and not settled yet.
      if (when === 'before' && read && !answer)
        try {
          answer = a.tryPurge(id, asked)
        } catch (error) {
          answer = error
        }
      if (file.endsWith(unseen.file)) read = true
    }
    await a.pass({ full: true })
    unlock(a)
    assert.ok(answer, 'the case is met')
    assert.ok(
      answer instanceof Error || !(answer as { ok: boolean }).ok,
      `refused: ${JSON.stringify(answer)}`
    )
    assert.deepEqual(
      a
        .notes()
        .filter((note) => note.id === id)
        .map(({ text }) => text),
      ['見ていない本文']
    )
  }))

test('T5 a trash state that arrives while the page asks makes the answer void too', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.trashNote(id)
    await rest(drive, a, b)
    const asked = a.noteNow(id).note.revision
    b.restoreNote(id)
    b.trashNote(id)
    await b.pass()
    await drive.deliver()
    await a.pass()
    assert.deepEqual(a.tryPurge(id, asked), { ok: false, code: 'conflict' })
    a.purgeNote(id)
    await rest(drive, a, b)
    await gone(b, id, '初め')
  }))

for (const order of ['first to the one', 'first to the other'] as const)
  test(`T5 one note deleted on both with different counts: all of them hold; ${order}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      a.editNote(id, '本文 A')
      b.editNote(id, '本文 B')
      await a.pass()
      await b.pass()
      const files = [await a.fileWith(id, '本文 A'), await b.fileWith(id, '本文 B')]
      a.purgeNote(id)
      b.purgeNote(id)
      await a.pass()
      await b.pass()
      const [one, other] = order === 'first to the one' ? [toA, toB] : [toB, toA]
      await drive.deliver(toChanges(isRecord, one))
      for (const computer of [a, b]) await computer.pass()
      await drive.deliver(toChanges(isRecord, other))
      await rest(drive, a, b)
      sameEverywhere(a, b)
      const returned = async (computer: Computer, why: string) => {
        for (const file of files) await put(computer.part(file.file), file.raw)
        const report = await computer.pass()
        assert.deepEqual(report.copies, [])
        assert.deepEqual(others(computer), [], `${computer.name}: ${why}`)
        await gone(computer, id, '本文 A', '本文 B')
      }
      await returned(a, 'both texts were seen and deleted')
      await returned(b, 'both texts were seen and deleted')
      const fresh = await rebuilt(a, 'fresh')
      await returned(fresh, 'also for a database made anew')
      // All lines are lost: what this database knows is written again, all of it.
      await removeLogs(fresh)
      await fresh.pass()
      await rm(fresh.part(`notes/${id}`), { recursive: true, force: true })
      const last = await rebuilt(fresh, 'last')
      await returned(last, 'the counts of both deletions were written again')
    }))

for (const order of ['one pass', 'one after the other'] as const)
  test(`T5 an equal text of two computers was joined and each deleted its own; the records come in ${order}`, () =>
    withWorld(async (world) => {
      const { a, b, id } = await shared(world)
      for (const computer of [a, b]) {
        computer.editNote(id, '同じ本文')
        await computer.pass()
      }
      const files = [await a.fileWith(id, '同じ本文'), await b.fileWith(id, '同じ本文')]
      // A third computer has both and joined them.
      const c = await rebuilt(a, 'C')
      await put(c.part(files[1].file), files[1].raw)
      assert.deepEqual((await c.pass()).copies, [])
      const joined = await c.currentFile(id)
      for (const key of [...Object.keys(files[0].counts), ...Object.keys(files[1].counts)])
        assert.ok(key in joined.counts, 'the case is met')
      const lines: string[] = []
      for (const computer of [a, b]) {
        computer.purgeNote(id)
        await computer.pass()
        const { raw } = (await computer.content()).lines.find((l) => l.kind === 'note-deletion')!
        lines.push(`${raw}\n`)
      }
      if (order === 'one pass')
        for (const [name, both] of Object.entries({ first: lines, last: [...lines].reverse() })) {
          const computer = await rebuilt(c, name)
          await put(computer.part('notes/index/x-1.jsonl'), both.join(''))
          await computer.pass()
          await gone(computer, id, '同じ本文')
          assert.deepEqual(others(computer), [], 'both together had seen the joined text')
          for (const file of [...files, joined]) await put(computer.part(file.file), file.raw)
          assert.deepEqual((await computer.pass()).copies, [])
          await gone(computer, id, '同じ本文')
          assert.deepEqual(others(await rebuilt(computer, `fresh ${name}`)), [])
        }
      else {
        // The first record alone had not seen the joined text: a needless note is allowed
        // here, a second one or a lost other note is not.
        for (const [place, line] of lines.entries()) {
          await put(c.part(`notes/index/x-${place}.jsonl`), line)
          await c.pass()
          await gone(c, id)
          assert.ok(others(c).length <= 1)
        }
        assert.ok(c.texts().includes('他の本文'))
        await folderHoldsAll(c, 'fresh')
      }
    }))

test('T5 a text a deletion has not seen was edited on before it came: its older file makes no second note', () =>
  withWorld(async (world) => {
    // Several notes, because their ids decide the order in which files are found.
    const count = 6
    const texts = (what: string) => Array.from({ length: count }, (_, index) => `${what} ${index}`)
    const { a, b, drive } = await world.pair((a) => {
      for (const text of texts('初め')) a.createNote('題', text)
    })
    const ids = texts('初め').map((text) => a.notes().find((note) => note.text === text)!.id)
    for (const id of ids) b.purgeNote(id)
    await b.pass()
    for (const [index, id] of ids.entries()) a.editNote(id, `途中 ${index}`)
    await a.pass()
    for (const [index, id] of ids.entries()) a.editNote(id, `続き ${index}`)
    await drive.deliver(toChanges(toA))
    await a.pass()
    const wanted = texts('続き').sort()
    assert.deepEqual(a.texts(), wanted)
    await holdsAlone(a, ...wanted)
    await rest(drive, a, b)
    assert.deepEqual(b.texts(), wanted)
    sameEverywhere(a, b)
    await holdsAlone(b, ...wanted)
  }))

test('T5 two texts settled, then one of them deleted for good: the other stays', () =>
  withWorld(async (world) => {
    for (const deleted of ['the note', 'the copy'] as const) {
      const one = await world.computer(`A ${deleted}`)
      const id = one.createNote('題', '初め', [one.addImage()])
      await one.pass()
      const two = await world.join(one, `B ${deleted}`)
      await two.pass()
      const drive = new Drive(one.root, two.root)
      one.editNote(id, '先の本文')
      two.editNote(id, '後の本文')
      await rest(drive, one, two)
      sameEverywhere(one, two)
      const copy = one.notes().find((note) => note.id !== id)!.id
      // The copy still shows the pictures of the text it was made from.
      const pictures = (computer: Computer, note: string) =>
        computer.sql(
          "SELECT use_id, reference_json FROM note_references WHERE note_id = ? AND usage = 'media'",
          note
        )
      for (const computer of [one, two]) {
        assert.equal(pictures(computer, copy).length, 1)
        assert.deepEqual(pictures(computer, copy), pictures(computer, id))
      }
      const [goes, stays] = deleted === 'the note' ? [id, copy] : [copy, id]
      const text = deleted === 'the note' ? '先の本文' : '後の本文'
      two.purgeNote(goes)
      await rest(drive, one, two)
      const fresh = await rebuilt(one, `fresh ${deleted}`)
      for (const computer of [one, two, fresh]) {
        await gone(computer, goes)
        assert.deepEqual(
          computer.notes().map(({ id, text, trashed }) => ({ id, text, trashed })),
          [{ id: stays, text, trashed: false }],
          `${computer.name}: the other text stays`
        )
      }
      one.editNote(stays, '続き')
      await rest(drive, one, two)
      assert.deepEqual(two.texts(), ['続き'])
    }
  }))

for (const first of ['the deletion comes first', 'the pair is settled first'] as const)
  test(`T5 the copy of a settled pair is deleted, the other computer settles the same pair: ${first}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      a.editNote(id, '先の本文')
      b.editNote(id, '後の本文')
      await a.pass()
      await b.pass()
      const pair = [await a.fileWith(id, '先の本文'), await b.fileWith(id, '後の本文')]
      for (const file of pair) await put(a.part(file.file), file.raw)
      await a.pass()
      const copy = others(a).find((note) => note.id !== id)!.id
      a.purgeNote(copy)
      await a.pass()
      if (first === 'the deletion comes first') {
        await drive.deliver(toChanges(isRecord, toB))
        await b.pass()
      }
      for (const file of pair) await put(b.part(file.file), file.raw)
      await b.pass()
      await rest(drive, a, b)
      for (const computer of [a, b, await rebuilt(b, 'fresh')]) {
        await gone(computer, copy)
        assert.deepEqual(
          others(computer).map(({ id, text }) => ({ id, text })),
          [{ id, text: '後の本文' }]
        )
      }
      sameEverywhere(a, b)
    }))

for (const kept of ['the deleted text', 'the other text'] as const)
  test(`T5 settled before the record of the deletion came, ${kept} had kept the id`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      if (kept === 'the deleted text') {
        b.editNote(id, '別の本文')
        a.editNote(id, '消した本文')
      } else {
        a.editNote(id, '消した本文')
        b.editNote(id, '別の本文')
      }
      await a.pass()
      await drive.deliver(toChanges(toB))
      await b.pass()
      const copy = others(b).find((note) => note.id !== id)!
      assert.equal(copy.text, kept === 'the deleted text' ? '別の本文' : '消した本文')
      a.purgeNote(id)
      await rest(drive, a, b)
      sameEverywhere(a, b)
      const fresh = await rebuilt(a, 'fresh')
      for (const computer of [a, b, fresh]) {
        await gone(computer, id)
        const found = others(computer)
        const second = found.find((note) => note.id === copy.id)
        assert.deepEqual(second, copy, 'the second note stays, whichever text it holds')
        if (kept === 'the deleted text')
          assert.deepEqual(found, [copy], 'and the deleted text is gone')
        else {
          // The deletion had not seen this text; it had kept the id.
          const saved = found.filter((note) => note.id !== copy.id)
          assert.deepEqual(
            saved.map(({ text, trashed }) => ({ text, trashed })),
            [{ text: '別の本文', trashed: false }]
          )
        }
      }
    }))

for (const state of ['restored', 'still in the trash'] as const)
  test(`T5 a change the deletion has not seen is kept as a note of its own; the note was ${state}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world, '題', '消した本文')
      a.trashNote(id)
      await rest(drive, a, b)
      b.restoreNote(id)
      b.editNote(id, '見ていない本文')
      if (state === 'still in the trash') b.trashNote(id)
      await b.pass()
      const text = await b.fileWith(id, '見ていない本文')
      a.purgeNote(id)
      // Both take it by themselves: the one that deleted from the file, the other
      // from its own database.
      await a.pass()
      const [deletion] = (await a.content()).lines.filter((line) => line.kind === 'note-deletion')
      await put(a.part(text.file), text.raw)
      await a.pass()
      await put(b.part('notes/index/x-1.jsonl'), `${deletion.raw}\n`)
      const report = await b.pass()
      const [saved] = others(a)
      assert.deepEqual(
        [others(a), others(b)],
        [[saved], [saved]],
        'the same note of its own on both computers'
      )
      assert.ok(report.notes.includes(saved.id) && report.notes.includes(id), 'the page is told')
      await kept(a, id, '見ていない本文')
      await kept(b, id, '見ていない本文')
      const own = await a.currentFile(saved.id)
      assert.equal(own.raw, noteFileText({ ...text, id: saved.id, from: id }))
      assert.equal((await b.currentFile(saved.id)).raw, own.raw, 'the same text on both')
      await rest(drive, a, b)
      sameEverywhere(a, b)
      await gone(a, id, '消した本文')
      await gone(b, id, '消した本文')
      a.editNote(saved.id, '続き')
      await rest(drive, a, b)
      assert.ok(b.texts(false).includes('続き'), 'and it goes on like any other')
      await folderHoldsAll(b, 'fresh')
    }))

test('T5 a note deleted for good while the folder is away: the change of the other computer is kept', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world, '題', '消した本文')
    a.purgeNote(id)
    b.editNote(id, '続きを書いた')
    await b.pass()
    await drive.deliver()
    // The first pass of A finds the other version before its own line is written.
    await rest(drive, a, b)
    sameEverywhere(a, b)
    await gone(a, id, '消した本文')
    await kept(a, id, '続きを書いた')
  }))

test('T5 deleting for good keeps its conditions: from the trash, the version seen, not while edited', () =>
  withWorld(async (world) => {
    const { a, id } = await shared(world)
    assert.deepEqual(a.tryPurge(id), { ok: false, code: 'not_in_trash' })
    const seen = a.noteNow(id).note.revision
    a.trashNote(id)
    assert.deepEqual(a.tryPurge(id, seen), { ok: false, code: 'conflict' })
    a.notesOps.editing('session', id)
    assert.deepEqual(a.tryPurge(id), { ok: false, code: 'editing' })
    a.notesOps.editing('session', null)
    assert.equal((await a.pass()).waiting, 0)
    assert.ok(!(await a.content()).lines.some((line) => line.kind === 'note-deletion'))
    assert.deepEqual(a.tryPurge(id), { ok: true, noteId: id })
  }))

test('T5 a line of a deletion for a note that is not known here is kept for later', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const [id, computer] = [world.newId(), world.newId()]
    const line = (change: string, counts: Record<string, number>, time: string) =>
      `${lineText({ library: a.libraryId, kind: 'note-deletion', id, change, time, data: { counts, from: null } })}\n`
    // The later line knows less than the earlier one.
    await put(
      a.part('notes/index/x-1.jsonl'),
      line(world.newId(), { [computer]: 3 }, world.iso(-9000)) +
        line(world.newId(), { [computer]: 1 }, world.iso(-1000))
    )
    await a.pass()
    assert.deepEqual(a.notes(), [])
    const arrives = async (count: number, text: string) => {
      const counts = { [computer]: count }
      await put(
        a.part(`notes/${id}/${nameOfCounts(counts)}`),
        noteFileText({
          library: a.libraryId,
          id,
          counts,
          savedAt: world.iso(),
          title: '題',
          body: bodyOf(text)
        })
      )
      await a.pass()
    }
    for (const count of [1, 2, 3]) {
      await arrives(count, `見た ${count}`)
      assert.deepEqual(a.notes(), [], `the text with count ${count} was seen`)
    }
    await arrives(4, '見ていない')
    assert.deepEqual(
      a.notes().map(({ text, trashed }) => ({ text, trashed })),
      [{ text: '見ていない', trashed: false }]
    )
  }))

test('T5 a dictionary deleted for good stays deleted after a later rename from the other computer', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => {
      const id = a.addDictionary('消す辞書')
      a.saveLook(id, { css: 'a{}' })
      a.addDictionary('残る辞書')
    })
    const id = a.dictionaries.list()[0].id
    a.purgeDictionary(id)
    world.tick(60_000)
    b.changeDictionary({ kind: 'rename', id, title: '後で変えた名' })
    b.saveLook(id, { css: 'b{}' })
    await rest(drive, a, b)
    const fresh = await rebuilt(b, 'fresh')
    for (const computer of [a, b, fresh]) {
      assert.deepEqual(computer.dictionaryTitles(), ['残る辞書'], computer.name)
      assert.deepEqual(computer.dictionaries.purge(computer.deviceId, { id }), { kind: 'gone' })
    }
    sameEverywhere(a, b)
  }))

for (const full of [false, true])
  test(`T5 a pass after trash and restore here leaves the revision as it was${full ? ', a full one after a restart too' : ''}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '本文')
      await a.pass()
      const change = async (deleted: boolean, revision?: string) => {
        const result = a.tryLife(id, deleted, revision)
        assert.ok(result.ok, `${deleted ? 'trash' : 'restore'}: ${JSON.stringify(result)}`)
        const reports = [await a.pass(), await a.pass()]
        if (full) {
          await a.restart()
          reports.push(await a.pass({ full: true }))
        }
        for (const report of reports)
          assert.deepEqual(report.notes, [], 'nothing came from elsewhere')
        assert.equal(a.noteNow(id).note.revision, result.revision, 'the revision the page keeps')
        return result.revision
      }
      const trashed = await change(true)
      const restored = await change(false, trashed)
      a.editNote(id, '続き')
      assert.deepEqual((await a.pass()).notes, [], 'an edit of a note that was restored once')
      assert.notEqual(a.noteNow(id).note.revision, restored)
      const again = await change(true)
      assert.deepEqual(a.tryPurge(id, again), { ok: true, noteId: id })
      await a.pass()
      await gone(a, id, '本文', '続き')
    }))

test('T5 two texts with equal counts, one kept as a note and deleted for good: the other stays', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '甲')
    await a.pass()
    const own = await a.currentFile(id)
    // B is a database copied by hand: another text under the same counts.
    const b = await world.join(a, 'B')
    const other = noteFileText(savedFrom(own, { savedAt: world.iso(60_000), body: bodyOf('乙') }))
    for (const computer of [a, b]) {
      await put(computer.part(own.file), other)
      await computer.pass()
    }
    const made = a.notes().find((note) => note.id !== id)
    assert.equal(made?.text, '甲', 'A made a note of its own text')
    a.purgeNote(made.id)
    await a.pass()
    // Only the deletion reaches B.
    const { lines } = await a.content()
    const file = `notes/index/2026-12.${a.id}.jsonl`
    assert.ok(lines.some((line) => line.kind === 'note-deletion' && line.file === file))
    await put(b.part(file), lines.map(({ raw }) => `${raw}\n`).join(''))
    for (let time = 0; time < 2; time++) {
      const report = await b.pass()
      assert.deepEqual(b.texts(), ['乙'], 'the text that was not deleted is shown')
      assert.ok(
        (await b.noteFiles(id)).some(({ raw }) => raw === other),
        'and its file stays'
      )
      const fresh = await rebuilt(b, `fresh ${time}`)
      assert.deepEqual(fresh.texts(), ['乙'], 'a database built from this folder has it')
      assert.deepEqual([report.notes, report.copies], [[], []])
    }
    await rest(new Drive(a.root, b.root), a, b)
    assert.deepEqual([a.texts(), b.texts()], [['乙'], ['乙']])
    sameEverywhere(a, b)
  }))

test('T5 a final deletion that cannot be written yet takes no file away', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    await a.pass()
    a.trashNote(note)
    a.purgeNote(note)
    a.at = ({ when, what }) => {
      if (when === 'before' && what === 'append')
        throw Object.assign(new Error('ENOSPC (test)'), { code: 'ENOSPC' })
    }
    assert.ok((await a.pass()).waiting > 0)
    assert.equal((await a.noteFiles(note)).length, 1, 'the text stays until the deletion is there')
    a.at = null
    assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(await a.noteFiles(note), [])
    assert.equal((await a.content()).lines.filter((l) => l.kind === 'note-deletion').length, 1)
  }))

test('T5 the flush of a final deletion fails: the line can be read, and the file stays until a flush succeeds', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    await a.pass()
    const { raw } = await a.currentFile(note)
    a.purgeNote(note)
    let failing = true
    await withDiskFaults({ flushFails: (file) => failing && isRecords(file) }, async () => {
      for (const restart of [false, false, true]) {
        if (restart) await a.restart()
        assert.equal((await a.pass()).waiting, 1)
        const { lines, notes } = await a.content()
        assert.ok(
          lines.some(({ kind }) => kind === 'note-deletion'),
          'the case is met'
        )
        assert.deepEqual(
          notes.map((file) => file.raw),
          [raw],
          'the file stays'
        )
      }
      failing = false
      assert.equal((await a.pass()).waiting, 0)
    })
    assert.deepEqual(await a.noteFiles(note), [])
    await gone(a, note, '一')
  }))

for (const what of ['gone', 'cut', 'one of two'] as const)
  test(`T5 a line of the deletion is ${what} just before the file is removed: the file stays, and the line is written again first`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '一')
      await a.pass()
      const base = await a.currentFile(id)
      // Two computers deleted it, each with a line of edits of its own; the file holds both.
      const [x, y] = [world.newId(), world.newId()]
      const deletion = (counts: Record<string, number>) =>
        lineText({
          library: a.libraryId,
          kind: 'note-deletion',
          id,
          change: world.newId(),
          time: world.iso(),
          data: { counts, from: null }
        })
      const lines = [
        deletion({ ...base.counts, [x]: 1 }),
        deletion(what === 'one of two' ? { ...base.counts, [y]: 1 } : { [x]: 1, [y]: 1 })
      ]
      const counts = { ...base.counts, [x]: 1, [y]: 1 }
      const joined = noteFileText({
        ...base,
        counts,
        savedAt: world.iso(1000),
        revision: undefined
      })
      // It is taken in; then its file is gone, and this computer writes it under its own name.
      const came = a.part(`notes/${id}/${nameOfCounts(counts)}`)
      await put(came, joined)
      await a.pass()
      await rm(came)
      await a.pass()
      assert.deepEqual(
        (await a.noteFiles(id)).map(({ file, raw }) => [file, raw]),
        [[base.file, joined]],
        'the file is one of this computer'
      )
      for (const [place, line] of lines.entries())
        await put(a.part(`notes/index/x-${place}.jsonl`), `${line}\n`)
      const taken = a.part('notes/index/x-1.jsonl')
      let met = 0
      a.at = async ({ when, what: call, file }) => {
        if (when !== 'before' || call !== 'remove' || !file.endsWith(base.name)) return
        if (met++) return
        if (what === 'cut') await put(taken, lines[1].slice(0, -9))
        else await rm(taken)
      }
      await a.pass()
      a.at = null
      assert.equal(met, 1, 'the case is met')
      assert.ok(
        (await a.noteFiles(id)).some(({ raw }) => raw === joined),
        'without that line the file stays'
      )
      for (let time = 0; time < 2; time++) await a.pass()
      assert.ok((await a.content()).lines.some(({ raw }) => raw === lines[1]))
      assert.deepEqual(await a.noteFiles(id), [])
      await gone(a, id, '一')
    }))

for (const later of ['the one that was deleted', 'the other one'] as const)
  test(`T5 two texts with equal counts and the deletion of the note made of one: the other is shown, and files of other databases stay; later: ${later}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const [id, counts] = [world.newId(), { [world.newId()]: 1 }]
      const text = (body: string, offset: number) => ({
        id,
        counts,
        title: '題',
        body: bodyOf(body),
        savedAt: world.iso(offset)
      })
      const deleted = text('消した本文', 0)
      const other = text('別の本文', later === 'the other one' ? 5000 : -5000)
      const raws = [
        noteFileText({ ...deleted, library: a.libraryId }),
        noteFileText({ ...other, library: a.libraryId })
      ].sort()
      for (const [place, raw] of raws.entries()) await put(a.part(`notes/${id}/${place}.json`), raw)
      await put(a.part('notes/index/x-1.jsonl'), `${derived(a, deleted)}\n`)
      for (let time = 0; time < 3; time++) {
        assert.deepEqual((await a.pass({ full: time === 2 })).copies, [])
        assert.deepEqual(
          a.notes().map(({ id, text }) => [id, text]),
          [[id, '別の本文']]
        )
        assert.deepEqual((await a.noteFiles(id)).map(({ raw }) => raw).sort(), raws)
      }
      assert.deepEqual((await rebuilt(a, 'fresh')).texts(), ['別の本文'])
    }))
// The line that deletes the note made of this text.
const derived = ({ world, libraryId }: Computer, text: Parameters<typeof copyIdOf>[0]) =>
  lineText({
    library: libraryId,
    kind: 'note-deletion',
    id: copyIdOf(text),
    change: world.newId(),
    time: world.iso(),
    data: { counts: text.counts, from: text.id }
  })

for (const deleted of ['the own text', 'the other text'] as const)
  for (const later of ['own', 'other'] as const)
    test(`T5 the own file and another text with equal counts, the note made of ${deleted} was deleted, the ${later} one is later: only its exact source is no longer shown, and no file goes`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('題', '自分の本文')
        await a.pass()
        const own = await a.currentFile(id)
        const time = Date.parse(own.savedAt) + (later === 'own' ? -5000 : 5000)
        const other = savedFrom(own, {
          savedAt: new Date(time).toISOString(),
          body: bodyOf('別の本文')
        })
        const raw = noteFileText(other)
        await put(a.part(`notes/${id}/other.json`), raw)
        const gone = deleted === 'the own text' ? own : other
        await put(a.part('notes/index/x-1.jsonl'), `${derived(a, gone)}\n`)
        for (let time = 0; time < 3; time++) {
          assert.deepEqual((await a.pass()).copies, [])
          assert.deepEqual(
            a.notes().map(({ id, text }) => [id, text]),
            [[id, deleted === 'the own text' ? '別の本文' : '自分の本文']]
          )
        }
        assert.deepEqual(
          (await a.noteFiles(id)).map((file) => file.raw).sort(),
          [own.raw, raw].sort(),
          'the deletion of a note made from a text takes no file of the note it came from'
        )
        assert.deepEqual(a.changed('remove'), [])
        assert.deepEqual((await rebuilt(a, 'fresh')).texts(), a.texts())
      }))

test('T5 L6 the files of a database that is no longer used stay, those of a deleted note too, and change nothing', () =>
  withWorld(async (world) => {
    const lost = await world.computer('lost')
    const [id, other] = [lost.createNote('題', '一'), lost.createNote('他', '他の本文')]
    await lost.pass()
    const theirs = await lost.currentFile(id)
    lost.close()
    const a = await world.join(lost, 'A')
    await a.pass()
    a.editNote(id, '二')
    await a.pass()
    assert.deepEqual(
      (await a.ownFiles(id)).length,
      1,
      'one file of the lost database, one of this one'
    )
    assert.equal((await a.noteFiles(id)).length, 2)
    a.purgeNote(id)
    await a.pass()
    a.forget()
    for (const again of ['next', 'full', 'after a restart']) {
      if (again === 'after a restart') await a.restart()
      const report = await a.pass({ full: again === 'full' })
      assert.deepEqual([report.waiting, report.notes, report.copies], [0, [], []], again)
      assert.deepEqual(
        (await a.noteFiles(id)).map(({ file, raw }) => [file, raw]),
        [[theirs.file, theirs.raw]],
        `${again}: only the own one went`
      )
    }
    assert.deepEqual(a.changed(), [], 'the disk is not asked to change anything any more')
    await gone(a, id, '一', '二')
    assert.deepEqual(
      a.notes().map((note) => note.id),
      [other]
    )
    await folderHoldsAll(a, 'fresh')
  }))

test('T5 the removal is refused for days: the note is gone, and its file goes when it can, never before its line stands in the folder', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    a.saveWord('桜')
    const id = a.createNote('題', '一')
    await a.pass()
    const own = await a.currentFile(id)
    a.purgeNote(id)
    const refuse = () => refuseWriting(a, (file) => file === a.place(own.file))
    refuse()
    for (const restart of [false, false, true]) {
      if (restart) {
        await a.restart()
        refuse()
      }
      assert.equal((await a.pass()).waiting, 0, 'the deletion itself is in the folder')
      assert.deepEqual(a.texts(), [])
      assert.equal(await readFile(a.part(own.file), 'utf8'), own.raw)
    }
    // Now it could go, but the drive damages the own line at the last moment. Its mark was
    // taken away long ago.
    const line = (await a.content()).lines.find(({ kind }) => kind === 'note-deletion')!
    let met = 0
    a.at = async ({ when, what, file }) => {
      if (when !== 'before' || what !== 'remove' || !file.endsWith(own.name) || met++) return
      const log = a.part(line.file)
      const text = await readFile(log, 'utf8')
      await writeFile(log, text.replace(line.raw, line.raw.slice(0, -9)))
    }
    await a.pass()
    unlock(a)
    assert.equal(met, 1, 'the case is met')
    assert.equal(await readFile(a.part(own.file), 'utf8'), own.raw, 'without its line it stays')
    for (let time = 0; time < 2; time++) await a.pass()
    const { lines } = await a.content()
    assert.equal(lines.filter(({ raw }) => raw === line.raw).length, 1, 'written again as it was')
    assert.deepEqual(await a.noteFiles(id), [])
    await gone(a, id, '一')
    await folderHoldsAll(a, 'fresh')
  }))

test('T5 a note with two own files, one for each line of edits: both go', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    a.createNote('他', '他の本文')
    await a.pass()
    const first = await a.currentFile(id)
    // Damaged bytes end the line; later the drive brings the whole file back.
    await put(a.part(first.file), first.raw.slice(0, 60))
    await settle(a, 3)
    a.editNote(id, '二')
    await a.pass()
    await put(a.part(first.file), first.raw)
    await a.pass()
    assert.equal((await a.ownFiles(id)).length, 2, 'the case is met')
    a.purgeNote(id)
    for (let time = 0; time < 2; time++) await a.pass()
    assert.deepEqual(await a.ownFiles(id), [])
    await gone(a, id, '一', '二')
    await folderHoldsAll(a, 'fresh')
  }))

test('T5 L6 the own file stays while the note made from it cannot be written, though a deletion covers it', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '先の本文')
    await a.pass()
    const own = await a.fileWith(id, '先の本文')
    b.editNote(id, '後の本文')
    await b.pass()
    const theirs = await b.fileWith(id, '後の本文')
    const refuse = () => refuseWriting(a, (file) => isNoteFile(file) && !file.includes(id))
    refuse()
    await drive.deliver(toChanges(toA))
    assert.equal((await a.pass()).waiting, 1, 'the note made of the first text waits')
    // Another computer had joined both texts and deleted the note for good.
    await put(
      a.part('notes/index/x-1.jsonl'),
      `${lineText({
        library: a.libraryId,
        kind: 'note-deletion',
        id,
        change: world.newId(),
        time: world.iso(),
        data: { counts: greatest(own, theirs), from: null }
      })}\n`
    )
    for (const restart of [false, false, true]) {
      if (restart) {
        await a.restart()
        refuse()
      }
      assert.equal((await a.pass()).waiting, 1)
      assert.deepEqual(
        others(a).map(({ text }) => text),
        ['先の本文'],
        'the note that existed already stays'
      )
      assert.equal(
        await readFile(a.part(own.file), 'utf8'),
        own.raw,
        'the only file with this text'
      )
    }
    unlock(a)
    for (let time = 0; time < 2; time++) assert.equal((await a.pass()).waiting, 0)
    assert.deepEqual(await a.ownFiles(id), [], 'now it goes')
    await gone(a, id)
    await kept(a, id, '先の本文')
    await folderHoldsAll(a, 'fresh')
  }))
// The greater count where both have one.
const greatest = (...files: { counts: Readonly<Record<string, number>> }[]) => {
  const counts: Record<string, number> = {}
  for (const file of files)
    for (const [key, count] of Object.entries(file.counts))
      counts[key] = Math.max(counts[key] ?? 0, count)
  return counts
}
