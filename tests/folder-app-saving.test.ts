import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { bodyOf, lineText, nameOfCounts, noteFileText, put } from './folder-support'
import type { Call } from './folder-app-board'
import {
  LIMIT,
  inFolder,
  ownOf,
  query,
  until,
  watch,
  withLibrary,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, F4: saving goes on, whatever the folder does. This is the one
// place where real time is measured, from the command to its answer; no test waits by it. The
// page asks for a second, which is measured in the run for speed (FOLDER_SPEED=1, on a computer
// that does nothing else). In every other run the limit is 5 seconds.

const SPEED = process.env.FOLDER_SPEED === '1'
const WITHIN = SPEED ? 1000 : 5000
const BIG = 15 * 60_000

// What a user does on the pages, one after the other, each with its time.
function acts(program: Program, limit = WITHIN) {
  const slow: string[] = []
  let longest = { what: '', ms: 0 }
  let count = 0
  const timed = async <T>(what: string, act: () => Promise<T>): Promise<T> => {
    const from = performance.now()
    const result = await within(`${what} never ends`, act(), 60_000)
    const took = performance.now() - from
    if (took > longest.ms) longest = { what, ms: Math.round(took) }
    if (took >= limit) slow.push(`${what}: ${Math.round(took)} ms`)
    return result
  }
  let note = ''
  let word = ''
  return {
    async round() {
      count++
      // Quicker than any user, and slow enough that the pass has its turn.
      if (count > 1) await new Promise((next) => setTimeout(next, 100))
      const text = `Text ${count}`
      if (!note) note = await timed('a new note', () => program.note('getippt', text))
      else await timed('an edit', () => program.edit(note, text))
      if (count % 20 === 1) {
        const saved = await timed('a word', () => program.word(`語${count}`))
        word ||= saved // one word is answered: the new ones of a day are limited
      }
      await timed('an answer', () => program.answer(word, count))
      await timed('the list of the notes', () => program.db.call('notes.browse', {}))
      await timed('the search in the notes', () =>
        program.db.call('notes.browse', { query: 'getippt' })
      )
      return text
    },
    check(what: string) {
      assert.deepEqual(slow, [], `${what}: ended only after more than ${limit} ms`)
      return `${count} rounds; the longest act was ${longest.what}, ${longest.ms} ms`
    }
  }
}
// --- a drive that never answers ----------------------------------------------------------

const SILENT: Record<string, { readonly calls: readonly Call[]; readonly file: string }> = {
  'a listing': { calls: ['list'], file: '/Lingo Craft$' },
  'a listing of the folder itself': { calls: ['list'], file: '/A$' },
  'a read of a note': { calls: ['read'], file: '/notes/.+\\.json$' },
  'a read of the marker': { calls: ['read'], file: '/vault\\.json$' },
  'the write of a note': { calls: ['replace'], file: '/notes/' },
  'the write of a log': { calls: ['append'], file: '/learning/words/' }
}
for (const [what, { calls, file }] of Object.entries(SILENT))
  test(`F4 the drive never answers ${what}: saves, answers and lists go on`, () =>
    withLibrary(async (program, a) => {
      await program.note('vorher', 'vor der Stille')
      await program.sent()
      // In place of a drive that never answers.
      const answers = program.order(calls, file, 'never')
      const user = acts(program)
      let last = await user.round()
      const before = program.events(calls[0], file)
      program.app.request('full')
      await program.reached(calls[0], file, before)
      for (let round = 0; round < 5; round++) last = await user.round()
      program.app.request('saved-note')
      user.check(what)
      assert.equal((await within('The status is told', program.app.status())).running, true)
      // It can be closed, and at the next start everything is there and goes out.
      const closing = program.app.close()
      await program.limitOfThePass()
      await program.clock.pass(LIMIT)
      assert.equal(await within('The program closes', closing), 'closed')
      await program.stopped()
      answers()
      await program.open()
      assert.deepEqual(await program.texts(), [last, 'vor der Stille'].sort())
      await program.sent()
      assert.deepEqual((await inFolder(a)).texts, [last, 'vor der Stille'].sort())
    }))

// --- many notes and long logs ----------------------------------------------------------------

function manyLines(program: Program, library: string, device: string, count: number): string {
  const now = program.board.time
  const entries = Array.from({ length: count / 20 }, () => randomUUID())
  const lines: string[] = []
  // All of this month, so that they lie in one log.
  for (let index = 0; index < count; index++) {
    const time = new Date(now - 86_400_000 - (count - index) * 1000).toISOString()
    const entryId = entries[Math.floor(index / 20)]
    const common = { change: randomUUID(), time, device }
    lines.push(
      index % 20 === 0
        ? lineText({
            library,
            ...common,
            kind: 'language-entry',
            id: entryId,
            data: {
              language: 'ja',
              headword: `単語${index}`,
              reading: `たんご${index}`,
              source: null,
              createdAt: time
            }
          })
        : lineText({
            library,
            ...common,
            kind: 'word-example',
            id: randomUUID(),
            data: {
              entryId,
              ja: `例文 ${index}。`,
              reading: null,
              zh: null,
              source: 'ai',
              model: 'test-model',
              edited: 0,
              createdAt: time
            }
          })
    )
  }
  return `${lines.join('\n')}\n`
}
async function manyNotes(program: Program, root: string, library: string) {
  const writer = randomUUID()
  const text = 'この文は長さのある本文です。'.repeat(20)
  for (let index = 0; index < NOTES; index++) {
    const id = randomUUID()
    const counts = { [writer]: 1 + (index % 40) }
    await put(
      ownOf(root, library, `notes/${id}/${nameOfCounts(counts)}`),
      noteFileText({
        library: library,
        id,
        counts,
        savedAt: new Date(program.board.time - (index + 1) * 60_000).toISOString(),
        title: `題 ${index}`,
        body: bodyOf(`${index} ${text}`)
      })
    )
  }
}
const firstPass = (program: Program) =>
  watch(
    until(
      'the first pass ends',
      async () => program.messages.length > 0 && !(await program.app.status()).running,
      BIG
    )
  )
// The user goes on until it is over. Returns the last text.
async function during(user: ReturnType<typeof acts>, work: ReturnType<typeof firstPass>) {
  let last = await user.round()
  while (!work.done) last = await user.round()
  await work.promise
  return last
}
const month = (program: Program) => program.clock.now().toISOString().slice(0, 7)
const count = async (program: Program, table: string) =>
  (
    await query<{ n: number }>(
      program.db.status.file,
      `SELECT count(*) AS n FROM ${table} WHERE deleted = 0`
    )
  )[0].n

// The size of the page in the run for speed. In every other run as many lines as a pass that does
// not give way needs to break the limit of that run by far, and a few notes.
const [NOTES, LINES] = SPEED ? [5_000, 100_000] : [300, 60_000]

test(
  `F4 the first pass over ${NOTES} notes and one log of ${LINES} lines of another computer`,
  { timeout: BIG },
  (t) =>
    withLibrary(async (program, a, library) => {
      await program.close()
      await manyNotes(program, a, library)
      const device = randomUUID()
      const log = ownOf(a, library, `learning/words/${month(program)}.${device}.jsonl`)
      await put(log, manyLines(program, library, device, LINES))
      await program.start()
      const user = acts(program)
      const last = await during(user, firstPass(program))
      t.diagnostic(user.check('during the first pass'))
      const { skipped, state, failed } = await program.app.status()
      assert.deepEqual([skipped, state, failed], [[], 'ours', false])
      assert.equal(await count(program, 'notes'), NOTES + 1, 'every note has come')
      assert.equal(await count(program, 'word_examples'), LINES - LINES / 20, 'and every line')
      await program.sent()
      assert.ok((await inFolder(a)).texts.includes(last), 'what was saved meanwhile is sent')
    })
)

// The look at the own log directly before an append is one step, so it has a limit of its own
// for a log that is longer than a month makes it.
for (const [lines, limit] of [
  [20_000, WITHIN],
  [100_000, 5000]
])
  test(
    `F4 the own log of the month has ${lines} lines and is appended to: within ${limit} ms`,
    { timeout: BIG },
    (t) =>
      withLibrary(async (program, a, library) => {
        const [{ computer }] = await query<{ computer: string }>(
          program.db.status.file,
          'SELECT computer FROM folder_state'
        )
        await program.word('始め')
        await program.sent()
        await program.close()
        const log = ownOf(a, library, `learning/words/${month(program)}.${computer}.jsonl`)
        await put(log, manyLines(program, library, computer, lines) + (await readFile(log, 'utf8')))
        await program.start()
        const user = acts(program, limit)
        await during(user, firstPass(program))
        // Passes that append, each with acts while it runs.
        const own = '[.]' + computer + '[.]jsonl$'
        for (let round = 0; round < 2; round++) {
          const before = program.messages.length
          const appended = program.events('append', own)
          program.app.request('saved-note')
          while (program.messages.length === before) await user.round()
          assert.ok(program.events('append', own) > appended, 'the pass did append to the log')
        }
        t.diagnostic(user.check('while the own log was read and appended to'))
        assert.equal(await count(program, 'word_examples'), lines - lines / 20)
      })
  )
