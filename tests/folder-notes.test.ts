import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, truncateSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import {
  atEveryEnd,
  bodyOf,
  copyIdOf,
  Drive,
  folderHoldsAll,
  isNoteFile,
  lineText,
  lockReading,
  lockWriting,
  nameOfCounts,
  noteFileText,
  put,
  rebuilt,
  refuseWriting,
  rest,
  sameEverywhere,
  savedFrom,
  settle,
  standing,
  twoNotes,
  unlock,
  withWorld,
  type Computer,
  type World
} from './folder-support'

// One folder (0136), package 1a, T3: no text of a note is lost or passed over unseen.

// One note on two computers that both know its first text.
async function shared(world: World, more: readonly unknown[] = []) {
  const { a, b, drive } = await world.pair((a) => void a.createNote('題', '初め', more))
  return { a, b, drive, id: a.notes()[0].id }
}

for (const later of ['A', 'B'] as const)
  test(`T3 an older version continued on the other computer: both texts stay (${later} saved last)`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      const [first, last] = later === 'B' ? [a, b] : [b, a]
      first.editNote(id, '先に書いた')
      last.editNote(id, '後に書いた')
      await a.pass()
      await b.pass()
      const ofFirst = await first.currentFile(id)
      const ofLast = await last.currentFile(id)
      await drive.deliver()
      const report = await a.pass()
      const copy = twoNotes(id, '後に書いた', '先に書いた', a)
      assert.deepEqual(report.copies, [{ noteId: id, copyId: copy }], 'the page can name both')
      assert.ok(report.notes.includes(copy), 'an open page is told of the new note')
      if (later === 'B') assert.ok(report.notes.includes(id), 'and of the text that changed')
      const { conflicts } = a.noteNow(id)
      assert.deepEqual(
        conflicts.map(({ noteId, copyId }) => ({ noteId, copyId })),
        [{ noteId: id, copyId: copy }],
        'logged as today'
      )
      await rest(drive, a, b)
      assert.equal(twoNotes(id, '後に書いた', '先に書いた', a, b), copy)
      sameEverywhere(a, b)

      const stays = await a.currentFile(id)
      assert.equal(stays.raw, ofLast.raw, 'the text that stays is unchanged, its counts too')
      const other = await a.currentFile(copy)
      assert.equal(copy, copyIdOf(ofFirst), 'the id is made of the old id, the counts and the text')
      assert.equal(
        other.raw,
        noteFileText({ ...ofFirst, id: copy, from: id }),
        'only the id is new, and it says where it came from'
      )
      for (const computer of [a, b])
        assert.equal(
          (await computer.fileWith(id, '先に書いた')).raw,
          ofFirst.raw,
          `${computer.name}: the file of the text set aside stays`
        )
      // From then on it is a note like any other.
      b.editNote(copy, '続き')
      a.trashNote(id)
      await rest(drive, a, b)
      sameEverywhere(a, b)
      assert.deepEqual([a.texts(false), a.texts(true)], [['続き'], ['後に書いた']])
      await folderHoldsAll(a, 'fresh')
    }))

test('T3 many versions between are missed: the newer one is simply taken over', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    for (let version = 1; version <= 10; version++) {
      a.editNote(id, `版 ${version}`)
      await a.pass()
    }
    a.renameNote(id, '新しい題')
    await a.pass()
    await drive.deliver()
    const report = await b.pass()
    assert.deepEqual([report.notes, report.copies], [[id], []])
    assert.deepEqual(b.notes(), a.notes())
    b.editNote(id, '続き')
    await rest(drive, a, b)
    assert.deepEqual(a.texts(), ['続き'], 'and it goes on from there, without a copy')
    sameEverywhere(a, b)
  }))

test('T3 the drive puts an older version back: it changes nothing and goes again', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '一')
    await a.pass()
    const old = await a.currentFile(id)
    a.editNote(id, '二')
    await a.pass()
    a.editNote(id, '三')
    await a.pass()
    const shown = a.look()
    const newest = await a.currentFile(id)
    for (const other of ['is there too', 'is gone']) {
      if (other === 'is gone') await rm(a.part(`notes/${id}`), { recursive: true })
      else await put(a.part(`notes/${id}/${nameOfCounts(old.counts)}`), old.raw)
      await put(a.part(old.file), old.raw)
      const report = await a.pass()
      assert.deepEqual([report.notes, report.copies, report.waiting], [[], [], 0])
      const now = await a.currentFile(id)
      assert.equal(now.raw, newest.raw, `the newest is written again as it was; the other ${other}`)
      assert.equal(now.file, old.file, 'in the place of the older one')
      assert.deepEqual(a.look(), shown)
    }
  }))

for (const later of ['the text that waits', 'the text that came'] as const)
  for (const restart of [false, true])
    test(`T3 a text not written yet when another version arrives: two notes at once, though nothing can be written; later ${later}${restart ? ', with a restart' : ''}`, () =>
      withWorld(async (world) => {
        const { a, b, drive, id } = await shared(world)
        lockWriting(a, 'EBUSY')
        if (later === 'the text that came') a.editNote(id, '待っている')
        b.editNote(id, '届いた')
        b.editNote(id, '届いた 2')
        if (later === 'the text that waits') a.editNote(id, '待っている')
        await b.pass()
        await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
        const [stays, other] =
          later === 'the text that waits' ? ['待っている', '届いた 2'] : ['届いた 2', '待っている']
        // What came lies in the folder already; the others have no file yet.
        const waiting = later === 'the text that waits' ? 2 : 1
        const report = await a.pass()
        const copy = twoNotes(id, stays, other, a)
        assert.deepEqual(report.copies, [{ noteId: id, copyId: copy }])
        assert.equal(report.waiting, waiting)
        if (restart) {
          await a.restart()
          lockWriting(a, 'EBUSY')
        }
        const again = await a.pass()
        assert.deepEqual([again.notes, again.copies, again.waiting], [[], [], waiting], 'once')
        assert.equal(twoNotes(id, stays, other, a), copy)
        unlock(a)
        assert.equal((await a.pass()).waiting, 0)
        await rest(drive, a, b)
        assert.equal(twoNotes(id, stays, other, a, b), copy)
        sameEverywhere(a, b)
        await folderHoldsAll(b, 'fresh')
      }))

test('T3 the program ends at each step of making two notes: both texts are always there', async () => {
  const points = await atEveryEnd(async (world, end) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '先に書いた')
    await a.pass()
    b.editNote(id, '後に書いた')
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    a.endAt(end)
    const ended = await a.passToTheEnd()
    if (ended) {
      const { notes, brokenNotes } = await a.content()
      assert.deepEqual(brokenNotes, [])
      for (const text of ['先に書いた', '後に書いた'])
        assert.ok(
          notes.some((file) => file.body === bodyOf(text)),
          `the folder alone still holds: ${text}`
        )
      await a.restart()
      await a.pass()
    }
    twoNotes(id, '後に書いた', '先に書いた', a)
    await rest(drive, a, b)
    twoNotes(id, '後に書いた', '先に書いた', a, b)
    sameEverywhere(a, b)
    await folderHoldsAll(a, 'fresh')
    return ended
  })
  assert.ok(points >= 12, `the disk was reached (${points} points)`)
})

// The database takes so many transactions and then none, as if the program ended there.
function endsAfter(computer: Computer, transactions: number) {
  let count = 0
  let over = false
  Object.defineProperty(computer, 'refuse', {
    configurable: true,
    get: () => !over && ++count > transactions,
    set: () => (over = true)
  })
  return () => count > transactions
}
test('T3 the program ends after each transaction of making two notes and nothing can be written: both texts are there', async () => {
  let ended = true
  let points = 0
  while (ended) {
    points++
    await withWorld(async (world) => {
      const { a, b, id } = await shared(world)
      a.editNote(id, '先に書いた')
      b.editNote(id, '後に書いた')
      await b.pass()
      const theirs = await b.fileWith(id, '後に書いた')
      await put(a.part(theirs.file), theirs.raw)
      lockWriting(a)
      const stopped = endsAfter(a, points)
      await a.folder.pass().catch(() => undefined)
      ended = stopped()
      await a.restart()
      await a.pass()
      twoNotes(id, '後に書いた', '先に書いた', a)
    })
  }
  assert.ok(points >= 8, `the database was reached (${points} points)`)
})

test('T3 T4 two notes are made of one while another file cannot be opened: the new note is written all the same', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    const other = a.createNote('他', '他の本文')
    await rest(drive, a, b)
    a.editNote(id, '先に書いた')
    b.editNote(id, '後に書いた')
    await a.pass()
    await b.pass()
    const theirs = await b.fileWith(id, '後に書いた')
    await put(a.part(theirs.file), theirs.raw)
    const locked = await a.currentFile(other)
    lockReading(a, (file) => file.endsWith(locked.file))
    const { copies, skipped, waiting } = await a.pass({ full: true })
    assert.ok(
      skipped.some(({ reason }) => reason === 'unopened'),
      'the look at the folder is not complete'
    )
    assert.equal(copies.length, 1)
    assert.equal((await a.currentFile(copies[0].copyId)).body, bodyOf('先に書いた'))
    assert.equal(waiting, 0)
  }))

test('T1 T3 a text was read, the drive takes it back and the program ends before the pass is through: it is kept', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    // Its line lies in a file that is read after all notes.
    a.saveWord('桜')
    await a.pass()
    b.editNote(id, '来た本文')
    await b.pass()
    const theirs = await b.fileWith(id, '来た本文')
    await put(a.part(theirs.file), theirs.raw)
    let read = false
    a.at = ({ when, what, file }) => {
      if (what !== 'read') return
      // The next file is asked for: what was read before it is committed by now.
      if (when === 'before' && read) a.refuse = true
      if (file.endsWith(theirs.file)) read = true
    }
    await a.folder.pass({ full: true }).catch(() => undefined)
    assert.ok(a.refused > 0, 'the case is met')
    rmSync(a.part(theirs.file))
    await a.restart()
    await a.pass()
    assert.deepEqual(a.texts(), ['来た本文'])
    await folderHoldsAll(a, 'fresh')
  }))

test('T3 the second note cannot be written: the file that holds its text stays until it can', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '先に書いた')
    await a.pass()
    b.editNote(id, '後に書いた')
    await b.pass()
    await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
    refuseWriting(a, (file) => isNoteFile(file) && !file.includes(id))
    for (let time = 0; time < 2; time++) {
      assert.equal((await a.pass()).waiting, 1)
      const { notes } = await a.content()
      for (const text of ['先に書いた', '後に書いた'])
        assert.ok(
          notes.some(({ body }) => body === bodyOf(text)),
          `the folder still holds: ${text}`
        )
    }
    unlock(a)
    assert.equal((await a.pass()).waiting, 0)
    await rest(drive, a, b)
    twoNotes(id, '後に書いた', '先に書いた', a, b)
    await folderHoldsAll(a, 'fresh')
  }))

test('T3 one computer settles while the other goes on with its own text: nothing is lost or made twice', () =>
  withWorld(async (world) => {
    for (const goesOn of ['the text that stays', 'the text that became a note'] as const) {
      const { a, b, drive, id } = await (async () => {
        const one = await world.computer(`A ${goesOn}`)
        const note = one.createNote('題', '初め')
        await one.pass()
        const two = await world.join(one, `B ${goesOn}`)
        await two.pass()
        const between = new Drive(one.root, two.root)
        await rest(between, one, two)
        return { a: one, b: two, drive: between, id: note }
      })()
      const [settles, continues] = [a, b]
      if (goesOn === 'the text that stays') {
        settles.editNote(id, '先に書いた')
        continues.editNote(id, '後に書いた')
      } else {
        continues.editNote(id, '先に書いた')
        settles.editNote(id, '後に書いた')
      }
      await a.pass()
      await b.pass()
      await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
      await settles.pass()
      twoNotes(id, '後に書いた', '先に書いた', settles)
      continues.editNote(id, '続きを書いた')
      await continues.pass()
      await rest(drive, a, b)
      sameEverywhere(a, b)
      const texts = a.texts()
      if (goesOn === 'the text that stays')
        assert.deepEqual(texts, ['先に書いた', '続きを書いた'].sort(), 'no needless copy')
      else
        assert.deepEqual(
          texts,
          ['先に書いた', '後に書いた', '続きを書いた'].sort(),
          'the note made of the text before stays beside its continuation'
        )
      await folderHoldsAll(b, `fresh ${goesOn}`)
    }
  }))

test('T3 both computers settle the same pair by themselves: the same notes and the same texts in the folder', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    a.editNote(id, '先に書いた')
    b.editNote(id, '後に書いた')
    await a.pass()
    await b.pass()
    const [ofA, ofB] = [await a.currentFile(id), await b.currentFile(id)]
    await put(a.part(ofB.file), ofB.raw)
    await put(b.part(ofA.file), ofA.raw)
    const [first, second] = [await a.pass(), await b.pass()]
    assert.deepEqual(first.copies, second.copies, 'the same copy on both')
    twoNotes(id, '後に書いた', '先に書いた', a, b)
    // Each under names of its own.
    const texts = async (computer: Computer) =>
      standing(await computer.content())
        .map(({ raw }) => raw)
        .sort()
    assert.deepEqual(await texts(a), await texts(b), 'byte for byte')
    const drive = new Drive(a.root, b.root)
    await rest(drive, a, b)
    const fresh = await rebuilt(b, 'fresh')
    twoNotes(id, '後に書いた', '先に書いた', a, b, fresh)
    assert.deepEqual(fresh.look(), a.look())
  }))

test('T3 at the same time saved: both computers choose the same text', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '甲')
    b.skew = -1000
    b.editNote(id, '乙')
    await a.pass()
    await b.pass()
    const ofA = await a.currentFile(id)
    const ofB = await b.currentFile(id)
    assert.equal(ofA.savedAt, ofB.savedAt, 'the case is met')
    const [stays, other] = ofA.revision > ofB.revision ? ['甲', '乙'] : ['乙', '甲']
    for (const [from, to] of [
      [ofA, b],
      [ofB, a]
    ] as const)
      await put(to.part(from.file), from.raw)
    await a.pass()
    await b.pass()
    twoNotes(id, stays, other, a, b)
    await rest(drive, a, b)
    twoNotes(id, stays, other, a, b)
    sameEverywhere(a, b)
  }))

test('T3 equal in time: the greater revision stays, and with equal ones the same text in every order', () =>
  withWorld(async (world) => {
    const { a, id } = await shared(world)
    const base = await a.currentFile(id)
    const file = (revision: string, body: string) => {
      const counts = { ...base.counts, [world.newId()]: 1 }
      const text = noteFileText(
        savedFrom(base, { counts, savedAt: world.iso(5000), revision, body: bodyOf(body) })
      )
      return { name: nameOfCounts(counts), text }
    }
    const [less, greater] = [world.newId(), world.newId()].sort()
    // Of each pair the text that must stay; null: only the same one in both orders.
    for (const [ofFirst, ofSecond, stays] of [
      [less, greater, '乙'],
      [greater, less, '甲'],
      [less, less, null]
    ] as const) {
      const files = [file(ofFirst, '甲'), file(ofSecond, '乙')]
      const found: Computer[] = []
      for (const order of [files, [...files].reverse()]) {
        const computer = await world.join(a, `${ofFirst} ${ofSecond} ${found.length}`)
        await computer.pass()
        for (const { name, text } of order) {
          await put(computer.part(`notes/${id}/${name}`), text)
          await computer.pass()
        }
        assert.deepEqual(computer.texts(), ['乙', '甲'].sort())
        if (stays) twoNotes(id, stays, stays === '甲' ? '乙' : '甲', computer)
        found.push(computer)
      }
      sameEverywhere(...found)
    }
  }))

test('T3 the same content on both sides makes no copy, and both write the same text', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    a.editNote(id, '同じ本文')
    b.editNote(id, '途中')
    b.editNote(id, '同じ本文')
    await a.pass()
    await b.pass()
    const ofA = await a.currentFile(id)
    const ofB = await b.currentFile(id)
    await put(b.part(ofA.file), ofA.raw)
    await put(a.part(ofB.file), ofB.raw)
    for (const computer of [a, b]) {
      const report = await computer.pass()
      assert.deepEqual(report.copies, [], `${computer.name}: one text is one note`)
    }
    const joined = await a.currentFile(id)
    assert.equal((await b.currentFile(id)).raw, joined.raw, 'the same text on both')
    assert.equal(
      joined.raw,
      noteFileText({ ...ofB, counts: { ...ofB.counts, ...ofA.counts } }),
      'the later one with the counts of both, none raised'
    )
    assert.deepEqual(a.texts(), ['同じ本文'])
    sameEverywhere(a, b)
  }))

test('T3 equal counts with different texts: both are kept, told, and reach the folder', () =>
  withWorld(async (world) => {
    for (const damagedLater of [true, false]) {
      const a = await world.computer(`A ${damagedLater}`)
      const id = a.createNote('題', '自分の本文')
      await a.pass()
      const own = await a.currentFile(id)
      // A file of the same counts under the same name, but another text: what a database
      // copied by hand would write.
      const time = new Date(Date.parse(own.savedAt) + (damagedLater ? 60_000 : -60_000))
      const other = noteFileText(
        savedFrom(own, { savedAt: time.toISOString(), body: bodyOf('別の本文') })
      )
      await put(a.part(own.file), other)
      const reports = await settle(a, 3)
      const copies = reports.flatMap((report) => report.copies)
      const [stays, second] = damagedLater ? ['別の本文', '自分の本文'] : ['自分の本文', '別の本文']
      const copy = twoNotes(id, stays, second, a)
      assert.deepEqual(copies, [{ noteId: id, copyId: copy }], 'it is reported, once')
      const file = await a.currentFile(id)
      assert.equal(file.body, bodyOf(stays), 'the text that stays is in the folder')
      assert.deepEqual(file.counts, own.counts, 'with the counts it had')
      assert.equal((await a.currentFile(copy)).body, bodyOf(second), 'and so is the other')
      assert.equal(await readFile(a.part(own.file), 'utf8'), other, 'what came is untouched')
      await folderHoldsAll(a, `fresh ${damagedLater}`)
      // An edit of the text that stayed begins a new line, under a name of its own.
      a.editNote(id, '続き')
      assert.equal((await a.pass()).waiting, 0)
      const next = await a.fileWith(id, '続き')
      const { ...left } = next.counts as Record<string, number>
      for (const [key, count] of Object.entries(own.counts)) {
        assert.equal(left[key], count, 'the counts of the text it goes on from')
        delete left[key]
      }
      assert.deepEqual(Object.values(left), [1], 'and a new key')
      assert.notEqual(next.file, own.file)
      assert.equal(twoNotes(id, '続き', second, a), copy)
      await folderHoldsAll(a, `fresh again ${damagedLater}`)
    }
  }))

test('T3 a third text with the counts of a text that is a note of its own already: it is kept too', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '先に書いた')
    await a.pass()
    const first = await a.currentFile(id)
    b.editNote(id, '後に書いた')
    await rest(drive, a, b)
    twoNotes(id, '後に書いた', '先に書いた', a, b)
    // Equal counts speak for the same title and body only.
    await put(a.part(first.file), noteFileText(savedFrom(first, { body: bodyOf('三つ目の本文') })))
    await settle(a)
    await a.pass()
    const wanted = ['先に書いた', '後に書いた', '三つ目の本文'].sort()
    assert.deepEqual(a.texts(), wanted, 'the place of the third text was not taken by the copy')
    assert.deepEqual(
      standing(await a.content())
        .map(({ body }) => body)
        .sort(),
      wanted.map((text) => bodyOf(text)).sort()
    )
    await rest(drive, a, b)
    assert.deepEqual(b.texts(), wanted)
    sameEverywhere(a, b)
  }))

// Rule 7: beside another text with equal counts only its own exact copy accounts for a text. The
// note made of the original goes on and then covers these counts, but it never held the third
// text, which is what a database copied by hand writes under the name of this one.
for (const original of ['a file under another name', 'the text of the note here'] as const)
  for (const then of ['stays', 'is deleted for good'] as const)
    test(`T3 T5 a third text with equal counts comes when the note made of the original was edited on; the original is ${original}, that note ${then}: the third text is told, and its file stays`, () =>
      withWorld(async (world) => {
        const { a, b, drive, id } = await shared(world)
        a.editNote(id, '先に書いた')
        await a.pass()
        const first = await a.currentFile(id)
        b.editNote(id, '後に書いた')
        const both = original === 'a file under another name'
        if (both) await rest(drive, a, b)
        else {
          await b.pass()
          await drive.deliver((changes) => changes.filter(({ to }) => to === 'b'))
          await b.pass()
        }
        const copy = copyIdOf(first)
        const editor = both ? a : b
        editor.editNote(copy, '続き')
        await editor.pass()
        if (both)
          await put(a.part(first.file.replace('.json', ' (conflicted copy).json')), first.raw)
        else {
          const next = await b.fileWith(copy, '続き')
          await put(a.part(next.file), next.raw)
        }
        const third = savedFrom(first, { body: bodyOf('三つ目の本文') })
        await put(a.part(first.file), noteFileText(third))
        const [{ skipped }] = await settle(a)
        const wanted = [...(both ? ['後に書いた'] : []), '三つ目の本文']
        assert.ok(
          skipped.some(({ file, reason }) => reason === 'damaged' && file.endsWith(first.name)),
          'equal counts with different texts are told'
        )
        if (then === 'stays') {
          wanted.push('続き')
          assert.ok(
            a.texts().includes('三つ目の本文'),
            `the edited note does not stand for the third text: ${a.texts().join(', ')}`
          )
          if (both) assert.equal((await a.currentFile(copyIdOf(third))).body, third.body)
        } else a.purgeNote(copy)
        await settle(a)
        await a.pass({ full: true })
        const lies = await readFile(a.part(first.file), 'utf8').catch(() => 'removed')
        assert.equal(lies, noteFileText(third), 'the deletion of the edited note does not cover it')
        // Where the original left the note for its copy, only the file still shows the third text:
        // the accepted limit of a cloned database.
        if (both) assert.deepEqual(a.texts(), wanted.sort())
      }))

// The other way round: the note made of the one text goes on and covers the counts of the other,
// which it never held. That stays so when no file tells of the two texts any more.
for (const stays of ['the own text', 'the text of the clone'] as const)
  for (const then of ['is edited', 'is edited and deleted for good'] as const)
    test(`T3 T5 of two texts with equal counts ${stays} stays, the note made of the other ${then}, and the file of the other goes: the note is still shown`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('題', '甲')
        await a.pass()
        const own = await a.currentFile(id)
        const time = Date.parse(own.savedAt) + (stays === 'the own text' ? -60_000 : 60_000)
        const clone = savedFrom(own, {
          savedAt: new Date(time).toISOString(),
          body: bodyOf('乙')
        })
        const beside = own.file.replace('.json', ' (conflicted copy).json')
        await put(a.part(beside), noteFileText(clone))
        await settle(a)
        const [text, other] = stays === 'the own text' ? ['甲', '乙'] : ['乙', '甲']
        const copy = twoNotes(id, text, other, a)
        a.editNote(copy, `${other}の続き`)
        await settle(a)
        if (then !== 'is edited') a.purgeNote(copy)
        await settle(a)
        const wanted = [text, ...(then === 'is edited' ? [`${other}の続き`] : [])].sort()
        assert.deepEqual(a.texts(), wanted, 'before the file goes')
        await rm(a.part(stays === 'the own text' ? beside : own.file))
        for (const when of ['a full pass', 'after a restart', 'a full pass again']) {
          if (when === 'after a restart') await a.restart()
          const report = await a.pass({ full: when !== 'after a restart' })
          assert.deepEqual(a.texts(), wanted, `${when}: the note is still there with its text`)
          assert.deepEqual([report.waiting, report.notes, report.copies], [0, [], []], when)
          await a.fileWith(id, text)
        }
        a.editNote(id, '先へ')
        await settle(a)
        assert.deepEqual(a.texts(), ['先へ', ...wanted.filter((one) => one !== text)].sort())
        await folderHoldsAll(a, 'fresh')
      }))

test('T3 T4 a note file cut short is never written over: the whole text is written beside it', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '本文')
    await a.pass()
    const { raw } = await a.currentFile(id)
    const shown = a.look()
    const bytes = Buffer.from(raw)
    // Every place near the end, and one in eleven before it.
    for (let length = 0; length < bytes.length; length += bytes.length - length > 30 ? 11 : 1) {
      const what = `cut after ${length} bytes`
      const own = await a.currentFile(id)
      const damaged = bytes.subarray(0, length)
      await rm(a.part(`notes/${id}`), { recursive: true })
      await put(a.part(own.file), damaged)
      const reports = await settle(a, 3)
      assert.ok(
        reports.every(({ copies, notes }) => !copies.length && !notes.length),
        what
      )
      assert.ok(
        reports[0].skipped.some(
          ({ file, reason }) => reason === 'damaged' && file.endsWith(own.name)
        ),
        `${what}: it is told`
      )
      assert.equal(
        (await readFile(a.part(own.file))).compare(damaged),
        0,
        `${what}: the damaged bytes are as they were`
      )
      const beside = await a.noteFiles(id)
      assert.deepEqual(
        beside.map((file) => file.raw),
        [raw],
        `${what}: the text lies whole beside them, once`
      )
      assert.notEqual(beside[0].name, own.name)
      a.forget()
      assert.equal((await a.pass()).waiting, 0)
      assert.deepEqual(a.changed(), [], `${what}: and then it is quiet`)
    }
    assert.deepEqual(a.look(), shown)
    // The damage stays when the text goes on.
    const damaged = (await a.content()).brokenNotes
    assert.equal(damaged.length, 1)
    const was = await readFile(a.part(damaged[0]))
    a.editNote(id, '続き')
    await a.pass()
    assert.equal((await a.currentFile(id)).body, bodyOf('続き'))
    assert.equal((await readFile(a.part(damaged[0]))).compare(was), 0)
    await folderHoldsAll(a, 'fresh')
  }))

// U+FFFD is what a broken byte becomes when it is read as text, and it may stand in a note itself.
test('T3 T4 a note file broken where it then reads like its text is never written over: the text is written beside it', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '本\ufffd文')
    await a.pass()
    const own = await a.currentFile(id)
    const whole = Buffer.from(own.raw)
    const sign = Buffer.from('\ufffd')
    const at = whole.indexOf(sign)
    assert.ok(at > 0, 'the case is met: the file holds the character')
    const damaged = Buffer.concat([
      whole.subarray(0, at),
      Buffer.from([0xff]),
      whole.subarray(at + sign.length)
    ])
    assert.equal(damaged.toString(), own.raw, 'the case is met: it reads the same')
    await put(a.part(own.file), damaged)
    await settle(a, 3)
    assert.equal(
      (await readFile(a.part(own.file))).compare(damaged),
      0,
      'the damaged bytes are as they were'
    )
    const beside = await a.noteFiles(id)
    assert.deepEqual(
      beside.map((file) => file.raw),
      [own.raw],
      'the text lies whole beside them, once'
    )
    assert.notEqual(beside[0].name, own.name)
    a.editNote(id, '続き')
    await settle(a, 3)
    assert.equal((await a.currentFile(id)).body, bodyOf('続き'))
    assert.equal((await readFile(a.part(own.file))).compare(damaged), 0, 'and after an edit')
    await folderHoldsAll(a, 'fresh')
  }))

test('T3 T4 the damaged file becomes whole again: nothing is made twice, and both files stay', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '本文')
    await a.pass()
    const whole = await a.currentFile(id)
    await put(a.part(whole.file), whole.raw.slice(0, 50))
    await settle(a, 3)
    const beside = await a.currentFile(id)
    assert.notEqual(beside.file, whole.file, 'the case is met')
    await put(a.part(whole.file), whole.raw)
    a.forget()
    for (const full of [false, true]) {
      const report = await a.pass({ full })
      assert.deepEqual([report.waiting, report.notes, report.copies], [0, [], []])
    }
    assert.deepEqual(a.changed(), [], 'nothing is written and nothing goes')
    assert.deepEqual(
      (await a.noteFiles(id)).map(({ file, raw }) => [file, raw]),
      [whole.file, beside.file].sort().map((file) => [file, whole.raw])
    )
    await folderHoldsAll(a, 'fresh')
  }))

for (const what of ['a new note', 'a changed note', 'the note made of a second text'] as const)
  for (const moment of ['as soon as it has its name', 'after it was written'] as const)
    test(`T4 the drive cuts the file short nine times in a row, ${moment}; then writing works: ${what}`, () =>
      withWorld(async (world) => {
        const { a, b, drive, id } = await shared(world)
        const text = '書いた本文'
        let note = id
        if (what === 'a new note') note = a.createNote('新しい', text)
        else a.editNote(id, text)
        if (what === 'the note made of a second text') {
          // Its own text is written; only the note made of the other one meets the fault.
          await a.pass()
          b.editNote(id, '後の本文')
          await b.pass()
          await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
          note = copyIdOf(await a.fileWith(id, text))
        }
        const broken = async () => (await a.content()).brokenNotes
        const sizes: number[] = []
        const cut = (file: string) => {
          sizes.push(20 + sizes.length * 9)
          truncateSync(file, sizes.at(-1))
        }
        let target = ''
        const strike = () => {
          a.at = ({ when, what: call, file }) => {
            if (when === 'before' && call === 'replace')
              target = file.includes(`/notes/${note}/`) ? `${a.root}/${file}` : ''
            const now = when === 'step' && call === 'renamed' && target
            if (now && moment === 'as soon as it has its name' && sizes.length < 9) cut(target)
          }
        }
        strike()
        for (let passes = 0; (await broken()).length < 9; passes++) {
          assert.ok(passes < 30, `nine files were written: ${(await broken()).length}`)
          const before = (await broken()).length
          const { waiting } = await a.pass()
          assert.ok((await broken()).length <= before + 1, 'at most one new name in a pass')
          assert.ok(a.texts().includes(text))
          if (moment === 'as soon as it has its name') assert.equal(waiting, 1, 'it still waits')
          else if (!waiting) cut(a.part((await a.currentFile(note)).file))
          if (passes === 5) {
            await a.restart()
            strike()
          }
        }
        unlock(a)
        const damaged = await broken()
        const bytes = async () =>
          Promise.all(damaged.map(async (file) => (await readFile(a.part(file))).toString('hex')))
        const before = await bytes()
        await settle(a, 3)
        assert.deepEqual(await bytes(), before, 'the damaged bytes are as they were')
        assert.deepEqual(await broken(), damaged, 'and none is new')
        const whole = (await a.noteFiles(note)).filter(({ body }) => body === bodyOf(text))
        assert.equal(whole.length, 1, 'the text lies whole beside them, once')
        await folderHoldsAll(a, 'fresh')
        const fresh = await rebuilt(a, 'fresh-2')
        assert.ok(fresh.texts().includes(text), 'a database built from the folder has the text')
        a.forget()
        await a.pass()
        assert.deepEqual(a.changed(), [], 'and then it is quiet')
        await rest(drive, a, b)
        sameEverywhere(a, b)
      }))

test('T3 the file was cut and the database is lost: the file stays, is told, and counts when it is whole', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '本文')
    a.createNote('他', '他の本文')
    await a.pass()
    const whole = await a.currentFile(id)
    const cut = Buffer.from(whole.raw).subarray(0, whole.raw.length - 30)
    await put(a.part(whole.file), cut)
    const fresh = await world.join(a, 'fresh')
    const report = await fresh.pass()
    assert.deepEqual(fresh.texts(), ['他の本文'], 'the others are there')
    assert.deepEqual(
      report.skipped.map(({ file, reason }) => [file.endsWith(whole.name), reason]),
      [[true, 'damaged']]
    )
    assert.equal((await readFile(fresh.part(whole.file))).compare(cut), 0, 'what is left stays')
    await put(fresh.part(whole.file), whole.raw)
    await fresh.pass()
    assert.deepEqual(fresh.texts(), ['他の本文', '本文'].sort())
  }))

for (const moment of ['before the call', 'when the new bytes are flushed'] as const)
  test(`T3 another text comes from the drive between looking and writing, ${moment}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      b.editNote(id, '別に書いた')
      await b.pass()
      a.editNote(id, '自分で書いた')
      const theirs = await b.fileWith(id, '別に書いた')
      let came = 0
      a.at = ({ when, what }) => {
        const now =
          moment === 'before the call'
            ? when === 'before' && what === 'replace'
            : when === 'step' && what === 'flushed'
        if (!now || came) return
        came++
        writeFileSync(a.part(theirs.file), theirs.raw)
      }
      await a.pass()
      unlock(a)
      assert.equal(came, 1, 'the case is met')
      assert.equal((await a.fileWith(id, '別に書いた')).raw, theirs.raw)
      await rest(drive, a, b)
      twoNotes(id, '自分で書いた', '別に書いた', a, b)
      sameEverywhere(a, b)
      await folderHoldsAll(a, 'fresh')
    }))

test('T3 a version under a name the drive gave it is read like any other', () =>
  withWorld(async (world) => {
    const { a, b, id } = await shared(world)
    b.editNote(id, '別の名前で届いた')
    await b.pass()
    const file = await b.fileWith(id, '別の名前で届いた')
    const strange = `notes/${id}/${nameOfCounts({ x: 1 }).replace('.json', ' (1).json')}`
    await put(a.part(strange), file.raw)
    await a.pass()
    assert.deepEqual(a.texts(), ['別の名前で届いた'])
    await a.pass()
    const held = [...(await a.tree()).values()].map(({ bytes }) => bytes.toString('utf8'))
    assert.ok(held.includes(file.raw), 'and stays in the folder')
    a.editNote(id, '続き')
    await a.pass()
    assert.equal((await a.currentFile(id)).body, bodyOf('続き'))
    assert.equal(await readFile(a.part(strange), 'utf8'), file.raw, 'also when it is behind')
  }))

test('T3 the title and the body changed apart are two texts, and none is lost', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.renameNote(id, '題 A')
    b.editNote(id, '本文 B')
    await rest(drive, a, b)
    sameEverywhere(a, b)
    const found = a.notes().map(({ title, text }) => `${title}/${text}`)
    assert.deepEqual(found.sort(), ['題 A/初め', '題/本文 B'].sort())
  }))

// --- what a pass must look at again ------------------------------------------------

test('T3 an older file of a text that became a note of its own stays when it comes back', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    b.editNote(id, '乙の前')
    await b.pass()
    const before = await b.fileWith(id, '乙の前')
    b.editNote(id, '乙')
    await b.pass()
    a.editNote(id, '甲')
    await rest(drive, a, b)
    twoNotes(id, '甲', '乙', a, b)
    await put(a.part(before.file), before.raw)
    a.forget()
    for (let time = 0; time < 2; time++) {
      assert.deepEqual((await a.pass({ full: true })).copies, [])
      assert.equal(await readFile(a.part(before.file), 'utf8'), before.raw)
    }
    assert.deepEqual(a.changed(), [], 'the name is the one of the other computer')
  }))

// Another text came for a note while the own one waits; the own one is the later. The note
// itself and the note made of the other text both have to be written here.
async function bothDue(world: World) {
  const a = await world.computer('A')
  const id = a.createNote('題', '初め')
  const other = a.createNote('他', '他の本文')
  await a.pass()
  const base = await a.currentFile(id)
  const counts = { ...base.counts, [world.newId()]: 1 }
  const theirs = savedFrom(base, { counts, savedAt: world.iso(500), body: bodyOf('別の本文') })
  const name = `notes/${id}/${nameOfCounts(counts)}`
  const second = noteFileText(theirs)
  await put(a.part(name), second)
  a.editNote(id, '自分の本文')
  return { a, id, copy: copyIdOf(theirs), other, name, second }
}
const refusing = (computer: Computer, ...ids: string[]) =>
  refuseWriting(computer, (file) => ids.some((id) => file.includes(`/notes/${id}/`)))

test('T3 the file of a text that was set aside stays, though the version here has greater counts', () =>
  withWorld(async (world) => {
    // A database copied by hand wrote another text with the same counts, the earlier one.
    const a = await world.computer('A')
    a.createNote('他', '他の本文')
    const own = { id: world.newId(), counts: { [world.newId()]: 1 }, title: '題' }
    const { id } = own
    const name = `notes/${id}/${nameOfCounts(own.counts)}`
    const text = (body: string, offset: number) =>
      noteFileText({ library: a.libraryId, ...own, body: bodyOf(body), savedAt: world.iso(offset) })
    await put(a.part(name), text('自分の本文', 0))
    await a.pass()
    const second = text('別の本文', -60_000)
    await put(a.part(name), second)
    // The note made of it cannot be written: only that file holds the text in the folder.
    refusing(a, copyIdOf({ ...own, body: bodyOf('別の本文') }))
    const texts = ['他の本文', '別の本文', '自分の本文'].sort()
    for (let time = 0; time < 4; time++) {
      if (time === 2) a.editNote(id, '自分の続き')
      assert.equal((await a.pass({ full: true })).waiting, 1)
      const files = await a.noteFiles(id)
      assert.equal(files.length, 2, 'it and the file of what the note is now')
      assert.equal(files.find(({ file }) => file === name)?.raw, second)
    }
    texts[texts.indexOf('自分の本文')] = '自分の続き'
    assert.deepEqual(a.texts(), texts.sort(), 'both texts are notes')
    unlock(a)
    await a.pass()
    assert.ok(
      (await a.noteFiles(id)).some(({ raw }) => raw === second),
      'and it stays'
    )
    await folderHoldsAll(a, 'fresh')
  }))

for (const refused of ['the second note', 'the note it was made from'] as const)
  test(`T3 ${refused} cannot be written: the other one is, and so is every other note`, () =>
    withWorld(async (world) => {
      const { a, id, copy, other, name, second } = await bothDue(world)
      const [locked, free] = refused === 'the second note' ? [copy, id] : [id, copy]
      const lies = async (note: string, text: string) =>
        (await a.noteFiles(note)).some(({ body }) => body === bodyOf(text))
      refusing(a, locked)
      assert.equal((await a.pass()).waiting, 1, 'only the refused one waits')
      twoNotesBeside(a, id, copy)
      assert.deepEqual(
        [await lies(copy, '別の本文'), await lies(id, '自分の本文')],
        [free === copy, free === id]
      )
      // Another note, a new one and a later edit of the one that could be written.
      a.editNote(other, '他の続き')
      const fresh = a.createNote('新しい題', '新しい本文')
      a.editNote(free, '後で直した')
      await a.restart()
      refusing(a, locked)
      assert.equal((await a.pass()).waiting, 1)
      for (const [note, text] of [
        [other, '他の続き'],
        [fresh, '新しい本文'],
        [free, '後で直した']
      ])
        assert.ok(await lies(note, text), text)
      a.forget()
      assert.equal((await a.pass()).waiting, 1)
      assert.ok(
        a.changed('replace').every(({ file }) => file.includes(locked)),
        'what was written is not written again'
      )
      unlock(a)
      assert.equal((await a.pass()).waiting, 0)
      assert.equal(await readFile(a.part(name), 'utf8'), second, 'the file that came stays')
      await folderHoldsAll(a, 'fresh')
    }))
const twoNotesBeside = (computer: Computer, id: string, copy: string) =>
  assert.deepEqual(
    computer
      .notes()
      .map((note) => [note.id, note.text])
      .filter(([, text]) => text !== '他の本文')
      .sort(),
    [
      [id, '自分の本文'],
      [copy, '別の本文']
    ].sort(),
    'both texts are notes'
  )

// By their ids the source of the split comes before or behind all the others.
for (const source of [
  '00000000-0000-4000-a000-000000000001',
  'ffffffff-ffff-4fff-afff-fffffffffff1'
])
  for (const refused of ['nothing', 'the second note', 'the note it was made from'] as const)
    test(`T3 more than 128 notes wait and one becomes two: each file is written and counted by itself; refused: ${refused}; the note is ${source < '8' ? 'first' : 'last'}`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const base = {
          id: source,
          counts: { [world.newId()]: 1 },
          savedAt: world.iso(),
          title: '題',
          body: bodyOf('初め')
        }
        await put(
          a.part(`notes/${source}/${nameOfCounts(base.counts)}`),
          noteFileText({ ...base, library: a.libraryId })
        )
        await a.pass()
        lockWriting(a)
        // The other text is the earlier one, so both notes have to be written here.
        const counts = { ...base.counts, [world.newId()]: 1 }
        const theirs = { ...base, counts, savedAt: world.iso(500), body: bodyOf('乙') }
        const copy = copyIdOf(theirs)
        await put(
          a.part(`notes/${source}/${nameOfCounts(counts)}`),
          noteFileText({ ...theirs, library: a.libraryId })
        )
        const half = (from: number) => Array.from({ length: 75 }, (_, index) => from + index)
        const many = half(0).map((at) => a.createNote(`題 ${at}`, `本文 ${at}`))
        a.editNote(source, '甲')
        many.push(...half(75).map((at) => a.createNote(`題 ${at}`, `本文 ${at}`)))
        assert.equal((await a.pass()).waiting, 152, 'nothing is written')
        assert.equal(a.notes().length, 152, 'and yet there are two notes')

        const locked: string[] = {
          nothing: [],
          'the second note': [copy],
          'the note it was made from': [source]
        }[refused]
        refusing(a, ...locked)
        assert.equal(
          (await a.pass()).waiting,
          locked.length,
          'all the others are counted as written'
        )
        const bodies = new Map(
          (await a.content()).notes.map(({ id, body }) => [`${id} ${body}`, 1])
        )
        const lies = (id: string, text: string) => bodies.has(`${id} ${bodyOf(text)}`)
        assert.deepEqual(
          many.filter((id, at) => !lies(id, `本文 ${at}`)),
          []
        )
        assert.deepEqual(
          [lies(copy, '乙'), lies(source, '甲')],
          [!locked.includes(copy), !locked.includes(source)]
        )
        assert.ok(lies(source, '乙'), 'the file the second note came from stays')
        // A restart, and nothing else is written again.
        await a.restart()
        refusing(a, ...locked)
        a.forget()
        assert.equal((await a.pass()).waiting, locked.length)
        assert.ok(a.changed('replace').every(({ file }) => locked.some((id) => file.includes(id))))
        unlock(a)
        a.forget()
        assert.equal((await a.pass()).waiting, 0)
        assert.deepEqual(
          a.changed('replace').map(({ file }) => file.split('/').at(-2)),
          locked
        )
        await folderHoldsAll(a, 'fresh')
      }))

// --- both texts of a split, whatever comes and goes ------------------------------------

for (const inputs of ['stay', 'are withdrawn'] as const)
  for (const refused of [
    'nothing',
    'the second note',
    'the note it was made from',
    'both'
  ] as const)
    for (const later of ['the own text', 'the text that came'] as const)
      test(`T3 two notes are made, the program ends and the other computer never comes back; the files that came ${inputs}, refused: ${refused}, later: ${later}`, () =>
        withWorld(async (world) => {
          const { a, b, drive, id } = await shared(world)
          if (later === 'the own text') b.editNote(id, '乙')
          a.editNote(id, '甲')
          if (later === 'the text that came') b.editNote(id, '乙')
          await b.pass()
          await drive.deliver((changes) => changes.filter(({ to }) => to === 'a'))
          const theirs = await a.fileWith(id, '乙')
          const [stays, other] = later === 'the own text' ? ['甲', '乙'] : ['乙', '甲']
          // The program ends as soon as the pass has settled the two and wants to write.
          a.at = ({ when, what }) => {
            if (when === 'before' && what === 'replace') a.end()
          }
          assert.ok(await a.passToTheEnd(), 'the case is met')
          if (inputs === 'are withdrawn') await rm(a.part(theirs.file))
          await a.restart()
          const copy = twoNotes(id, stays, other, a)
          const locked: string[] = {
            nothing: [],
            'the second note': [copy],
            'the note it was made from': [id],
            both: [id, copy]
          }[refused]
          refusing(a, ...locked)
          // The text that came needs no file of its own as long as it lies there.
          const lies = later === 'the text that came' && inputs === 'stay'
          const waits = locked.filter((note) => !(lies && note === id)).length
          for (let time = 0; time < 2; time++) {
            const report = await a.pass()
            assert.deepEqual([report.waiting, report.copies], [waits, []])
            assert.equal(twoNotes(id, stays, other, a), copy)
            for (const [note, text] of [
              [id, stays],
              [copy, other]
            ])
              assert.equal(
                (await a.noteFiles(note)).some(({ body }) => body === bodyOf(text)),
                !locked.includes(note) || (lies && note === id),
                `the file of ${text}`
              )
            if (later === 'the own text' && inputs === 'stay')
              assert.ok(
                (await a.noteFiles(id)).some(({ raw }) => raw === theirs.raw),
                'the file the second note came from stays'
              )
          }
          unlock(a)
          assert.equal((await a.pass()).waiting, 0)
          await folderHoldsAll(a, 'fresh')
          assert.equal(twoNotes(id, stays, other, a, await rebuilt(a, 'fresh-2')), copy)
        }))

for (const state of ['absent', 'unreadable', 'of a newer program'] as const)
  test(`T3 the file of the second note is ${state}: the file its text came from stays, and the first note goes on`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id } = await shared(world)
      a.editNote(id, '乙')
      const source = await a.pass().then(() => a.currentFile(id))
      b.editNote(id, '甲')
      await rest(drive, a, b)
      const copy = twoNotes(id, '甲', '乙', a, b)
      const made = await a.currentFile(copy)
      const locked = (one: string) => state === 'unreadable' && one.includes(`/notes/${copy}/`)
      if (state === 'absent') {
        await rm(a.part(`notes/${copy}`), { recursive: true })
        refusing(a, copy)
      }
      if (state === 'of a newer program') {
        const counts = { ...made.counts, [world.newId()]: 1 }
        await put(
          a.part(`notes/${copy}/${nameOfCounts(counts)}`),
          noteFileText({ ...made, counts, format: 99 })
        )
      }
      lockReadingToo(a, locked)
      for (const text of ['甲の続き', '甲の続きの続き']) {
        a.editNote(id, text)
        for (const full of [false, true]) {
          assert.deepEqual((await a.pass({ full })).copies, [])
          const files = await a.noteFiles(id)
          assert.ok(
            files.some(({ raw }) => raw === source.raw),
            'the source of the split stays'
          )
          assert.ok(
            files.some(({ body }) => body === bodyOf(text)),
            'the first note is written'
          )
        }
        const { at } = a
        await a.restart()
        a.at = at
      }
      assert.equal(twoNotes(id, '甲の続きの続き', '乙', a), copy)
      unlock(a)
      await a.pass()
      assert.ok((await a.noteFiles(copy)).some(({ raw }) => raw === made.raw))
      assert.ok((await a.noteFiles(id)).some(({ raw }) => raw === source.raw))
    }))
// Keeps what is refused already and closes these files too.
function lockReadingToo(computer: Computer, matches: (file: string) => boolean) {
  const refused = computer.at
  lockReading(computer, matches)
  const closed = computer.at!
  computer.at = async (point) => {
    await refused?.(point)
    await closed(point)
  }
}

test('T3 an older text comes back beside an equal one: it is neither joined nor put in the place of the current one', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('題', '同じ本文')
    await a.pass()
    const older = await a.currentFile(id)
    a.editNote(id, '別の本文')
    a.editNote(id, '同じ本文')
    await a.pass()
    const current = await a.currentFile(id)
    const [key] = Object.keys(current.counts)
    assert.deepEqual([older.counts, current.counts], [{ [key]: 1 }, { [key]: 3 }], 'the case')
    // By its time and its revision the older one would win every comparison with an equal text.
    const back = noteFileText({
      ...older,
      savedAt: world.iso(90_000),
      revision: 'ffffffff-ffff-4fff-afff-ffffffffffff'
    })
    const counts = { [key]: 1, [world.newId()]: 1 }
    const equal = {
      ...older,
      counts,
      savedAt: world.iso(60_000),
      revision: world.newId(),
      device: world.newId()
    }
    const alone = await world.join(a, 'alone')
    await alone.pass()
    const late = `notes/${id}/${nameOfCounts(older.counts)}`
    await put(alone.part(late), back)
    assert.deepEqual((await alone.pass()).notes, [], 'alone it changes nothing')
    assert.equal((await alone.currentFile(id)).raw, current.raw)
    const wanted = noteFileText({ ...equal, counts: { ...counts, [key]: 3 } })
    for (const order of ['the older first', 'the equal one first', 'in one pass'] as const) {
      const c = await world.join(a, order)
      await c.pass()
      const files: [string, string][] = [
        [late, back],
        [`notes/${id}/${nameOfCounts(counts)}`, noteFileText(equal)]
      ]
      if (order === 'the equal one first') files.reverse()
      for (const [file, content] of files) {
        await put(c.part(file), content)
        if (order !== 'in one pass') assert.deepEqual((await c.pass()).copies, [])
      }
      assert.deepEqual((await c.pass()).copies, [])
      await c.pass()
      assert.equal((await c.currentFile(id)).raw, wanted, order)
      assert.deepEqual(c.texts(), ['同じ本文'])
    }
  }))

test('T3 equal counts with the deletion of a note made of another text; an edit of the text that took the place begins a new count', () =>
  withWorld(async (world) => {
    const { a, b, drive, id } = await shared(world)
    a.editNote(id, '甲')
    await a.pass()
    const own = await a.currentFile(id)
    // A note made of another text with these very counts was deleted for good.
    const unknown = { ...own, body: bodyOf('知らない本文') }
    await put(
      a.part('notes/index/x-1.jsonl'),
      `${lineText({
        library: a.libraryId,
        kind: 'note-deletion',
        id: copyIdOf(unknown),
        change: world.newId(),
        time: world.iso(),
        data: { counts: own.counts, from: id }
      })}\n`
    )
    for (let time = 0; time < 2; time++) {
      const report = await a.pass({ full: true })
      assert.deepEqual([report.notes, report.copies], [[], []])
      assert.deepEqual(a.texts(), ['甲'], 'that deletion was not one of this text')
      assert.equal((await a.currentFile(id)).raw, own.raw, 'and its file stays')
    }
    b.editNote(id, '乙')
    await rest(drive, a, b)
    assert.equal(twoNotes(id, '乙', '甲', a, b), copyIdOf(own))
    const theirs = await a.fileWith(id, '乙')
    a.editNote(id, '乙の続き')
    await a.pass()
    const next = await a.fileWith(id, '乙の続き')
    assert.equal(
      await readFile(a.part(own.file), 'utf8'),
      own.raw,
      'the file of its own text stays'
    )
    const { ...added } = next.counts as Record<string, number>
    for (const [key, count] of Object.entries(theirs.counts)) {
      assert.equal(added[key], count, 'the counts of the text it goes on from')
      delete added[key]
    }
    assert.deepEqual(Object.values(added), [1], 'and one new branch')
    assert.ok(!(Object.keys(added)[0] in own.counts), 'which is not the one of the own text')
    a.editNote(id, '乙の続き 2')
    await a.pass()
    const last = await a.fileWith(id, '乙の続き 2')
    assert.equal(last.file, next.file, 'under one name')
    assert.deepEqual(last.counts, { ...next.counts, [Object.keys(added)[0]]: 2 }, 'then it goes on')
    await rest(drive, a, b)
    sameEverywhere(a, b)
    await folderHoldsAll(b, 'fresh')
  }))

test('T1 T3 the text and the trash state of a note are written and counted apart', () =>
  withWorld(async (world) => {
    for (const refused of ['the text', 'the trash state'] as const) {
      const a = await world.computer(`A ${refused}`)
      const id = a.createNote('題', '一')
      await a.pass()
      a.editNote(id, '二')
      a.trashNote(id)
      refuseWriting(a, (file) => isNoteFile(file) === (refused === 'the text'))
      for (let time = 0; time < 2; time++) assert.equal((await a.pass()).waiting, 1, refused)
      const { lines, notes } = await a.content()
      assert.deepEqual(
        [
          notes.some(({ body }) => body === bodyOf('二')),
          lines.some((line) => line.kind === 'note' && line.id === id)
        ],
        [refused !== 'the text', refused === 'the text']
      )
      unlock(a)
      assert.equal((await a.pass()).waiting, 0)
      await folderHoldsAll(a, `fresh ${refused}`)
    }
  }))
