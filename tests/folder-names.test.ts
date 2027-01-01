import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import {
  atEveryEnd,
  bodyOf,
  Cloud,
  copyIdOf,
  folderHoldsAll,
  holdsAlone,
  isTemporary,
  noteFileText,
  put,
  refuseWriting,
  rest,
  sameEverywhere,
  savedFrom,
  settle,
  textOf,
  twoNotes,
  unlock,
  withWorld,
  type Computer,
  type DriveChange,
  type FoundNote,
  type World
} from './folder-support'

// One folder (0136), package 1a, L6: no act of the program takes from the folder, as another
// computer receives it at any moment, the last whole text of a note that it held. The drive
// is a third folder (Cloud) that takes each change of a path by itself, in any order, and some
// never. What `Computer` watches at every call of every test holds here too: a name belongs to
// one database, and what is written under it goes on from all that was ever tried under it.

async function shared(world: World) {
  const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め'))
  return { a, b, drive, id: a.notes()[0].id }
}
const toA = (changes: DriveChange[]) => changes.filter(({ to }) => to === 'a')
const refuseNote = (computer: Computer, id: string) =>
  refuseWriting(computer, (file) => file.includes(`/notes/${id}/`))
const inFile = async (computer: Computer, file: string) => readFile(computer.part(file), 'utf8')
const removedNotes = (computer: Computer) =>
  computer
    .changed('remove')
    .map(({ file }) => file)
    .filter((file) => !isTemporary(file))
// This text lies under a name that this database began for it, and not under `old`.
async function underNewName(computer: Computer, id: string, text: string, old: string) {
  const found = await computer.fileWith(id, text)
  assert.notEqual(found.file, old, `${text}: under a new name`)
  assert.ok((await computer.ownFiles(id)).includes(computer.place(found.file)), 'one of its own')
  return found
}

test('L6 a note edited many times has one file under one name, and nothing is ever removed', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    await a.pass()
    const first = await a.currentFile(id)
    const cloud = new Cloud(a)
    const texts = ['一']
    for (let count = 2; count <= 7; count++) {
      if (count === 4) await a.restart()
      texts.push(`版 ${count}`)
      a.editNote(id, texts.at(-1)!)
      assert.equal((await a.pass()).waiting, 0)
    }
    const files = await a.noteFiles(id)
    assert.deepEqual(
      files.map(({ file, counts }) => [file, Object.values(counts)]),
      [[first.file, [7]]]
    )
    assert.equal(files[0].name, `${Object.keys(files[0].counts)[0]}.json`, 'the key of its line')
    assert.deepEqual(removedNotes(a), [])
    assert.deepEqual(
      [...cloud.statesOf(id)].map(([file, states]) => [file, states.length, states.includes(null)]),
      [[first.file, 7, false]],
      'at no moment was the name free'
    )
    cloud.onlyGoesOn()
    assert.equal(await cloud.everyChoice([texts]), 7)
    await folderHoldsAll(a, 'fresh')
  }))

test('L6 the program ends at each step of a replacement: the old or the new text lies whole under the name', async () => {
  const seen = new Set<string>()
  const points = await atEveryEnd(async (world, end) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    await a.pass()
    const old = await a.currentFile(id)
    a.editNote(id, '二')
    const cloud = new Cloud(a)
    a.endAt(end)
    const ended = await a.passToTheEnd()
    const { brokenNotes } = await a.content()
    assert.deepEqual(brokenNotes, [])
    const [file, ...more] = await a.noteFiles(id)
    assert.deepEqual([file?.file, more], [old.file, []], 'one file, under the same name')
    seen.add(textOf(file.body))
    if (ended) {
      assert.ok(file.raw === old.raw || textOf(file.body) === '二')
      await a.restart()
      await a.pass()
    }
    assert.equal(textOf((await a.currentFile(id)).body), '二')
    assert.equal((await a.noteFiles(id)).length, 1)
    cloud.onlyGoesOn()
    if (!ended) await cloud.everyChoice([['一', '二']])
    return ended
  })
  assert.ok(points >= 8, `the disk was reached (${points} points)`)
  assert.deepEqual([...seen].sort(), ['一', '二'], 'ended on both sides of the renaming')
})

// Windows renames over no file that a program has open, for example the drive that sends it.
test(
  'L6 the disk refuses the renaming: the old text stays, the new one waits and goes later',
  { skip: process.platform !== 'win32' && 'only Windows refuses it' },
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '一')
      await a.pass()
      const old = await a.currentFile(id)
      a.editNote(id, '二')
      const cloud = new Cloud(a)
      const other = a.createNote('他', '他の本文')
      const reader = await open(a.part(old.file), 'r')
      try {
        for (const restart of [false, true]) {
          if (restart) await a.restart()
          assert.equal((await a.pass()).waiting, 1, 'it is told')
          assert.deepEqual(
            (await a.noteFiles(id)).map(({ file, raw }) => [file, raw]),
            [[old.file, old.raw]]
          )
          assert.equal((await a.noteFiles(other)).length, 1, 'another note is written')
        }
      } finally {
        await reader.close()
      }
      assert.equal((await a.pass()).waiting, 0)
      assert.deepEqual(
        (await a.noteFiles(id)).map(({ file, body }) => [file, textOf(body)]),
        [[old.file, '二']],
        'under the same name: a refusal ends no line of edits'
      )
      cloud.onlyGoesOn()
    })
)

for (const written of ['was written', 'was put in its place when the program ended'] as const)
  for (const local of ['is there', 'vanished'] as const)
    for (const restart of [false, true])
      test(`L6 the second note cannot be written and the one that stayed is edited; the text of the second ${written}, the local folder ${local}${restart ? ', with a restart' : ''}: the edit lies under a new name`, () =>
        withWorld(async (world) => {
          const { a, b, drive, id } = await shared(world)
          a.editNote(id, '乙')
          if (written === 'was written') await a.pass()
          else {
            a.at = ({ when, what }) => {
              if (when === 'step' && what === 'renamed') a.end()
            }
            assert.ok(await a.passToTheEnd(), 'the case is met')
            await a.restart()
          }
          const theirs = await a.fileWith(id, '乙')
          b.editNote(id, '甲')
          await b.pass()
          await drive.deliver(toA)
          const cloud = new Cloud(a)
          const copy = copyIdOf(theirs)
          refuseNote(a, copy)
          assert.equal((await a.pass()).waiting, 1)
          assert.equal(twoNotes(id, '甲', '乙', a), copy)
          if (local === 'vanished') await cloud.vanish(`notes/${id}`)
          if (restart) {
            await a.restart()
            refuseNote(a, copy)
          }
          a.editNote(id, '甲の続き')
          assert.equal((await a.pass()).waiting, 1, 'only the second note')
          const next = await underNewName(a, id, '甲の続き', theirs.file)
          a.editNote(id, '甲の続き 2')
          await a.pass()
          assert.equal((await a.fileWith(id, '甲の続き 2')).file, next.file, 'and it goes on there')
          if (local === 'is there') assert.equal(await inFile(a, theirs.file), theirs.raw)
          cloud.onlyGoesOn()
          await cloud.everyChoice([['乙'], ['甲', '甲の続き', '甲の続き 2']])
          unlock(a)
          await settle(a)
          assert.equal(twoNotes(id, '甲の続き 2', '乙', a), copy)
          await holdsAlone(a, '甲の続き 2', '乙')
        }))

for (const on of ['the computer that made the note', 'the other computer'] as const)
  for (const then of ['its file is missing too', 'it is edited'] as const)
    for (const lost of [false, true])
      test(`L6 a text of the other computer is written again${lost ? ', the program ends before it knows that and the file is with the drive alone' : ''}, and another one takes its place, then ${then}: a new name; on ${on}`, () =>
        withWorld(async (world) => {
          const { a, b, id } = await shared(world)
          const c = await world.join(a, 'C')
          await c.pass()
          const [one, two] = on === 'the computer that made the note' ? [a, b] : [b, a]
          two.editNote(id, '甲')
          await two.pass()
          const came = await two.fileWith(id, '甲')
          await put(one.part(came.file), came.raw)
          assert.equal((await one.pass()).waiting, 0)
          rmSync(one.part(came.file))
          if (lost)
            one.at = ({ when, what }) => {
              if (when === 'step' && what === 'renamed') one.end()
            }
          assert.equal(await one.passToTheEnd(), lost)
          const again = await one.fileWith(id, '甲')
          assert.equal(again.raw, came.raw, 'the same text with the same counts')
          assert.notEqual(again.file, came.file, 'the name of the other computer is not used')
          // The drive has it from here on.
          let cloud = new Cloud(one)
          if (lost) {
            // Only the database still knows what was tried under this name.
            await cloud.vanish(`notes/${id}`)
            await one.restart()
          }

          // It was written from the first text and knows nothing of this one.
          c.editNote(id, '丙')
          await c.pass()
          const third = await c.fileWith(id, '丙')
          await put(one.part(third.file), third.raw)
          // And the third text too, where nothing went.
          if (!lost) cloud = new Cloud(one)
          const copy = copyIdOf(again)
          refuseNote(one, copy)
          assert.equal((await one.pass()).waiting, 1)
          assert.equal(twoNotes(id, '丙', '甲', one), copy)
          if (then === 'it is edited') one.editNote(id, '丙の続き')
          else await cloud.vanish(third.file)
          assert.equal((await one.pass()).waiting, 1, 'only the note made of the other text')
          const text = then === 'it is edited' ? '丙の続き' : '丙'
          await underNewName(one, id, text, again.file)
          if (!lost) assert.equal(await inFile(one, again.file), again.raw, 'what lay there stays')
          cloud.onlyGoesOn()
          await cloud.everyChoice(lost ? [['甲']] : [['甲'], ['丙', '丙の続き']])
          unlock(one)
          await settle(one)
          await holdsAlone(one, text, '甲')
        }))

test('L6 a file of the other computer is on its way when the note is deleted for good: its name is left alone, and the later text is a note', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    b.editNote(id, '続き')
    await rest(drive, a, b)
    const theirs = await b.fileWith(id, '続き')
    b.editNote(id, '続き 2')
    await b.pass()
    const own = await a.ownFiles(id)
    a.purgeNote(id)
    a.forget()
    for (const full of [false, true]) assert.equal((await a.pass({ full })).waiting, 0)
    assert.deepEqual([removedNotes(a), await a.ownFiles(id)], [own, []], 'its own files go')
    assert.equal(await inFile(a, theirs.file), theirs.raw, 'the file of the other one stays')
    assert.deepEqual(a.texts(), [])
    await drive.deliver(toA)
    assert.equal(textOf((await a.fileWith(id, '続き 2')).body), '続き 2', 'the case is met')
    await a.pass()
    assert.deepEqual(a.texts(false), ['続き 2'], 'what the deletion had not seen')
    await rest(drive, a, b)
    sameEverywhere(a, b)
    for (const computer of [a, b]) {
      assert.equal((await computer.fileWith(id, '続き 2')).file, theirs.file)
      await holdsAlone(computer, '続き 2')
    }
  }))

test('L6 the own older text is back in the place of the newer one when the deletion of the older comes: the file stays', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    const old = await a.currentFile(id)
    b.purgeNote(id)
    await b.pass()
    a.editNote(id, '二')
    await a.pass()
    assert.equal((await a.currentFile(id)).file, old.file, 'the drive may still have the newer one')
    await put(a.part(old.file), old.raw)
    const [line] = (await b.content()).lines.filter(({ kind }) => kind === 'note-deletion')
    await put(a.part('notes/index/x-1.jsonl'), `${line.raw}\n`)
    a.forget()
    for (const when of ['at once', 'in a full pass', 'after a restart']) {
      if (when === 'after a restart') await a.restart()
      await a.pass({ full: when === 'in a full pass' })
      assert.deepEqual(removedNotes(a), [], when)
      assert.equal(await inFile(a, old.file), old.raw, when)
      assert.deepEqual(a.texts(), ['二'], 'the text it had not seen is a note of its own')
    }
    await holdsAlone(a, '二')
  }))

test('T5 L6 a text the deletion does not cover lies under the own name: the file stays, though the row of that name is covered', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '甲')
    await a.pass()
    const own = await a.currentFile(id)
    const counts = { ...own.counts, [world.newId()]: 1 }
    const other = noteFileText(savedFrom(own, { counts, body: bodyOf('乙') }))
    a.purgeNote(id)
    await put(a.part(own.file), other)
    await settle(a, 3)
    for (const full of [false, true]) {
      await a.pass({ full })
      assert.deepEqual(a.texts(), ['乙'], 'what the deletion had not seen')
      assert.equal(await inFile(a, own.file), other)
      assert.deepEqual(removedNotes(a), [])
    }
    await holdsAlone(a, '乙')
  }))

test('L6 the local folder of the note is gone and the next text is written; the program ends at each step: nothing or a whole text under the name', async () => {
  const points = await atEveryEnd(async (world, end) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    await a.pass()
    const old = await a.currentFile(id)
    const cloud = new Cloud(a)
    await cloud.vanish(`notes/${id}`)
    a.editNote(id, '二')
    a.endAt(end)
    const ended = await a.passToTheEnd()
    const look = async () =>
      [...(await a.tree())]
        .filter(([file]) => file.includes(`/notes/${id}/`) && !isTemporary(file))
        .map(([file, { bytes }]) => [file, textOf(JSON.parse(bytes.toString('utf8')).body)])
    const wanted = [a.place(old.file), '二']
    const now = await look()
    if (ended && !now.length) assert.deepEqual(now, [])
    else assert.deepEqual(now, [wanted], 'the whole new text')
    if (ended) {
      await a.restart()
      await settle(a)
      assert.deepEqual(await look(), [wanted])
    }
    cloud.onlyGoesOn()
    if (!ended) await cloud.everyChoice([['一', '二']])
    return ended
  })
  assert.ok(points >= 8, `the disk was reached (${points} points)`)
})

for (const edited of [false, true])
  test(`L6 a cut text lies under the own name${edited ? ', and the note was edited' : ''}: it stays byte for byte, and the text goes under a new name`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '一')
      await a.pass()
      const own = await a.currentFile(id)
      const cut = own.raw.slice(0, 90)
      await put(a.part(own.file), cut)
      if (edited) a.editNote(id, '二')
      const text = edited ? '二' : '一'
      const [first] = await settle(a, 3)
      assert.ok(
        first.skipped.some(({ reason }) => reason === 'damaged'),
        'it is told'
      )
      const next = await underNewName(a, id, text, own.file)
      if (!edited) assert.equal(next.raw, own.raw, 'as it was')
      a.editNote(id, '三')
      await settle(a, 1)
      assert.equal((await a.fileWith(id, '三')).file, next.file, 'and goes on there')
      assert.equal(await inFile(a, own.file), cut)
      assert.deepEqual(removedNotes(a), [])
      await folderHoldsAll(a, 'fresh')
    }))

// What a database copied by hand writes under the name of this one.
const clones = {
  'equal counts': (own: FoundNote) => own.counts,
  'counts of its own': (own: FoundNote, key: string) => {
    const [first] = Object.keys(own.counts)
    return { [first]: own.counts[first] - 1, [key]: 1 }
  }
}
for (const [what, countsOf] of Object.entries(clones))
  for (const later of ['the own text', 'the text of the clone'] as const)
    test(`L6 the text of a clone lies under the own name, with ${what}, ${later} is the later one: it stays, and both are kept`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('題', '一')
        a.editNote(id, '甲')
        await a.pass()
        const own = await a.currentFile(id)
        const time = Date.parse(own.savedAt) + (later === 'the own text' ? -60_000 : 60_000)
        const other = noteFileText(
          savedFrom(own, {
            counts: countsOf(own, world.newId()),
            savedAt: new Date(time).toISOString(),
            body: bodyOf('乙')
          })
        )
        await put(a.part(own.file), other)
        await settle(a, 3)
        const [stays, second] = later === 'the own text' ? ['甲', '乙'] : ['乙', '甲']
        const copy = twoNotes(id, stays, second, a)
        assert.equal(await inFile(a, own.file), other)
        const now = await a.currentFile(id)
        assert.deepEqual(
          now.counts,
          later === 'the own text' ? own.counts : JSON.parse(other).counts,
          'the counts it had'
        )
        const names: string[] = []
        if (later === 'the own text') names.push((await underNewName(a, id, '甲', own.file)).file)
        await holdsAlone(a, '甲', '乙')
        // The conflict is settled once: the file of the clone is seen again and again, and
        // the line of edits goes on.
        for (const text of ['続き', '続き 2']) {
          await seenAgain(a)
          a.editNote(id, text)
          await settle(a, 1)
          names.push((await underNewName(a, id, text, own.file)).file)
          assert.equal(await inFile(a, own.file), other, 'also when the note goes on')
          assert.equal(twoNotes(id, text, second, a), copy)
          await holdsAlone(a, text, second)
        }
        assert.deepEqual(names, Array(names.length).fill(names[0]), 'all under one name')
        assert.equal((await a.noteFiles(id)).length, 2, 'it and the file of the clone')
      }))
// Passes that read every file again, the last one after a restart.
async function seenAgain(computer: Computer) {
  for (const restart of [false, false, true]) {
    if (restart) await computer.restart()
    const report = await computer.pass({ full: true })
    assert.deepEqual([report.waiting, report.notes, report.copies], [0, [], []])
  }
}

// The drive puts the clone's file beside the own one, as a conflict copy.
for (const later of ['the own text', 'the text of the clone'] as const)
  test(`L6 the text of a clone with equal counts lies beside the own file, ${later} is the later one: the line of edits ends once`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '甲')
      await a.pass()
      const own = await a.currentFile(id)
      const time = Date.parse(own.savedAt) + (later === 'the own text' ? -60_000 : 60_000)
      const other = noteFileText(
        savedFrom(own, { savedAt: new Date(time).toISOString(), body: bodyOf('乙') })
      )
      const beside = own.file.replace('.json', ' (conflicted copy).json')
      await put(a.part(beside), other)
      await settle(a, 3)
      const second = later === 'the own text' ? '乙' : '甲'
      twoNotes(id, later === 'the own text' ? '甲' : '乙', second, a)
      const names: string[] = []
      for (const text of ['続き', '続き 2', '続き 3']) {
        await seenAgain(a)
        a.editNote(id, text)
        await settle(a, 1)
        names.push((await underNewName(a, id, text, own.file)).file)
        twoNotes(id, text, second, a)
      }
      assert.deepEqual(names, Array(names.length).fill(names[0]), 'all under one name')
      assert.deepEqual(
        [await inFile(a, own.file), await inFile(a, beside)],
        [own.raw, other],
        'both files stay'
      )
      assert.equal((await a.noteFiles(id)).length, 3)
      await holdsAlone(a, '続き 3', second)
    }))

// The key of this name is in no counts yet: the text itself was only written again here.
test('L6 a text of the other computer was written again, and the text of a clone with equal counts comes under that name: it stays', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '甲')
    await rest(drive, a, b)
    const theirs = await b.fileWith(id, '甲')
    rmSync(b.part(theirs.file))
    await settle(b, 2)
    const own = await b.fileWith(id, '甲')
    assert.notEqual(own.file, theirs.file, 'the case is met')
    const time = new Date(Date.parse(own.savedAt) - 60_000).toISOString()
    const other = noteFileText(savedFrom(own, { savedAt: time, body: bodyOf('乙') }))
    await put(b.part(own.file), other)
    await settle(b, 3)
    assert.equal(await inFile(b, own.file), other, 'byte for byte')
    await underNewName(b, id, '甲', own.file)
    twoNotes(id, '甲', '乙', b)
    await holdsAlone(b, '甲', '乙')
  }))

// The same key that begins at zero, but the text of the clone lies beside it and is the later one.
for (const restart of [false, true])
  test(`L6 a text of the other computer was written again, the text of a clone with equal counts takes its place and is edited, and the note made of the first cannot be written${restart ? ', with a restart' : ''}: the file of the first stays, and the line of edits ends once`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      a.editNote(id, '甲')
      await rest(drive, a, b)
      const theirs = await b.fileWith(id, '甲')
      rmSync(b.part(theirs.file))
      await settle(b, 2)
      const own = await b.fileWith(id, '甲')
      assert.notEqual(own.file, theirs.file, 'the case is met')
      const time = new Date(Date.parse(own.savedAt) + 60_000).toISOString()
      const other = noteFileText(savedFrom(own, { savedAt: time, body: bodyOf('乙') }))
      await put(b.part(theirs.file), other)
      const copy = copyIdOf(own)
      refuseNote(b, copy)
      assert.equal((await b.pass()).waiting, 1, 'the note made of the first text')
      assert.equal(twoNotes(id, '乙', '甲', b), copy)
      if (restart) {
        await b.restart()
        refuseNote(b, copy)
      }
      const names: string[] = []
      const edited = async (text: string, waiting: number) => {
        b.editNote(id, text)
        assert.equal((await b.pass()).waiting, waiting)
        assert.equal(await inFile(b, own.file), own.raw, `${text}: byte for byte`)
        names.push((await underNewName(b, id, text, own.file)).file)
      }
      await edited('乙の続き', 1)
      await edited('乙の続き 2', 1)
      unlock(b)
      await settle(b)
      for (const text of ['乙の続き 3', '乙の続き 4']) {
        await seenAgain(b)
        await edited(text, 0)
      }
      assert.deepEqual(names, Array(names.length).fill(names[0]), 'all under one name')
      assert.equal(await inFile(b, theirs.file), other, 'the file of the clone stays too')
      assert.equal(twoNotes(id, '乙の続き 4', '甲', b), copy)
      await holdsAlone(b, '乙の続き 4', '甲')
    }))

// Here neither text was ever this computer's own: its line stands at less than both of them, as in
// a database copied by hand whose copies went on.
for (const restart of [false, true])
  test(`L6 two texts of clones with equal counts come, both beyond the line of edits here, and the note made of the one under its name cannot be written${restart ? ', with a restart' : ''}: that file stays when the other is edited, and the line ends once`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('題', '初め')
      await a.pass()
      const own = await a.currentFile(id)
      const [key] = Object.keys(own.counts)
      assert.deepEqual(own.counts, { [key]: 1 }, 'the case')
      const [first, last] = ['甲', '乙'].map((text, place) =>
        savedFrom(own, {
          counts: { [key]: 2 },
          savedAt: new Date(Date.parse(own.savedAt) + (place + 1) * 60_000).toISOString(),
          body: bodyOf(text)
        })
      )
      const beside = own.file.replace('.json', ' (conflicted copy).json')
      await put(a.part(own.file), noteFileText(first))
      await put(a.part(beside), noteFileText(last))
      const copy = copyIdOf(first)
      refuseNote(a, copy)
      assert.equal((await a.pass()).waiting, 1, 'the note made of the first text')
      assert.equal(twoNotes(id, '乙', '甲', a), copy)
      if (restart) {
        await a.restart()
        refuseNote(a, copy)
      }
      const names: string[] = []
      const edited = async (text: string, waiting: number) => {
        a.editNote(id, text)
        assert.equal((await a.pass()).waiting, waiting)
        assert.equal(await inFile(a, own.file), noteFileText(first), `${text}: byte for byte`)
        names.push((await underNewName(a, id, text, own.file)).file)
      }
      await edited('乙の続き', 1)
      await edited('乙の続き 2', 1)
      unlock(a)
      await settle(a)
      for (const text of ['乙の続き 3', '乙の続き 4']) {
        await seenAgain(a)
        await edited(text, 0)
      }
      assert.deepEqual(names, Array(names.length).fill(names[0]), 'all under one name')
      assert.equal(await inFile(a, beside), noteFileText(last), 'the other file stays too')
      assert.equal(twoNotes(id, '乙の続き 4', '甲', a), copy)
      await holdsAlone(a, '乙の続き 4', '甲')
    }))

test('L6 an older state of the own text lies under its name: it is replaced, and an older one under another name stays', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    await a.pass()
    const old = await a.currentFile(id)
    a.editNote(id, '二')
    await a.pass()
    const now = await a.currentFile(id)
    const beside = old.file.replace('.json', ' (conflicted copy).json')
    await put(a.part(beside), old.raw)
    for (const edited of [false, true]) {
      await put(a.part(old.file), old.raw)
      if (edited) a.editNote(id, '三')
      const [first] = await settle(a, 2)
      assert.deepEqual([first.notes, first.copies], [[], []])
      const text = edited ? '三' : '二'
      const file = await a.fileWith(id, text)
      assert.equal(file.file, old.file, 'the same name')
      if (!edited) assert.equal(file.raw, now.raw, 'written again as it was')
      assert.equal(await inFile(a, beside), old.raw)
      assert.deepEqual(a.texts(), [text])
    }
    assert.deepEqual(removedNotes(a), [])
  }))

// Between the look at the folder and the renaming something else comes under the own name.
const arrivals = {
  'the text of a clone': (first: FoundNote, now: FoundNote, key: string) =>
    noteFileText(savedFrom(now, { counts: { ...first.counts, [key]: 1 }, body: bodyOf('乙') })),
  'an older state of the text': (first: FoundNote) => first.raw,
  'a covered text that was never read here': (_first: FoundNote, now: FoundNote) =>
    noteFileText(savedFrom(now, { body: bodyOf('読んでいない') })),
  'a cut text': (_first: FoundNote, now: FoundNote) => now.raw.slice(0, 90),
  'a text of a newer format': (_first: FoundNote, now: FoundNote) =>
    noteFileText(savedFrom(now, { format: 99 })),
  nothing: () => null
}
for (const [what, make] of Object.entries(arrivals))
  for (const moment of ['before the call', 'when the new bytes are flushed'] as const)
    test(`L6 the file changes between the look and the replacement, ${moment}: ${what}`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('題', '一')
        await a.pass()
        const first = await a.currentFile(id)
        a.editNote(id, '二')
        await a.pass()
        const now = await a.currentFile(id)
        a.editNote(id, '三')
        const comes = make(first, now, world.newId())
        const target = a.part(now.file)
        let met = 0
        a.at = ({ when, what: call, file }) => {
          const here =
            moment === 'before the call'
              ? when === 'before' && call === 'replace' && file === a.place(now.file)
              : when === 'step' && call === 'flushed'
          if (!here || met) return
          met++
          if (comes === null) rmSync(target)
          else writeFileSync(target, comes)
        }
        const { waiting } = await a.pass()
        unlock(a)
        assert.equal(met, 1, 'the case is met')
        const lies = async () => inFile(a, now.file).catch(() => null)
        if (what === 'a text of a newer format') {
          for (let time = 0; time < 2; time++) {
            assert.equal((await a.pass({ full: !time })).waiting, 1, 'the change waits')
            assert.equal(await lies(), comes)
            assert.equal((await a.noteFiles(id)).length, 1, 'nothing of this note is written')
          }
          assert.deepEqual(a.texts(), ['三'])
          return
        }
        if (what !== 'nothing' && what !== 'an older state of the text') {
          assert.equal(waiting, 1, 'nothing was written over it: it is read first')
          assert.equal(await lies(), comes)
        }
        await settle(a)
        const stays = what === 'the text of a clone' || what === 'a cut text'
        if (stays) {
          assert.equal(await lies(), comes, 'and it stays')
          await underNewName(a, id, '三', now.file)
        } else assert.equal((await a.fileWith(id, '三')).file, now.file)
        const texts = what === 'the text of a clone' ? ['三', '乙'] : ['三']
        await holdsAlone(a, ...texts)
      }))

test('L6 a text that lies whole under any name of its note is not written again, and no file goes because it lies twice', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    b.editNote(id, '続き')
    await b.pass()
    const theirs = await b.fileWith(id, '続き')
    const strange = theirs.file.replace('.json', ' (1).json')
    await put(a.part(strange), theirs.raw)
    a.forget()
    for (const full of [false, true]) assert.equal((await a.pass({ full })).waiting, 0)
    assert.deepEqual([a.texts(), a.changed()], [['続き'], []], 'taken over, and nothing written')
    await rest(drive, a, b)
    assert.deepEqual(
      (await a.noteFiles(id)).filter(({ raw }) => raw === theirs.raw).map(({ file }) => file),
      [strange, theirs.file].sort(),
      'both stay'
    )
    a.editNote(id, 'その続き')
    await rest(drive, a, b)
    for (const file of [strange, theirs.file])
      assert.equal(await inFile(a, file), theirs.raw, 'also when the note goes on')
    assert.deepEqual([removedNotes(a), removedNotes(b)], [[], []])
    sameEverywhere(a, b)
    await holdsAlone(b, 'その続き')
  }))
