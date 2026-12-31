import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fsPromises, { rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import type { FolderApp } from '../src/main/folder-app'
import { copyFolder, put } from './folder-support'
import {
  REMOVE,
  breathe,
  inFolder,
  libraryIn,
  mark,
  printOfFolder,
  until,
  watch,
  withLibrary,
  withProgram,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, decision 4, F2 and F8 at the main process. The answer to an
// offer looks at the folder again, and this second look holds nothing: until it has come back
// the user can choose another folder or close, and what it brings late changes nothing. The
// drive that does not answer is a stand-in in the calls of Node to the real disk, in the main
// thread; a real call that never comes back is in the test of the built program.

const LOOKS = ['readdir', 'opendir', 'readFile', 'open', 'stat', 'lstat', 'access'] as const
interface Drive {
  readonly held: number
  // From now on no call into this folder comes back.
  hold(folder: string): void
  // New calls are answered again; those that are held stay held.
  answer(): void
  // What is held comes back: with what the disk says now, or with an error.
  comeBack(how: 'well' | 'with an error'): Promise<void>
}
async function withDrive(run: (drive: Drive) => Promise<void>): Promise<void> {
  const real = Object.fromEntries(LOOKS.map((name) => [name, fsPromises[name]]))
  const held: ((error?: Error) => void)[] = []
  let slow: string | null = null
  const set = (functions: object) => {
    Object.assign(fsPromises, functions)
    syncBuiltinESMExports()
  }
  set(
    Object.fromEntries(
      LOOKS.map((name) => [
        name,
        async (...args: unknown[]) => {
          if (slow && !path.relative(slow, String(args[0])).startsWith('..'))
            await new Promise<void>((resolve, reject) =>
              held.push((error) => (error ? reject(error) : resolve()))
            )
          return (real[name] as (...args: unknown[]) => Promise<unknown>)(...args)
        }
      ])
    )
  )
  try {
    await run({
      get held() {
        return held.length
      },
      hold: (folder) => void (slow = folder),
      answer: () => void (slow = null),
      async comeBack(how) {
        slow = null
        for (const end of held.splice(0))
          end(
            how === 'well'
              ? undefined
              : Object.assign(new Error('EIO: the drive (test)'), { code: 'EIO' })
          )
        await breathe(50)
      }
    })
  } finally {
    for (const end of held) end()
    set(real)
  }
}

// --- the folder whose second look does not come back ---------------------------------------------

type Answer = 'open' | 'start'
async function newFolder(program: Program, answer: Answer) {
  const root = await program.folder('langsam')
  if (answer === 'open') await mark(root, randomUUID())
  return root
}
async function answered(program: Program, drive: Drive, answer: Answer) {
  const root = await newFolder(program, answer)
  const offer = await program.offered(root, answer === 'open' ? 'open' : 'start-or-wait')
  const there = await printOfFolder(root)
  drive.hold(root)
  const choice = watch(program.app.choose(offer, answer))
  await until('the second look is out', () => drive.held > 0)
  // Only what is out stays out: the test looks at the folder itself later.
  drive.answer()
  return { root, there, choice }
}
const LATE = ['never', 'well', 'with an error'] as const
const BEGINS: Record<string, (run: (program: Program) => Promise<void>) => Promise<void>> = {
  'with a library in use': (run) => withLibrary((program) => run(program)),
  'at the first choice': (run) =>
    withProgram(async (program) => {
      await program.start()
      await run(program)
    })
}
for (const [begin, withBegin] of Object.entries(BEGINS))
  for (const answer of ['start', 'open'] as const)
    for (const late of LATE) {
      const what = `${begin}, the second look of "${answer}" comes back ${late}`
      test(`F2 ${what}: another folder is chosen meanwhile`, () =>
        withBegin((program) =>
          withDrive(async (drive) => {
            const { root, there, choice } = await answered(program, drive, answer)
            const other = await program.folder('anders')
            const offer = await program.offered(other, 'start-or-wait')
            const before = program.relaunched
            const next = program.app.choose(offer, 'start')
            assert.equal(await within('The choice ends', next), 'done', 'the other folder is taken')
            const record = await program.record()
            assert.equal(record?.root, other)
            const asked = program.asked
            if (late !== 'never') {
              await drive.comeBack(late)
              assert.equal(await within('The old answer ends', choice.promise), 'refused')
            }
            assert.deepEqual(await program.record(), record, 'what comes late changes no record')
            assert.deepEqual(await printOfFolder(root), there, 'and makes no marker')
            assert.deepEqual([program.relaunched, program.asked], [before + 1, asked])
            await program.again()
            assert.equal(program.db.status.libraryId, await libraryIn(other))
          })
        ))

      test(`F2 ${what}: the program closes meanwhile`, () =>
        withBegin((program) =>
          withDrive(async (drive) => {
            const { root, there, choice } = await answered(program, drive, answer)
            const [record, relaunched] = [await program.record(), program.relaunched]
            const end = await within('The closing ends', program.app.close())
            assert.equal(end, 'closed', 'the look holds up no closing')
            const asked = program.asked
            if (late !== 'never') {
              await drive.comeBack(late)
              assert.equal(await within('The old answer ends', choice.promise), 'refused')
            }
            assert.deepEqual(await program.record(), record, 'what comes late changes no record')
            assert.deepEqual(await printOfFolder(root), there, 'and makes no marker')
            assert.deepEqual([program.relaunched, program.asked], [relaunched, asked])
          })
        ))

      if (late === 'never') continue
      test(`F2 ${what}, after another folder was looked at: nothing changes`, () =>
        withBegin((program) =>
          withDrive(async (drive) => {
            const { root, there, choice } = await answered(program, drive, answer)
            const state = [await program.record(), program.relaunched, program.asked]
            const other = await program.folder('anders')
            const offer = await program.offered(other, 'start-or-wait')
            await drive.comeBack(late)
            const said = await within('The old answer ends', choice.promise)
            assert.deepEqual(await printOfFolder(root), there, 'no marker is made')
            const now = [await program.record(), program.relaunched, program.asked]
            assert.deepEqual(now, state, 'no page is asked, nothing is recorded or started')
            assert.equal(said, 'refused', 'the newest look counts')
            // And that one still holds.
            const next = program.app.choose(offer, 'start')
            assert.equal(await within('The choice ends', next), 'done')
            await program.again()
            assert.equal(program.db.status.libraryId, await libraryIn(other))
          })
        ))
    }

for (const late of ['well', 'with an error'] as const)
  test(`F2 the second look comes back ${late} after a closing that was given up: nothing changes`, () =>
    withLibrary((program, a) =>
      withDrive(async (drive) => {
        const { root, there, choice } = await answered(program, drive, 'start')
        const [record, relaunched] = [await program.record(), program.relaunched]
        program.save = async () => false
        assert.equal(await within('The closing ends', program.app.close()), 'not-saved')
        assert.equal(program.resumed, 1, 'the pages were asked and take typing again')
        program.save = async () => true
        const asked = program.asked
        await drive.comeBack(late)
        assert.equal(await within('The old answer ends', choice.promise), 'refused')
        assert.deepEqual(await program.record(), record)
        assert.deepEqual(await printOfFolder(root), there, 'no marker is made')
        assert.deepEqual([program.relaunched, program.asked], [relaunched, asked])
        await program.note('danach', 'es geht weiter')
        await program.sent()
        assert.deepEqual((await inFolder(a)).texts, ['es geht weiter'])
      })
    ))

test('F2 a second look that only takes its time is carried out when it comes', () =>
  withLibrary((program) =>
    withDrive(async (drive) => {
      const { root, choice } = await answered(program, drive, 'start')
      await breathe(50)
      assert.equal(choice.done, false)
      await drive.comeBack('well')
      assert.equal(await within('The choice ends', choice.promise), 'done')
      await program.again()
      assert.equal(program.db.status.libraryId, await libraryIn(root))
    })
  ))

test('F2 a first look that never comes back keeps nobody from another folder', () =>
  withLibrary((program) =>
    withDrive(async (drive) => {
      const slow = await program.folder('langsam')
      drive.hold(slow)
      program.picked = slow
      void program.app.look()
      await until('the look is out', () => drive.held > 0)
      drive.answer()
      const other = await program.folder('anders')
      await program.choose(other, 'start')
      assert.equal(program.db.status.libraryId, await libraryIn(other))
    })
  ))

// --- the question is cancelled ---------------------------------------------------------------------

// The user cancels the question in the page.
function cancel(program: Program): boolean {
  const app = program.app as FolderApp & { cancel?(): boolean }
  assert.ok(app.cancel, 'an answer whose second look is still out can be given up')
  return app.cancel()
}
for (const [begin, withBegin] of Object.entries(BEGINS))
  for (const answer of ['start', 'open'] as const)
    for (const late of ['well', 'with an error'] as const)
      test(`R6 ${begin}, the answer "${answer}" is cancelled during its second look, which comes back ${late}: nothing is carried out`, () =>
        withBegin((program) =>
          withDrive(async (drive) => {
            const { root, there, choice } = await answered(program, drive, answer)
            const state = async () => [await program.record(), program.relaunched, program.asked]
            const before = await state()
            assert.equal(cancel(program), true, 'given up')
            await drive.comeBack(late)
            assert.equal(await within('The answer ends', choice.promise), 'refused')
            assert.deepEqual(await printOfFolder(root), there, 'no marker is made')
            assert.deepEqual(await state(), before, 'nothing is recorded, asked or started')
            assert.ok(!program.steps.some((step) => step !== 'opened'), program.steps.join(', '))
            // The same folder can be chosen again.
            await program.choose(root, answer)
            assert.equal(program.db.status.libraryId, await libraryIn(root))
          })
        ))

for (const answer of ['start', 'open'] as const)
  test(`R6 the answer "${answer}" is cancelled when it is being carried out already: it is told, and goes on`, () =>
    withLibrary(async (program) => {
      const root = await newFolder(program, answer)
      const offer = await program.offered(root, answer === 'open' ? 'open' : 'start-or-wait')
      let saved!: () => void
      program.save = () => new Promise<boolean>((resolve) => (saved = () => resolve(true)))
      const asked = program.asked
      const choice = program.app.choose(offer, answer)
      await until('the pages are asked to save', () => program.asked === asked + 1)
      try {
        assert.equal(cancel(program), false, 'too late')
      } finally {
        saved()
      }
      assert.equal(await within('The choice ends', choice), 'done')
      program.save = async () => true
      await program.again()
      assert.equal(program.db.status.libraryId, await libraryIn(root))
    }))

// --- the marker is put back only where it is clear whose folder it is --------------------------------

async function notPutBack(program: Program, a: string) {
  await program.pass()
  const there = await printOfFolder(a)
  const done = await within('The putting back ends', program.app.putBack())
  assert.equal(done, false, 'the marker is not put back')
  await program.pass('full')
  assert.deepEqual(await printOfFolder(a), there, 'nothing is written into the folder')
}
for (const [how, remove] of Object.entries(REMOVE)) {
  test(`F2 ${how} is gone from a folder that two libraries know: it is not put back`, () =>
    withLibrary(async (program, a) => {
      await program.note('A', 'das Eigene von A')
      await program.sent()
      const other = await program.folder('B')
      await program.choose(other, 'start')
      await program.sent()
      // B comes into the place of A and is chosen there: both databases know this path now.
      await program.move(a, path.join(program.directory, 'A before'))
      await copyFolder(other, a)
      await program.choose(a)
      await program.note('B', 'das Eigene von B')
      await program.sent()
      await remove(a)
      await notPutBack(program, a)
      assert.deepEqual(await program.texts(), ['das Eigene von B'], 'and nothing is lost')
    }))

  test(`F2 ${how} is gone while a database that cannot be read could know the folder: it is not put back`, () =>
    withLibrary(async (program, a, library) => {
      await program.note('A', 'das Eigene von A')
      await program.sent()
      const unknown = path.dirname(program.databaseOf(randomUUID()))
      await put(path.join(unknown, 'library.sqlite'), 'not a database '.repeat(400))
      await remove(a)
      await notPutBack(program, a)
      // It is clear again when that database is gone.
      await rm(unknown, { recursive: true })
      assert.equal(await within('The putting back ends', program.app.putBack()), true)
      await program.sent()
      assert.equal(await libraryIn(a), library)
      assert.deepEqual((await inFolder(a)).texts, ['das Eigene von A'])
    }))
}
