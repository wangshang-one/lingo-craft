import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsPromises, { readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createReviewBridge } from '../src/main/review-bridge'
import { PageSaves } from '../src/renderer/src/saving'
import { DAY, bodyOf, printOf, treeOf } from './folder-support'
import {
  HELD,
  LIMIT,
  breathe,
  digestOf,
  gone,
  inFolder,
  libraryIn,
  mark,
  namesIn,
  printOfFolder,
  query,
  removeMarker,
  until,
  watch,
  withLibrary,
  withPipe,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, F6: closing and changing the folder never lose the last edit,
// and a pass that hangs is left behind. The pages are a stand-in here: they save by the command
// of the app when they are asked. What belongs to the real window (that a page takes no typing
// after it has answered, the button of the window, the sentence before an edit is given up) is
// for the desktop test in the built program.

// Pages with one open note. `typed` is not in the database before they are asked to save.
async function openNote(program: Program, typed: string) {
  const id = await program.note('offen', 'gespeichert')
  const pages = {
    id,
    save: async () => {
      await program.edit(id, typed)
      return true
    }
  }
  program.save = pages.save
  return pages
}
// After the program has ended: what the database has, found by a new start.
async function textsAfter(program: Program) {
  program.save = async () => true
  await program.open()
  return program.texts()
}
// The five seconds in which a page may answer, and not one moment less.
async function pagesRunOut(program: Program, act: () => Promise<string>, what: string) {
  const asked = program.asked
  const mark = program.clock.mark()
  const end = watch(act())
  await until('the pages are asked to save', () => program.asked === asked + 1)
  await program.clock.limitSince(mark, 'the answer of the pages')
  await program.clock.pass(LIMIT - 1)
  await breathe(20)
  assert.equal(end.done, false, 'the pages have 5 seconds')
  await program.clock.pass(1)
  assert.equal(await within(`${what} ends`, end.promise), 'not-saved')
}
async function goesOn(program: Program, a: string, id: string, others: string[] = []) {
  assert.ok(program.app.database(), 'the library is still open')
  await program.edit(id, 'es geht weiter')
  await program.sent()
  const { texts } = await inFolder(a)
  assert.deepEqual(texts, ['es geht weiter', ...others], 'and its passes go on')
}

test('F6 the last typed text is in the database after closing, and in the folder', () =>
  withLibrary(async (program, a) => {
    await openNote(program, 'zuletzt getippt')
    await program.close()
    assert.equal(program.asked, 2, 'the pages were asked once for this end')
    assert.equal(program.resumed, 0, 'they take no typing again until the end')
    assert.deepEqual((await inFolder(a)).texts, ['zuletzt getippt'], 'a last pass took it along')
    assert.deepEqual(await textsAfter(program), ['zuletzt getippt'])
  }))

test('F6 a save that takes its time is waited for: nothing closes before the pages have answered', () =>
  withLibrary(async (program) => {
    const { id } = await openNote(program, '')
    let answer!: () => void
    program.save = async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      // Typed while the first save was under way: the pages save it too before they answer.
      await program.edit(id, 'während des Speicherns getippt')
      return true
    }
    const mark = program.clock.mark()
    const closing = watch(program.app.close())
    await until('the pages are asked', () => program.asked === 2)
    await program.clock.limitSince(mark, 'the answer of the pages')
    await program.clock.pass(LIMIT - 1)
    await breathe(20)
    assert.equal(closing.done, false)
    assert.equal(program.ended, false, 'the database is still open')
    answer()
    assert.equal(await within('The program closes', closing.promise), 'closed')
    await program.stopped()
    assert.equal(program.resumed, 0)
    assert.deepEqual(await textsAfter(program), ['während des Speicherns getippt'])
  }))

test('F6 closing asked twice, and once more after the end, is one closing', () =>
  withLibrary(async (program) => {
    await openNote(program, 'zuletzt getippt')
    const both = [program.app.close(), program.app.close()]
    assert.deepEqual(await within('Both end', Promise.all(both)), ['closed', 'closed'])
    await program.stopped()
    assert.equal(await within('It has ended', program.app.close()), 'closed')
    assert.equal(program.asked, 2, 'the pages are asked once')
    assert.equal(program.steps.filter((step) => step === 'stopped').length, 1)
    assert.deepEqual(await textsAfter(program), ['zuletzt getippt'])
  }))

test('4a closing inherits a stale review answer from the save of a folder change', () =>
  withLibrary(async (program, _, library) => {
    const other = await program.folder('B')
    const offer = await program.offered(other, 'start-or-wait')
    const word = await program.word('桜')
    const review = createReviewBridge({
      database: Promise.resolve(program.db),
      pack: { entries: async () => ({ entries: new Map() }) },
      now: program.clock.now
    })
    const session = await review.begin()
    assert.ok(session.ok)
    const queued = await review.queue({
      sessionId: session.sessionId,
      kind: 'recognition',
      examples: false
    })
    assert.ok(queued.ok)
    const [card] = queued.cards
    assert.equal(card?.entryId, word)
    assert.ok(card.cardId)
    // The card was offered before this setting changed. The real database will refuse it.
    assert.deepEqual(await review.settings(0), { ok: true })

    const page = new PageSaves()
    let savePage!: (id: string) => void
    let resumePage!: () => void
    let reply!: (ok: boolean) => void
    const disconnect = page.connect(
      {
        onSave(save) {
          savePage = save
          return () => {}
        },
        onResume(resume) {
          resumePage = resume
          return () => {}
        },
        async saved(_id, ok) {
          reply(ok)
        }
      },
      async () => true
    )
    let allowSubmit!: () => void
    const latched = new Promise<void>((resolve) => (allowSubmit = resolve))
    const replies: Awaited<ReturnType<typeof review.submit>>[] = []
    const submission = page.answer(
      {
        ...review,
        async submit(input) {
          await latched
          const result = await review.submit(input)
          replies.push(result)
          return result
        }
      },
      {
        sessionId: session.sessionId,
        cardId: card.cardId,
        requestId: randomUUID(),
        rating: 3
      },
      card
    )
    program.save = () =>
      new Promise<boolean>((resolve) => {
        reply = resolve
        savePage(String(program.asked))
      })
    const before = program.asked
    const changing = watch(program.app.choose(offer, 'start'))
    let closing: ReturnType<typeof program.app.close> | undefined
    try {
      await until(
        'the change is saving and waiting for the answer',
        () => program.asked === before + 1
      )
      closing = program.app.close()
      allowSubmit()
      await within('The stale answer settles', submission)
      assert.deepEqual(replies, [{ ok: false, code: 'stale' }])
      assert.equal(page.answers.first(), undefined, 'the refused answer can never be retried')
      assert.equal(await within('The choosing page is retired', changing.promise), 'refused')
      assert.equal(
        await within('The joined closing returns the failed save', closing),
        'not-saved',
        `the real stale reply must cause the close to ask, after one save instead of ${program.asked - before}`
      )
      assert.equal(program.asked, before + 1)
      assert.equal(program.db.status.libraryId, library)

      // The host chooses Keep editing. Its next request gets a fresh save, without the refusal.
      resumePage()
      await program.close()
      assert.equal(program.asked, before + 2)
      assert.deepEqual(replies, [{ ok: false, code: 'stale' }])
    } finally {
      allowSubmit()
      await within(
        'The pending review and choice are drained',
        Promise.allSettled([submission, changing.promise, closing])
      )
      disconnect()
      if (program.app.database()) {
        program.save = async () => true
        await program.close()
      } else await program.stopped()
    }
  }))

test('4a closing saves anew if a folder change saved but could not write the choice', () =>
  withLibrary(async (program) => {
    const other = await program.folder('B')
    const offer = await program.offered(other, 'start-or-wait')
    const original = await program.record()
    const typed = 'vor dem abgewiesenen Ordnerwechsel getippt'
    await openNote(program, typed)
    const before = program.asked
    const write = fsPromises.writeFile
    let finishWrite!: () => void
    const delayed = new Promise<void>((resolve) => (finishWrite = resolve))
    let writing = false
    fsPromises.writeFile = async (...args) => {
      const file = String(args[0])
      if (!file.startsWith(`${program.recordFile}.`) || !file.endsWith('.tmp'))
        return write(...args)
      writing = true
      await delayed
      throw Object.assign(new Error('The staged folder choice cannot be written'), { code: 'EIO' })
    }
    syncBuiltinESMExports()
    const changing = program.app.choose(offer, 'start')
    let closing: ReturnType<typeof program.app.close> | undefined
    try {
      await until('the change is writing its choice', () => writing)
      assert.equal(program.asked, before + 1, 'the change has already saved the page')
      closing = program.app.close()
      finishWrite()
      assert.equal(await within('The failed choice is retired', changing), 'refused')
      assert.equal(await within('The closing performs its own save', closing), 'closed')
      assert.equal(program.asked, before + 2)
      assert.deepEqual(await program.record(), original)
    } finally {
      fsPromises.writeFile = write
      syncBuiltinESMExports()
      finishWrite()
      await within(
        'The failed write and closing are drained',
        Promise.allSettled([changing, closing])
      )
      if (program.app.database()) await program.close()
      else await program.stopped()
    }
    assert.deepEqual(await textsAfter(program), [typed])
  }))

// Package 4a, decision 1: an issued rename can leave either complete record on disk.
// Use the real choice and database. Only the file operation's completion is withheld,
// since a local rename cannot be made to hang reliably after it has been issued.
for (const replaced of [false, true])
  test(`4a closing while the choice rename is out, with the ${replaced ? 'new' : 'old'} record on disk`, () =>
    withLibrary(async (program, a, libraryA) => {
      const b = await program.folder('B')
      const libraryB = randomUUID()
      await mark(b, libraryB)
      const offer = await program.offered(b, 'open')
      const typed = 'zuletzt vor dem Umbenennen getippt'
      await openNote(program, typed)
      const app = program.app
      const asked = program.asked
      const resumed = program.resumed
      const relaunched = program.relaunched
      const record = path.join(program.userData, 'folder.json')
      const realRename = fsPromises.rename
      let release!: () => void
      const delayed = new Promise<void>((resolve) => (release = resolve))
      let renameOut = false
      fsPromises.rename = async (from, to) => {
        if (to !== record) return realRename(from, to)
        if (replaced) await realRename(from, to)
        renameOut = true
        await delayed
        if (!replaced) throw Object.assign(new Error('The pending rename failed'), { code: 'EIO' })
      }
      syncBuiltinESMExports()
      const changing = watch(app.choose(offer, 'open'))
      const expected = {
        format: 2,
        former: replaced ? [{ root: a, library: libraryA }] : [],
        root: replaced ? b : a,
        library: replaced ? libraryB : libraryA
      }
      const stops = () => program.steps.filter((step) => step === 'stopped').length
      try {
        await until('the folder record rename is out', () => renameOut, 5000)
        assert.equal(program.asked, asked + 1, 'the page has saved before the rename')
        assert.equal(changing.done, false)
        assert.deepEqual(await program.record(), expected)

        const closing = app.close()
        await breathe()
        await program.clock.pass(10_000)
        assert.equal(
          await within('Closing must end despite the pending rename', closing, 5000),
          'held'
        )
        assert.equal(program.asked, asked + 1, 'no further save or not-saved decision')
        assert.equal(program.resumed, resumed, 'the page remains locked')
        assert.equal(program.relaunched, relaunched, 'closing does not start a new process')
        assert.equal(stops(), 1)
        await program.stopped()

        release()
        assert.equal(await within('The retired choice answers', changing.promise), 'refused')
        await program.clock.pass(10_000)
        assert.deepEqual(await program.record(), expected)
        assert.equal(program.resumed, resumed, 'a late answer cannot unlock the page')
        assert.equal(program.relaunched, relaunched, 'a late answer cannot restart')
        assert.equal(stops(), 1, 'a late answer cannot stop the database again')
      } finally {
        fsPromises.rename = realRename
        syncBuiltinESMExports()
        release()
        await within('The rename fixture is drained', changing.promise, 5000)
        if (app.database()) {
          program.save = async () => true
          await program.close()
        }
      }

      assert.deepEqual(await textsAfter(program), replaced ? [] : [typed])
      assert.equal((await program.app.status()).root, expected.root)
      assert.equal(program.db.status.libraryId, expected.library)
      const oldNotes = await query<{ body: string }>(
        program.databaseOf(libraryA),
        'SELECT body_json AS body FROM notes WHERE deleted = 0'
      )
      assert.equal(oldNotes.length, 1)
      assert.ok(oldNotes[0].body.includes(typed), 'the saved edit remains in its original library')
    }))

// --- a last edit that is not saved -----------------------------------------------------------

const UNSAVED: Record<string, () => Promise<boolean>> = {
  'says that it failed': async () => false,
  'ends with an error': async () => {
    throw new Error('The page is gone (test)')
  }
}
for (const [what, save] of Object.entries(UNSAVED)) {
  test(`F6 a save that ${what} stops the closing; the user can close all the same`, () =>
    withLibrary(async (program, a) => {
      const { id } = await openNote(program, '')
      program.save = save
      assert.equal(await within('The closing ends', program.app.close()), 'not-saved')
      assert.equal(program.resumed, 1, 'the pages take typing again')
      assert.equal(program.ended, false)
      await goesOn(program, a, id)
      assert.equal(await within('It ends', program.app.close()), 'not-saved', 'asked anew')
      assert.equal(await within('It closes', program.app.close(true)), 'closed')
      await program.stopped()
      assert.deepEqual(await textsAfter(program), ['es geht weiter'])
    }))

  test(`F6 a save that ${what} stops a change of the folder; the user can change all the same`, () =>
    withLibrary(async (program, a, library) => {
      const b = await program.folder('B')
      const { id } = await openNote(program, '')
      const record = await readFile(program.recordFile, 'utf8')
      const offer = await program.offered(b, 'start-or-wait')
      program.save = save
      assert.equal(await within('It ends', program.app.choose(offer, 'start')), 'not-saved')
      assert.equal(await readFile(program.recordFile, 'utf8'), record, 'the choice before holds')
      assert.deepEqual([program.relaunched, program.resumed], [1, 1])
      assert.equal(program.db.status.libraryId, library)
      await goesOn(program, a, id)
      // Only now, and only by the user's own answer, the edit is given up.
      const again = await program.offered(b, 'open')
      assert.equal(await within('It changes', program.app.choose(again, 'open', true)), 'done')
      assert.equal(program.relaunched, 2)
      program.save = async () => true
      await program.again()
      assert.equal(program.db.status.libraryId, await libraryIn(b))
    }))
}

test('F6 pages that do not answer in 5 seconds stop the closing; a late yes starts nothing again', () =>
  withLibrary(async (program, a, library) => {
    const { id } = await openNote(program, '')
    let late!: (saved: boolean) => void
    program.save = async () => {
      // Saved, but the answer is lost.
      await program.edit(id, 'gespeichert, die Antwort ging verloren')
      return new Promise<boolean>((resolve) => (late = resolve))
    }
    await pagesRunOut(program, () => program.app.close(), 'The closing')
    assert.equal(program.resumed, 1, 'the pages take typing again')
    late(true)
    await breathe(20)
    await program.clock.pass(LIMIT * 3)
    assert.equal(program.ended, false, 'the late answer does not close the program')
    assert.equal(program.db.status.libraryId, library)
    assert.equal(program.resumed, 1)
    assert.deepEqual(await program.texts(), ['gespeichert, die Antwort ging verloren'])
    await goesOn(program, a, id)
    program.save = async () => true
    await program.close()
    assert.deepEqual(await textsAfter(program), ['es geht weiter'])
  }))

test('F6 pages that do not answer in 5 seconds stop a change of the folder; a late yes changes nothing', () =>
  withLibrary(async (program, a, library) => {
    const b = await program.folder('B')
    const { id } = await openNote(program, '')
    const record = await readFile(program.recordFile, 'utf8')
    let late!: (saved: boolean) => void
    program.save = () => new Promise<boolean>((resolve) => (late = resolve))
    const offer = await program.offered(b, 'start-or-wait')
    await pagesRunOut(program, () => program.app.choose(offer, 'start'), 'The change')
    assert.equal(program.resumed, 1)
    late(true)
    await breathe(20)
    await program.clock.pass(LIMIT * 3)
    assert.equal(await readFile(program.recordFile, 'utf8'), record, 'the record is as it was')
    assert.deepEqual([program.relaunched, program.ended], [1, false])
    assert.equal(program.db.status.libraryId, library)
    await goesOn(program, a, id)
    program.save = async () => true
  }))

test('F6 pages that never answer cannot keep a user who closes all the same', () =>
  withLibrary(async (program) => {
    await openNote(program, '')
    program.save = () => new Promise(() => {})
    await pagesRunOut(program, () => program.app.close(), 'The closing')
    const closing = watch(program.app.close(true))
    // It may ask the pages once more, for 5 seconds at most.
    for (let second = 0; second < 15 && !closing.done; second++) {
      // No faster than the real time: the thread needs that to end, and is held a second later.
      await Promise.race([closing.promise, delay(1000)])
      if (!closing.done) await program.clock.pass(1000)
    }
    assert.equal(await within('It closes', closing.promise), 'closed')
    await program.stopped()
    assert.deepEqual(await textsAfter(program), ['gespeichert'])
  }))

// Q8, decision 9: a daily copy that fails is no record that the user has given. Its look comes
// while the pages save.
for (const how of ['the closing', 'a change of the folder'] as const)
  test(`F6 the daily copy fails during ${how}: it is not told as "not saved"`, () =>
    withLibrary(async (program) => {
      const b = await program.folder('B')
      const offer = how === 'the closing' ? null : await program.offered(b, 'start-or-wait')
      // A day later one is due with the next look, and a file lies where the copies are kept.
      const place = path.join(path.dirname(program.db.status.file), 'backups')
      await until('the copy of today', async () => (await namesIn(place)).length > 0)
      await rm(place, { recursive: true })
      await writeFile(place, 'no folder')
      program.clock.tick(DAY)
      const { error } = console
      console.error = () => undefined
      try {
        const { id } = await openNote(program, '')
        const { db } = program
        const late = program.asked + 1
        let answer!: () => void
        program.save = async () => {
          await new Promise<void>((resolve) => (answer = resolve))
          await program.edit(id, 'zuletzt getippt')
          return true
        }
        const mark = program.clock.mark()
        const end = watch(offer ? program.app.choose(offer, 'start') : program.app.close())
        await until('the pages are asked', () => program.asked === late)
        await program.clock.limitSince(mark, 'the answer of the pages')
        await program.clock.pass(LIMIT - 1)
        // The commands stand in one queue: when this one has failed, so has the one of the program.
        await assert.rejects(db.call('folder.daily', null), 'the case is met: it fails')
        await breathe(20)
        answer()
        const result = await within('It ends', end.promise)
        assert.equal(result, offer ? 'done' : 'closed')
        assert.equal(program.resumed, 0, 'nobody is told that something is not saved')
        if (offer) await program.app.close()
      } finally {
        console.error = error
      }
      await program.stopped()
      const { libraryId } = program.client!.status
      const texts = await query<{ body: string }>(
        program.databaseOf(libraryId),
        'SELECT body_json AS body FROM notes'
      )
      assert.equal(texts.length, 1)
      assert.ok(texts[0].body.includes('zuletzt getippt'), 'what was typed last is saved')
      await rm(place, { force: true })
    }))

// --- the last pass --------------------------------------------------------------------------------

test('F6 after the pages have answered no new pass begins, and the running one may end', () =>
  withLibrary(async (program, a) => {
    await program.word('桜') // so that there is a folder `learning/words` to count by
    await program.sent()
    const go = program.order(['list'], '/learning/words$', 'hold')
    const passes = program.passes()
    program.app.request('focus')
    await until('the pass runs', () => program.passes() === passes + 1)
    await openNote(program, 'zuletzt getippt')
    program.savedAt = Infinity
    const closing = watch(program.app.close())
    await program.limitOfThePass()
    const typed = program.resumed
    for (const moment of ['focus', 'full', 'saved-note'] as const) program.app.request(moment)
    await program.clock.pass(LIMIT - 1)
    await breathe(20)
    assert.equal(closing.done, false, 'the pass has its 5 seconds')
    assert.equal(program.passes(), passes + 1, 'no pass beside it')
    go()
    assert.equal(await within('It closes', closing.promise), 'closed')
    await program.stopped()
    assert.equal(program.resumed, typed, 'no typing between the answer and the end')
    assert.ok(program.passes() <= passes + 2, 'at most one last pass for what waits')
    const ended = program.passes()
    program.app.request('focus')
    await program.clock.pass(LIMIT * 20)
    assert.equal(program.passes(), ended, 'and none after the end')
    assert.deepEqual(await textsAfter(program), ['zuletzt getippt'])
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, ['zuletzt getippt'])
  }))

// The drive that never answers is a stand-in: a call that never ends, before the real disk.
const HANGS: Record<string, [calls: Parameters<Program['order']>[0], file: string]> = {
  'the look at the folder': [['list'], '/A$'],
  'the write of a note': [['replace'], '/notes/'],
  'the write of a log': [['append'], '/learning/words/']
}
for (const [what, [calls, file]] of Object.entries(HANGS)) {
  test(`F6 a pass that hangs for ever at ${what} is left after 5 seconds, and touches nothing later`, () =>
    withLibrary(async (program, a) => {
      await program.sent()
      await openNote(program, 'zuletzt getippt')
      await program.word('桜')
      const answers = program.order(calls, file, 'hold')
      const before = program.events(calls[0], file)
      program.app.request('focus')
      await program.reached(calls[0], file, before)
      program.savedAt = Infinity
      const closing = watch(program.app.close())
      await program.limitOfThePass()
      await program.clock.pass(LIMIT - 1)
      await breathe(20)
      assert.equal(closing.done, false, 'it has 5 seconds')
      assert.equal(program.ended, false)
      await program.clock.pass(1)
      assert.equal(await within('It closes', closing.promise), 'closed')
      assert.equal(program.ended, true, 'the thread has ended when the closing is told')
      await program.stopped()
      const there = await printOfFolder(a)
      const database = await digestOf(program.client!.status.file)
      // The drive answers now, when nobody asks any more.
      answers()
      await breathe(50)
      assert.deepEqual(await printOfFolder(a), there, 'the folder')
      assert.equal(await digestOf(program.client!.status.file), database, 'the database')
      assert.deepEqual(await textsAfter(program), ['zuletzt getippt'])
      await program.sent()
      assert.deepEqual(await inFolder(a), { texts: ['zuletzt getippt'], words: ['桜'] })
    }))

  test(`F6 a change of the folder while a pass hangs for ever at ${what}: the thread ends before the next library opens`, () =>
    withLibrary(async (program, a, libraryA) => {
      const b = await program.folder('B')
      await program.sent()
      await openNote(program, 'zuletzt getippt')
      await program.word('桜')
      const answers = program.order(calls, file, 'never')
      const before = program.events(calls[0], file)
      program.app.request('focus')
      await program.reached(calls[0], file, before)
      // Checks that the thread has ended when the program restarts.
      await program.leaveHung(b, 'start')
      answers()
      assert.notEqual(program.db.status.libraryId, libraryA)
      assert.deepEqual(await program.texts(), [])
      program.save = async () => true
      await program.choose(a)
      assert.deepEqual(await program.texts(), ['zuletzt getippt'])
      await program.sent()
      assert.deepEqual(await inFolder(a), { texts: ['zuletzt getippt'], words: ['桜'] })
      assert.deepEqual(await inFolder(b), { texts: [], words: [] })
    }))
}

// --- a real call to the disk that never comes back ---------------------------------------------------

// The marker is a pipe of Windows that is opened and never gives a byte. Node ends neither the
// thread nor the process before such a call has come back.
const WINDOWS = { skip: process.platform !== 'win32' && 'needs a pipe of Windows' }

for (const how of ['closing', 'a change of the folder'])
  test(
    `F6 a real call that never comes back: ${how} is told a second later that the thread is held`,
    WINDOWS,
    () =>
      withLibrary((program, _, libraryA) =>
        withPipe(async (pipe) => {
          const b = await program.folder('B')
          await openNote(program, 'zuletzt getippt')
          const offer = await program.offered(b, 'start-or-wait')
          program.realPipe(pipe.name)
          program.app.request('focus')
          await pipe.reached()
          program.savedAt = Infinity
          const end = watch<string>(
            how === 'closing' ? program.app.close() : program.app.choose(offer, 'start')
          )
          await program.limitOfThePass()
          await program.limitOfTheThread()
          await program.clock.pass(HELD - 1)
          await breathe(20)
          assert.equal(end.done, false, 'the thread has its second to end')
          assert.equal(program.relaunched, 1)
          await program.clock.pass(1)
          const result = await within('It ends though the call does not come back', end.promise)
          assert.equal(result, how === 'closing' ? 'held' : 'done')
          if (how !== 'closing')
            assert.deepEqual(program.held, [false, true], 'the restart is told')
          assert.equal(program.ended, false, 'the call does hold the thread')
          assert.equal(program.steps.filter((step) => step === 'stopped').length, 1)
          assert.equal(program.resumed, 0, 'the pages take no typing until the end')
          await program.databaseIsClosed()
          assert.deepEqual(await program.libraries(), [libraryA], 'no other database is opened')
          const texts = await query<{ body: string }>(
            program.databaseOf(libraryA),
            'SELECT body_json AS body FROM notes'
          )
          assert.ok(texts.length === 1 && texts[0].body.includes('zuletzt getippt'))
          pipe.end()
          await program.stopped()
        })
      )
  )

for (const how of ['closed', 'started again for another folder'])
  test(
    `F6 a process held by a real call and ${how} is gone after it has killed itself; a new start finds everything`,
    WINDOWS,
    () =>
      withLibrary((program, a, library) =>
        withPipe(async (pipe) => {
          const b = how === 'closed' ? null : await program.folder('B')
          const id = await program.note('offen', 'gespeichert')
          await program.sent()
          await program.close()
          const said = await gone({
            do: 'held',
            userData: program.userData,
            time: program.board.time,
            folder: b,
            pipe: pipe.name,
            typed: { note: id, text: 'zuletzt getippt' },
            stopAt: 'its own end'
          })
          assert.match(said, b ? /^relaunch true$/m : /^close held$/m)
          program.clock.tick(60_000)
          await program.open()
          if (b) {
            assert.equal(program.db.status.libraryId, await libraryIn(b), 'the new choice holds')
            assert.deepEqual(await program.texts(), [])
            await program.choose(a)
          }
          assert.equal(program.db.status.libraryId, library)
          const wanted = ['kurz vor dem Ende', 'zuletzt getippt']
          assert.deepEqual(await program.texts(), wanted, 'every change that was handed over')
          assert.deepEqual(await program.headwords(), ['梅'])
          await program.sent()
          assert.deepEqual(await inFolder(a), { texts: wanted, words: ['梅'] })
        })
      )
  )

for (const [what, [calls, file]] of Object.entries(HANGS))
  test(
    `F6 ${what} is answered after the pass was given up, in a thread that is held: nothing follows`,
    WINDOWS,
    () =>
      withLibrary((program, a) =>
        withPipe(async (pipe) => {
          await program.sent()
          await program.note('zweite', 'noch eine')
          await openNote(program, 'zuletzt getippt')
          await program.word('桜')
          const answers = program.order(calls, file, 'hold')
          const before = program.events(calls[0], file)
          program.app.request('focus')
          await program.reached(calls[0], file, before)
          // Another real call keeps the thread alive, so that it could still do something.
          program.keepThread(pipe.name)
          await pipe.reached()
          program.savedAt = Infinity
          const closing = program.app.close()
          await program.limitOfThePass()
          await program.limitOfTheThread()
          await program.clock.pass(HELD)
          assert.equal(await within('It closes', closing), 'held')
          // The hours of the program pass at once here, the closing of the real file takes its time.
          await until('the database is closed', () =>
            program.databaseIsClosed().then(
              () => true,
              () => false
            )
          )
          const writes = () =>
            (['append', 'replace', 'writeNew', 'remove'] as const).map((call) =>
              program.events(call, '.')
            )
          const library = path.dirname(program.client!.status.file)
          const [written, database] = [writes(), printOf(await treeOf(library))]
          const messages = program.messages.length
          answers()
          await until('the call under way has ended', () => !program.underWay(calls[0], file))
          await breathe(50)
          assert.deepEqual(writes(), written, 'no further write is begun')
          assert.deepEqual(printOf(await treeOf(library)), database, 'no command of the database')
          assert.equal(program.messages.length, messages, 'the pages hear nothing more')
          pipe.end()
          await program.stopped()
          assert.deepEqual(await textsAfter(program), ['noch eine', 'zuletzt getippt'])
          await program.sent()
          assert.deepEqual((await inFolder(a)).texts, ['noch eine', 'zuletzt getippt'])
        })
      )
  )

// --- what was handed over before the end ----------------------------------------------------------

for (const hangs of [false, true])
  test(`F6 what the pages handed over before the closing is carried out first${hangs ? ', also while a pass hangs' : ''}`, () =>
    withLibrary(async (program) => {
      await program.note('offen', 'nichts getippt')
      const entry = await program.word('桜')
      await program.sent()
      if (hangs) {
        program.order(['list'], '/A$', 'never')
        const before = program.events('list', '/A$')
        program.app.request('focus')
        await program.reached('list', '/A$', before)
      }
      // Nobody waits for these: the user closes at once.
      program.savedAt = Infinity
      // Commands that take their time stand before them, so that they still wait in the queue.
      const directory = path.join(program.directory, 'by hand')
      const handed: Promise<unknown>[] = Array.from({ length: 10 }, () =>
        program.db.call('backup', { directory, keep: 1 })
      )
      for (let index = 0; index < 40; index++) {
        handed.push(program.note(`${index}`, 'übergeben'))
        handed.push(program.answer(entry, index + 1))
      }
      handed.push(program.word('梅'))
      const closing = program.app.close()
      const said = Promise.allSettled(handed)
      if (hangs) {
        await program.limitOfThePass()
        await program.clock.pass(LIMIT)
      }
      assert.equal(await within('It closes', closing), 'closed')
      await program.stopped()
      const failed = (await within('Each is answered', said)).filter(
        (result) => result.status === 'rejected'
      )
      assert.deepEqual(failed, [], 'and the pages are told so')
      program.releaseAll()
      const wanted = ['nichts getippt', ...Array.from({ length: 40 }, () => 'übergeben')]
      assert.deepEqual(await textsAfter(program), wanted)
      assert.deepEqual(await program.headwords(), ['桜', '梅'])
      const [{ answers }] = await query<{ answers: number }>(
        program.db.status.file,
        'SELECT count(*) AS answers FROM review_events'
      )
      assert.equal(answers, 40, 'every answer')
    }))

// Handed over by a page or a service that nobody asks any more. The database refuses it for real,
// at this table, while the program closes: commands that take their time stand before it. `told` is
// what the page then hears of this refusal and of no other failure; for a note the program says
// only that it could not be stored.
interface Handed {
  table: string
  command: string
  give(program: Program, entry: string): Promise<unknown>
  told: RegExp
}
const FULL = 'database or disk is full'
const REFUSED: Record<string, Handed> = {
  'a word': {
    table: 'language_entries',
    command: 'words.save',
    give: (program) => program.word('梅'),
    told: new RegExp(FULL)
  },
  'a note': {
    table: 'notes',
    command: 'notes.submit',
    give: (program) => program.note('neu', 'übergeben'),
    told: /"reason":"storage_error"/
  },
  'an answer of a review': {
    table: 'review_events',
    command: 'review.answer',
    give: (program, entry) => program.answer(entry, 1),
    told: new RegExp(FULL)
  }
}
function inDatabase(program: Program, sql: string) {
  const db = new DatabaseSync(program.client!.status.file)
  try {
    db.exec(`PRAGMA busy_timeout = 5000; ${sql}`)
  } finally {
    db.close()
  }
}
async function rowsOf(program: Program, table: string) {
  const [{ n }] = await query<{ n: number }>(
    program.client!.status.file,
    `SELECT count(*) AS n FROM ${table}`
  )
  return n
}
async function refusedInTheQueue(program: Program, what: string) {
  const { table, command, give, told } = REFUSED[what]
  const entry = await program.word('桜')
  // The same one is taken before the trigger stands: only that refuses it.
  await give(program, entry)
  await program.sent()
  const rows = await rowsOf(program, table)
  inDatabase(
    program,
    `CREATE TRIGGER test_refuses BEFORE INSERT ON ${table}
     BEGIN SELECT RAISE(ABORT, '${FULL}'); END`
  )
  const directory = path.join(program.directory, 'by hand')
  const slow = Array.from({ length: 10 }, () => program.db.call('backup', { directory, keep: 1 }))
  const { db } = program
  const { call } = db
  const queued: string[] = []
  db.call = ((name: never, input: never) => {
    queued.push(name)
    return call.call(db, name, input)
  }) as typeof call
  const reply = give(program, entry)
  db.call = call
  assert.deepEqual(queued, [command], 'it is in the queue before the closing begins')
  let answered = false
  const refused = reply.then(
    () => assert.fail('the database has taken it'),
    (error: Error) => {
      answered = true
      assert.match(error.message, told, 'refused by the database, for the reason of this test')
    }
  )
  refused.catch(() => undefined)
  return {
    slow: Promise.all(slow),
    waits: () => !answered,
    async isRefused() {
      await within('It is answered', refused)
      assert.equal(await rowsOf(program, table), rows, 'the database has not got it')
    }
  }
}
for (const what of Object.keys(REFUSED)) {
  for (const how of ['closing', 'a change of the folder'])
    test(`R4 ${what} handed over before ${how}, refused by the database during it: it is stopped, and the next closing is not`, () =>
      withLibrary(async (program, a, library) => {
        const { id } = await openNote(program, 'zuletzt getippt')
        const b = await program.folder('B')
        const offer = await program.offered(b, 'start-or-wait')
        const record = await readFile(program.recordFile, 'utf8')
        const { slow, waits, isRefused } = await refusedInTheQueue(program, what)
        assert.ok(waits(), 'it still waits')
        const end = how === 'closing' ? program.app.close() : program.app.choose(offer, 'start')
        const said = await within('It ends', end)
        await slow
        await isRefused()
        assert.equal(said, 'not-saved', 'it is not lost without a word')
        assert.deepEqual(
          [program.ended, program.resumed],
          [false, 1],
          'the pages take typing again'
        )
        assert.deepEqual([program.relaunched, program.db.status.libraryId], [1, library])
        assert.equal(await readFile(program.recordFile, 'utf8'), record, 'the choice before holds')
        inDatabase(program, 'DROP TRIGGER test_refuses')
        program.save = async () => true
        await goesOn(program, a, id, what === 'a note' ? ['übergeben'] : [])
        await program.close()
        assert.equal(program.resumed, 1, 'the next closing is not stopped by it')
      }))
  test(`R4 ${what} that the database refuses during a closing does not keep a user who closes all the same`, () =>
    withLibrary(async (program) => {
      const { slow, waits, isRefused } = await refusedInTheQueue(program, what)
      assert.ok(waits(), 'it still waits')
      assert.equal(await within('It closes', program.app.close(true)), 'closed')
      await slow
      await isRefused()
      await program.stopped()
      inDatabase(program, 'DROP TRIGGER test_refuses')
    }))
}

// V11: no error of the database, but an answer: `not_committed`, because the note has changed since
// the assistant read it. "Every answer that says that it was not saved counts" (decision 8.1).
async function additionThatIsLate(program: Program, note: string) {
  const { libraryId } = program.db.status
  const { note: read } = await program.details(note)
  await program.edit(note, 'inzwischen geändert')
  const directory = path.join(program.directory, 'by hand')
  const slow = Array.from({ length: 10 }, () => program.db.call('backup', { directory, keep: 1 }))
  let answered = false
  const body = JSON.parse(bodyOf('vom Assistenten'))
  body.document.content.unshift({ type: 'horizontalRule', attrs: { blockId: randomUUID() } })
  const reply = program.db
    .call('notes.submit', {
      source: 'ui',
      request: {
        contractVersion: 1,
        libraryId,
        requestId: randomUUID(),
        useCase: 'notes.append',
        useCaseVersion: 1,
        input: {
          contractVersion: 1,
          libraryId,
          noteId: note,
          expectedRevision: read.revision,
          bodyJson: JSON.stringify(body)
        }
      }
    })
    .finally(() => (answered = true))
  return {
    slow: Promise.all(slow),
    waits: () => !answered,
    async isRefused() {
      const result = await within('It is answered', reply)
      assert.deepEqual(
        [result.kind, 'reason' in result && result.reason],
        ['not_committed', 'revision_conflict']
      )
      assert.deepEqual(await program.texts(), ['inzwischen geändert'], 'nothing is added')
    }
  }
}
for (const how of ['closing', 'a change of the folder'])
  test(`V11 an addition by the assistant under way at ${how} is not carried out because the note has changed: it is stopped, and the next closing is not`, () =>
    withLibrary(async (program, a, library) => {
      const id = await program.note('offen', 'gespeichert')
      const b = await program.folder('B')
      const offer = await program.offered(b, 'start-or-wait')
      const { slow, waits, isRefused } = await additionThatIsLate(program, id)
      assert.ok(waits(), 'it still waits')
      const end = how === 'closing' ? program.app.close() : program.app.choose(offer, 'start')
      const said = await within('It ends', end)
      await slow
      assert.equal(said, 'not-saved', 'it is not lost without a word')
      await isRefused()
      assert.deepEqual([program.ended, program.resumed], [false, 1], 'the pages take typing again')
      assert.deepEqual([program.relaunched, program.db.status.libraryId], [1, library])
      await goesOn(program, a, id)
      await program.close()
      assert.equal(program.resumed, 1, 'the next closing is not stopped by it')
    }))

// --- the same offer again after a save that failed ----------------------------------------------------

test('R13 a new library was begun and the pages could not save: "lose it" with the same offer goes on with exactly that library', () =>
  withLibrary(async (program, a, library) => {
    const b = await program.folder('B')
    await openNote(program, '')
    program.save = async () => false
    const offer = await program.offered(b, 'start-or-wait')
    assert.equal(await within('It ends', program.app.choose(offer, 'start')), 'not-saved')
    const begun = await libraryIn(b)
    assert.ok(begun && begun !== library, 'the new library has its marker')
    const there = await printOfFolder(b)
    assert.equal(await within('It changes', program.app.choose(offer, 'start', true)), 'done')
    assert.deepEqual(await printOfFolder(b), there, 'no second marker')
    assert.equal(program.steps.filter((step) => step === 'marker').length, 1)
    assert.deepEqual(await program.record(), {
      format: 2,
      root: b,
      library: begun,
      former: [{ root: a, library }]
    })
    program.save = async () => true
    await program.again()
    assert.equal(program.db.status.libraryId, begun)
  }))

for (const state of ['gone', 'that of another library'])
  test(`R13 the pages could not save, and the marker of the new library is ${state} then: "lose it" with the same offer begins no second one, and the folder is looked at anew`, () =>
    withLibrary(async (program, _, library) => {
      const b = await program.folder('B')
      await openNote(program, '')
      program.save = async () => false
      const offer = await program.offered(b, 'start-or-wait')
      assert.equal(await within('It ends', program.app.choose(offer, 'start')), 'not-saved')
      const other = randomUUID()
      if (state === 'gone') await removeMarker(b)
      else await mark(b, other)
      const there = await printOfFolder(b)
      const record = await readFile(program.recordFile, 'utf8')
      const libraries = await program.libraries()
      const said = await within('It ends', program.app.choose(offer, 'start', true))
      assert.deepEqual(await printOfFolder(b), there, 'no second library in that folder, no marker')
      assert.equal(program.steps.filter((step) => step === 'marker').length, 1)
      assert.equal(said, 'refused', 'the offer does not hold any more')
      assert.equal(await readFile(program.recordFile, 'utf8'), record, 'nothing is recorded')
      assert.deepEqual(await program.libraries(), libraries, 'no database is made')
      assert.deepEqual([program.ended, program.relaunched], [false, 1], 'no restart')
      assert.equal(program.db.status.libraryId, library, 'the library before is open')
      const anew = await program.offered(b, state === 'gone' ? 'start-or-wait' : 'open')
      if (state !== 'gone') assert.equal('library' in anew && anew.library, other)
      program.save = async () => true
    }))

// --- a closing that was given up ----------------------------------------------------------------------

for (const how of ['closing', 'a change of the folder'])
  test(`F6 ${how} given up during a pass: its clocks and a late yes do not touch the pass, the thread or the program`, () =>
    withLibrary(async (program, a, library) => {
      const b = await program.folder('B')
      const { id } = await openNote(program, '')
      const offer = await program.offered(b, 'start-or-wait')
      const go = program.order(['list'], '/A$', 'hold')
      const before = program.events('list', '/A$')
      program.app.request('focus')
      await program.reached('list', '/A$', before)
      let late!: (saved: boolean) => void
      program.save = () => new Promise<boolean>((resolve) => (late = resolve))
      await pagesRunOut(
        program,
        () => (how === 'closing' ? program.app.close() : program.app.choose(offer, 'start')),
        how
      )
      await program.edit(id, 'danach getippt')
      late(true)
      for (let second = 0; second < 20; second++) {
        await breathe(5)
        await program.clock.pass(HELD)
      }
      assert.equal((await program.app.status()).running, true, 'the pass still waits for the drive')
      assert.deepEqual([program.ended, program.relaunched], [false, 1])
      const messages = program.messages.length
      go()
      await until('that pass comes to its end', () => program.messages.length > messages)
      assert.equal(program.messages[messages].status.failed, false)
      await program.sent()
      assert.deepEqual((await inFolder(a)).texts, ['danach getippt'])
      assert.equal(program.db.status.libraryId, library)
      program.save = async () => true
    }))

test('F6 the clock of a closing that failed does not cut the next one short', () =>
  withLibrary(async (program) => {
    const { id } = await openNote(program, '')
    program.save = async () => false
    assert.equal(await within('It ends', program.app.close()), 'not-saved')
    await program.clock.pass(LIMIT - 1000)
    let answer!: () => void
    program.save = async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      await program.edit(id, 'beim zweiten Mal')
      return true
    }
    const asked = program.asked
    const closing = watch(program.app.close())
    await until('the pages are asked', () => program.asked === asked + 1)
    await program.clock.pass(LIMIT - 1)
    await breathe(20)
    assert.equal(closing.done, false, 'these pages have 5 seconds of their own')
    answer()
    assert.equal(await within('It closes', closing.promise), 'closed')
    await program.stopped()
    assert.deepEqual(await textsAfter(program), ['beim zweiten Mal'])
  }))

// The end of the whole process at each step of a change is in folder-app-libraries.test.ts.
test('F6 a thread that is ended in the middle of a pass that writes loses nothing', () =>
  withLibrary(async (program, a) => {
    const ids: string[] = []
    for (let index = 0; index < 5; index++)
      ids.push(await program.note(`${index}`, `Text ${index}`))
    const answers = program.order(['replace'], '/notes/', 'never')
    program.app.request('focus')
    await program.reached('replace', '/notes/')
    await program.edit(ids[0], 'während des Laufs')
    program.savedAt = Infinity
    const closing = program.app.close()
    await program.limitOfThePass()
    await program.clock.pass(LIMIT)
    assert.equal(await within('It closes', closing), 'closed')
    await program.stopped()
    answers()
    const wanted = ['Text 1', 'Text 2', 'Text 3', 'Text 4', 'während des Laufs']
    assert.deepEqual(await textsAfter(program), wanted)
    await program.sent()
    assert.deepEqual((await inFolder(a)).texts, wanted)
  }))
