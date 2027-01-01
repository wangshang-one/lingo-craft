import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import {
  bodyOf,
  covers,
  Drive,
  folderHoldsAll,
  gone,
  holdsAlone,
  isRecords,
  nameOfCounts,
  noteFileText,
  printOf,
  put,
  rebuilt,
  rest,
  sameEverywhere,
  savedFrom,
  textOf,
  twoNotes,
  withWorld,
  type Computer,
  type DriveChange,
  type FoundNote,
  type World
} from './folder-support'

// One folder (0136), package 1a, T3: a conflict of which only a part arrives. Each
// computer is looked at by itself, with its folder and a database built from that folder
// alone, because the rest may never come.

// B wrote 乙 and A later 甲, both from the same text. A has settled it: 甲 kept the id
// and 乙 is a note of its own. B still shows 乙 under the old id and has nothing of A.
async function settledOnA(world: World) {
  const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め'))
  const [{ id }] = a.notes()
  b.editNote(id, '乙')
  a.editNote(id, '甲')
  await a.pass()
  await b.pass()
  await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
  await a.pass()
  const made = twoNotes(id, '甲', '乙', a)
  const arrives = (...parts: ((change: DriveChange) => boolean)[]) =>
    drive.deliver((changes) =>
      changes.filter((change) => change.to === 'b' && parts.some((part) => part(change)))
    )
  return { a, b, drive, id, made, arrives }
}
const file = (id: string) => (change: DriveChange) =>
  !change.remove && change.file.includes(`/notes/${id}/`)
const record = ({ file }: DriveChange) => isRecords(file)
// The page of a note stays open while things arrive.
function openPage(on: Computer, id: string) {
  const { bodyRevision } = on.noteNow(id).note
  return (text: string) =>
    on.submit('notes.update', {
      noteId: id,
      changes: { body: { expectedRevision: bodyRevision, json: bodyOf(text) } }
    })
}
const print = async (computer: Computer) => JSON.stringify(printOf(await computer.tree()))
// Passes with nothing new change nothing.
async function still(computer: Computer) {
  const [files, look] = [await print(computer), computer.look()]
  computer.forget()
  for (const full of [false, true]) {
    const report = await computer.pass({ full })
    assert.deepEqual([report.notes, report.copies, report.waiting], [[], [], 0])
  }
  assert.deepEqual(computer.changed(), [], `${computer.name}: nothing is written or removed`)
  assert.equal(await print(computer), files, `${computer.name}: its folder stays as it is`)
  assert.deepEqual(computer.look(), look)
}
// The history and the receipts of a note, also of one that has no text here.
function pastOf(computer: Computer, id: string) {
  const past = [
    computer.sql('SELECT revision, body_json FROM note_revisions WHERE note_id = ?', id),
    computer.sql(
      'SELECT request_key FROM operation_receipts WHERE instr(result_json, ?) > 0 ORDER BY 1',
      id
    )
  ]
  assert.ok(
    past.every((rows) => rows.length),
    'there is a history and a receipt'
  )
  return past
}
// The text of this note is in another note: nothing of the old one can be found.
function hasNoText(computer: Computer, id: string, text: string) {
  const { name } = computer
  assert.ok(!computer.notes().some((note) => note.id === id), `${name}: in no list`)
  assert.equal(computer.catalog.details(id).kind, 'missing', `${name}: no page shows it`)
  const listed = computer.notesOps.list()
  assert.ok(listed.kind === 'found' && !listed.notes.some((note) => note.noteId === id))
  const found = computer.catalog.browse({ query: text })
  assert.ok(found.kind === 'found' && !found.notes.some((note) => note.noteId === id))
}

for (const edited of [false, true])
  test(`T3 the note that kept the id arrives without the note made of the other text${edited ? ', edited on before' : ''}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, made, arrives } = await settledOnA(world)
      if (edited) {
        a.editNote(id, '甲の続き')
        await a.pass()
      }
      const text = edited ? '甲の続き' : '甲'
      assert.equal(await arrives(file(id)), 1, 'only the file of the note that kept the id')
      const report = await b.pass()
      assert.deepEqual(report.copies, [{ noteId: id, copyId: made }], 'B makes the note itself')
      assert.equal(twoNotes(id, text, '乙', b), made, 'the same one as A')
      assert.equal(
        (await b.currentFile(made)).raw,
        (await a.currentFile(made)).raw,
        'and the same text'
      )
      await holdsAlone(b, text, '乙')
      await still(b)
      // The rest comes after all.
      await rest(drive, a, b)
      twoNotes(id, text, '乙', a, b)
      sameEverywhere(a, b)
      await holdsAlone(a, text, '乙')
    }))

for (const comes of ['at last', 'never'] as const)
  for (const then of [
    'deleted for good',
    'edited',
    'the old note edited from an open page',
    'edited twice, and the old note from an open page'
  ] as const)
    test(`T3 the new note arrives alone, then: ${then}; the note that kept the id comes ${comes}`, () =>
      withWorld(async (world) => {
        const { a, b, drive, id, made, arrives } = await settledOnA(world)
        const save = openPage(b, id)
        assert.equal(await arrives(file(made)), 1, 'only the new note')
        const report = await b.pass()
        assert.deepEqual([[...report.notes].sort(), report.copies], [[id, made].sort(), []])
        hasNoText(b, id, '乙')
        assert.deepEqual(
          b.notes().map(({ id, text }) => ({ id, text })),
          [{ id: made, text: '乙' }]
        )
        await holdsAlone(b, '乙')
        await still(b)
        await b.restart()
        await still(b)

        let texts: string[]
        if (then === 'deleted for good') {
          const past = pastOf(b, id)
          b.purgeNote(made)
          assert.deepEqual(pastOf(b, id), past, 'a living note keeps its history and receipts')
          texts = []
        } else if (then === 'edited') {
          b.editNote(made, '乙の続き')
          texts = ['乙の続き']
        } else if (then === 'edited twice, and the old note from an open page') {
          // The two are lines of edits of their own: neither counts for the other.
          b.editNote(made, '乙の続き')
          b.editNote(made, '乙の続きの続き')
          assert.equal(save('丙').kind, 'committed')
          assert.equal(twoNotes(id, '丙', '乙の続きの続き', b), made)
          await b.pass()
          const [old, edited] = [await b.currentFile(id), await b.currentFile(made)]
          assert.ok(!covers(edited.counts, old.counts) && !covers(old.counts, edited.counts))
          texts = ['丙', '乙の続きの続き']
        } else {
          assert.equal(save('丙').kind, 'committed', 'the open page can still be saved')
          assert.equal(twoNotes(id, '丙', '乙', b), made)
          texts = ['丙', '乙']
        }
        await b.pass()
        await holdsAlone(b, ...texts)
        await still(b)
        if (comes === 'never') return

        await arrives(file(id))
        await b.pass()
        await holdsAlone(b, '甲', ...texts)
        await still(b)
        await rest(drive, a, b)
        sameEverywhere(a, b)
        await holdsAlone(a, '甲', ...texts)
      }))

for (const comes of ['at last', 'never'] as const)
  test(`T3 the second text is copied into the first and edited on: it arrives before the second note, which comes ${comes}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, made, arrives } = await settledOnA(world)
      a.editNote(id, '乙')
      a.editNote(id, '乙と甲')
      await a.pass()
      assert.equal(await arrives(file(id)), 1)
      await b.pass()
      assert.equal(twoNotes(id, '乙と甲', '乙', b), made, 'B’s own text is not taken for seen')
      await holdsAlone(b, '乙と甲', '乙')
      await still(b)
      if (comes === 'never') return
      await rest(drive, a, b)
      twoNotes(id, '乙と甲', '乙', a, b)
      sameEverywhere(a, b)
    }))

test('T3 a note that has no text here is not named among the notes that link to another one', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.createNote('先', '指された本文'))
    const [{ id: target }] = a.notes()
    const link = {
      type: 'paragraph',
      attrs: { blockId: 'p2' },
      content: [
        {
          type: 'objectLink',
          attrs: {
            refId: 'link-1',
            label: '先',
            target: {
              libraryId: a.libraryId,
              objectType: 'note',
              objectId: target,
              mode: 'current'
            }
          }
        }
      ]
    }
    const id = a.createNote('題', '初め', [link])
    await rest(drive, a, b)
    const linking = (computer: Computer) =>
      computer
        .noteNow(target)
        .backlinks.map(({ noteId }) => noteId)
        .sort()
    assert.deepEqual(linking(b), [id], 'the case is met')
    b.editNote(id, '乙')
    a.editNote(id, '甲')
    await b.pass()
    await a.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    const [{ copyId }] = (await a.pass()).copies
    await drive.deliver((changes) => changes.filter(file(copyId)))
    await b.pass()
    assert.deepEqual(linking(b), [copyId])
    await rest(drive, a, b)
    for (const computer of [a, b]) assert.deepEqual(linking(computer), [id, copyId].sort())
  }))

test('T3 a text that is kept already is joined with nothing, in a file or in the row', () =>
  withWorld(async (world) => {
    const { a, b, drive, id, made, arrives } = await settledOnA(world)
    // In a file: the file of 乙 still lies there, and the first note gets the same content.
    a.editNote(id, '乙')
    a.renameNote(made, '二つ目')
    await a.pass()
    await still(a)
    const own = await a.currentFile(id)
    const aside = await b.fileWith(id, '乙')
    const theirs = Object.keys(aside.counts).filter((key) => !(key in own.counts))
    assert.equal(theirs.length, 1, 'the counts do not say that 甲 or what followed it saw 乙')
    // In the row: B has 乙 under the old id and learns that it is kept, then the content comes.
    await arrives(file(made))
    await b.pass()
    hasNoText(b, id, '乙')
    await arrives(file(id))
    await b.pass()
    assert.equal((await b.currentFile(id)).raw, own.raw, 'taken as it is')
    await still(b)
    await holdsAlone(b, '乙', '乙')
    await rest(drive, a, b)
    sameEverywhere(a, b)
    assert.equal((await a.currentFile(id)).raw, own.raw)
  }))

test('T3 an edit of the text that took the place of one’s own begins a new count: it never covers the own one', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め'))
    const [{ id }] = a.notes()
    a.editNote(id, '甲')
    b.editNote(id, '乙')
    await a.pass()
    // A third computer has 甲 and nothing of the conflict.
    const c = await world.join(a, 'C')
    await c.pass()
    const own = await a.currentFile(id)
    await rest(drive, a, b)
    const made = twoNotes(id, '乙', '甲', a, b)
    a.editNote(id, '乙の続き')
    await a.pass()
    const next = await a.currentFile(id)
    assert.ok(!covers(next.counts, own.counts), 'it was not written from 甲')
    await put(c.part(next.file), next.raw)
    await c.pass()
    assert.equal(twoNotes(id, '乙の続き', '甲', c), made)
    await holdsAlone(c, '乙の続き', '甲')
  }))

for (const then of ['comes at last', 'never comes', 'and only the title is saved'] as const)
  test(`T5 the deletion of the new note arrives without the note that kept the id: ${then}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, made, arrives } = await settledOnA(world)
      const { titleRevision } = b.noteNow(id).note
      const save = openPage(b, id)
      const past = pastOf(b, id)
      a.purgeNote(made)
      await a.pass()
      await arrives(record)
      await b.pass()
      hasNoText(b, id, '乙')
      assert.deepEqual(pastOf(b, id), past, 'a living note keeps its history and receipts')
      await still(b)
      await holdsAlone(b)
      if (then === 'comes at last') {
        await arrives(file(id))
        const report = await b.pass()
        assert.deepEqual(report.copies, [], 'the deleted text is not made again')
        await holdsAlone(b, '甲')
        await rest(drive, a, b)
        sameEverywhere(a, b)
        await holdsAlone(a, '甲')
        return
      }
      // This note itself is not deleted: a page that was open can still be saved, and what
      // the page did not send is still there.
      const [title, text] = then === 'never comes' ? ['題', '丙'] : ['新しい題', '乙']
      const result =
        then === 'never comes'
          ? save(text)
          : b.submit('notes.update', {
              noteId: id,
              changes: { title: { expectedRevision: titleRevision, value: title } }
            })
      assert.equal(result.kind, 'committed', JSON.stringify(result))
      assert.equal(b.noteNow(id).note.title, title)
      await b.pass()
      await holdsAlone(b, text)
      await still(b)
    }))

for (const first of ['the note that kept the id', 'the new note'] as const)
  test(`T3 a text that lay only in the folder of a closed computer when the other set it aside; of that comes ${first}`, () =>
    withWorld(async (world) => {
      const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め'))
      const [{ id }] = a.notes()
      // A third computer wrote it; it lies in both folders, and B has not looked since.
      const c = await world.join(a, 'C')
      await c.pass()
      c.editNote(id, '乙')
      await c.pass()
      const written = await c.currentFile(id)
      for (const computer of [a, b]) await put(computer.part(written.file), written.raw)
      await drive.deliver(() => [])
      b.close()
      a.editNote(id, '甲')
      await a.pass()
      const made = twoNotes(id, '甲', '乙', a)
      const wanted = file(first === 'the new note' ? made : id)
      const count = await drive.deliver((changes) =>
        changes.filter((change) => change.to === 'b' && wanted(change))
      )
      assert.equal(count, 1, 'that note alone')
      const bodies = async () => (await b.content()).notes.map(({ body }) => textOf(body))
      assert.ok((await bodies()).includes('乙'), 'the folder of B alone still has it')
      await b.open()
      await b.pass()
      await holdsAlone(b, ...(first === 'the new note' ? ['乙'] : ['甲', '乙']))
      await still(b)
      await rest(drive, a, b)
      assert.equal(twoNotes(id, '甲', '乙', a, b), made)
      sameEverywhere(a, b)
    }))

for (const later of ['is still there', 'was edited', 'was deleted for good'] as const)
  test(`T3 files of a text set aside long ago, and of the one it was written from, come back; the new note ${later}`, () =>
    withWorld(async (world) => {
      const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め'))
      const [{ id }] = a.notes()
      const old: FoundNote[] = await a.noteFiles(id)
      for (const text of ['乙の前', '乙']) {
        b.editNote(id, text)
        await b.pass()
        old.push(...(await b.noteFiles(id)))
      }
      a.editNote(id, '甲')
      await rest(drive, a, b)
      const made = twoNotes(id, '甲', '乙', a, b)
      a.editNote(id, '甲の続き')
      if (later === 'was edited') b.editNote(made, '乙の続き')
      if (later === 'was deleted for good') b.purgeNote(made)
      await rest(drive, a, b)
      const shown = a.look()
      const texts = a.texts()
      for (const computer of [a, b, await rebuilt(a, 'fresh')]) {
        for (const files of [...old.map((one) => [one]), old]) {
          for (const { file, raw } of files) await put(computer.part(file), raw)
          const report = await computer.pass()
          assert.deepEqual([report.notes, report.copies], [[], []], computer.name)
          assert.deepEqual(computer.look(), shown, computer.name)
        }
        await holdsAlone(computer, ...texts)
      }
      await rest(drive, a, b)
      assert.deepEqual([a.look(), b.look()], [shown, shown])
    }))

test('T3 two files of one line of edits and a third text in one pass, in every order: one new note', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '初め')
    await a.pass()
    const base = await a.currentFile(id)
    const [x, y] = [world.newId(), world.newId()]
    const written = (key: string, count: number, minute: number, text: string) =>
      noteFileText(
        savedFrom(base, {
          counts: { ...base.counts, [key]: count },
          savedAt: world.iso(minute * 60_000),
          body: bodyOf(text)
        })
      )
    let round = 0
    // The third text is the latest, the earliest, and between the two.
    for (const minute of [9, 1, 4]) {
      const files = [
        written(x, 1, 3, '乙の前'),
        written(x, 2, 5, '乙'),
        written(y, 1, minute, '丙')
      ]
      const looks = []
      for (const order of [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0]
      ]) {
        const computer = await world.join(a, `order ${++round}`)
        // One that knows the text all came from, and one that is new.
        if (round % 2) await computer.pass()
        for (const [place, index] of order.entries())
          await put(computer.part(`notes/${id}/${place}.json`), files[index])
        const report = await computer.pass()
        assert.equal(report.copies.length, 1)
        assert.deepEqual(computer.texts(), ['丙', '乙'].sort(), `third text at ${minute}`)
        looks.push(computer.look().notes)
        computer.close()
      }
      for (const look of looks) assert.deepEqual(look, looks[0], 'the same in every order')
    }
  }))

test('T3 three equal texts of three computers, joined in every order: one current text, the same bytes', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '初め')
    await a.pass()
    const base = await a.currentFile(id)
    for (const times of [
      [1, 2, 3],
      [2, 2, 1]
    ]) {
      const written: FoundNote[] = []
      for (const [index, minute] of times.entries()) {
        const other = await world.join(a, `writer ${times.join('')} ${index}`)
        await other.pass()
        other.skew = START_OF(minute) - (world.time + 1000)
        other.editNote(id, '同じ本文')
        await other.pass()
        written.push(await other.currentFile(id))
        other.close()
      }
      if (times[0] === times[1]) assert.equal(written[0].savedAt, written[1].savedAt)
      const last = [...written].sort((x, y) =>
        x.savedAt !== y.savedAt
          ? x.savedAt < y.savedAt
            ? 1
            : -1
          : x.revision < y.revision
            ? 1
            : -1
      )[0]
      const wanted = noteFileText({
        ...last,
        counts: Object.assign({}, base.counts, ...written.map(({ counts }) => counts))
      })
      for (const order of ['012', '021', '102', '120', '201', '210']) {
        const computer = await world.join(a, `order ${times.join('')} ${order}`)
        await computer.pass()
        for (const index of order) {
          const { file, raw } = written[Number(index)]
          await put(computer.part(file), raw)
          assert.deepEqual((await computer.pass()).copies, [])
        }
        assert.equal((await computer.currentFile(id)).raw, wanted, `order ${order}`)
        await holdsAlone(computer, '同じ本文')
        computer.close()
      }
    }
  }))
const START_OF = (minute: number) => Date.parse('2026-12-27T10:00:00.000Z') + minute * 60_000

test('T3 three texts of three computers arrive one after another in every order: three notes', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '初め')
    await a.pass()
    const written: FoundNote[] = []
    for (const text of ['一', '二', '三']) {
      const other = await world.join(a, `writer ${text}`)
      await other.pass()
      other.editNote(id, text)
      await other.pass()
      written.push(await other.currentFile(id))
    }
    const found: Computer[] = []
    for (const order of ['012', '021', '102', '120', '201', '210']) {
      const computer = await world.join(a, `order ${order}`)
      await computer.pass()
      for (const index of order) {
        const { file, raw } = written[Number(index)]
        await put(computer.part(file), raw)
        await computer.pass()
      }
      found.push(computer)
    }
    sameEverywhere(...found)
    await holdsAlone(found[0], '一', '二', '三')
    const drive = new Drive(found[1].root, found[4].root)
    await rest(drive, found[1], found[4])
    await folderHoldsAll(found[4], 'fresh')
    assert.deepEqual(found[4].texts(), ['一', '二', '三'].sort())
  }))

test('T5 a trash line comes for a note that has no text here: a save from an open page makes no restore line', () =>
  withWorld(async (world) => {
    const { a, b, drive, id, made, arrives } = await settledOnA(world)
    const save = openPage(b, id)
    await arrives(file(made))
    await b.pass()
    hasNoText(b, id, '乙')
    a.trashNote(id)
    await a.pass()
    await arrives(record)
    await b.pass()
    hasNoText(b, id, '乙')
    const result = save('乙の続き')
    assert.equal(result.kind, 'committed', JSON.stringify(result))
    await b.pass()
    assert.deepEqual(
      (await b.content()).lines
        .filter((line) => line.kind === 'note' && line.id === id)
        .map(({ data }) => data),
      [{ trashed: true }],
      'nobody restored it'
    )
    assert.deepEqual(
      b.notes().find((note) => note.id === id),
      { id, title: '題', text: '乙の続き', trashed: true },
      'the text is back, in the trash'
    )
    await rest(drive, a, b)
    sameEverywhere(a, b)
  }))

test('T3 a new note that was in the folder once holds back nothing of the other: it cannot be written any more', () =>
  withWorld(async (world) => {
    const { a, id, made } = await settledOnA(world)
    await a.pass()
    const theirs = await a.currentFile(made)
    const counts = { ...theirs.counts, [world.newId()]: 1 }
    a.editNote(made, '乙の続き')
    a.editNote(id, '甲の続き')
    // A newer program went on with the new note.
    await put(
      a.part(`notes/${made}/${nameOfCounts(counts)}`),
      noteFileText(savedFrom(theirs, { format: 99, counts }))
    )
    await a.pass()
    const texts = (await a.content()).notes.filter((note) => note.id === id)
    assert.ok(
      texts.some(({ body }) => textOf(body) === '甲の続き'),
      'what was written later here is in the folder'
    )
    assert.ok(a.notes().some(({ text }) => text === '乙の続き'))
  }))

for (const first of ['the text that stays', 'the deletion of the other one'] as const)
  test(`T3 T5 the text that stays and the deletion of the note made of the other come one by one, first ${first}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, made, arrives } = await settledOnA(world)
      const past = pastOf(b, id)
      a.purgeNote(made)
      await a.pass()
      const parts = [file(id), record]
      if (first === 'the deletion of the other one') parts.reverse()
      for (const part of parts) {
        assert.ok((await arrives(part)) > 0, 'the case is met')
        await b.pass()
        const now = pastOf(b, id)
        for (const [place, rows] of past.entries())
          for (const row of rows)
            assert.ok(
              now[place].some((other) => isDeepStrictEqual(other, row)),
              'the first note keeps its history and its receipts'
            )
        await still(b)
      }
      await gone(b, made)
      await holdsAlone(b, '甲')
      await b.restart()
      await still(b)
      await rest(drive, a, b)
      sameEverywhere(a, b)
      await gone(a, made)
      await holdsAlone(a, '甲')
    }))

test('T3 a note without text here is saved from an open page: its link counts again', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair((a) => void a.createNote('先', '指された本文'))
    const [{ id: target }] = a.notes()
    const link = {
      type: 'paragraph',
      attrs: { blockId: 'p2' },
      content: [
        {
          type: 'objectLink',
          attrs: {
            refId: 'link-1',
            label: '先',
            target: {
              libraryId: a.libraryId,
              objectType: 'note',
              objectId: target,
              mode: 'current'
            }
          }
        }
      ]
    }
    const id = a.createNote('題', '初め', [link])
    await rest(drive, a, b)
    b.editNote(id, '乙')
    a.editNote(id, '甲')
    await b.pass()
    await a.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    const [{ copyId }] = (await a.pass()).copies
    const { bodyRevision } = b.noteNow(id).note
    await drive.deliver((changes) => changes.filter(file(copyId)))
    await b.pass()
    hasNoText(b, id, '乙')
    const linking = () => b.noteNow(target).backlinks.map(({ noteId }) => noteId)
    assert.deepEqual(linking(), [copyId], 'only the note that has the text')
    const saved = b.submit('notes.update', {
      noteId: id,
      changes: { body: { expectedRevision: bodyRevision, json: bodyOf('丙', 'p1', [link]) } }
    })
    assert.equal(saved.kind, 'committed', JSON.stringify(saved))
    const references = (note: string) =>
      b.sql('SELECT reference_json FROM note_references WHERE note_id = ?', note)
    for (const when of ['at once', 'after a pass', 'after a restart']) {
      if (when === 'after a restart') await b.restart()
      if (when !== 'at once') await b.pass()
      assert.deepEqual(
        b
          .notes()
          .filter((note) => note.id !== target)
          .map(({ id, text }) => [id, text]),
        [
          [id, '丙'],
          [copyId, '乙']
        ].sort((x, y) => (x[0] < y[0] ? -1 : 1)),
        when
      )
      assert.deepEqual(linking().sort(), [id, copyId].sort(), `${when}: both link to it`)
      assert.deepEqual(references(id), references(copyId), `${when}: both hold the reference`)
      assert.equal(references(id).length, 1)
    }
    await rest(drive, a, b)
    sameEverywhere(a, b)
  }))
