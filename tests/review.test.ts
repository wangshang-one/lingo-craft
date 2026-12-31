import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder } from './shared-folder'
import { preview, replay, SCHEDULER } from '../src/main/modules/review'
import { openEngine } from '../src/main/database/connection'
import { createWordsStore } from '../src/main/database/words'
import { createReviewStore } from '../src/main/database/review'
import { serveDatabase, stableId } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { connectDatabase } from '../src/main/database'
import { createWordOperations } from '../src/main/use-cases/words'
import { createReviewOperations } from '../src/main/use-cases/review'
import { createReviewBridge } from '../src/main/review-bridge'
import type { DictionaryEntry } from '../src/shared/contracts/dictionary'

// Review with FSRS (0087). Plain Node with real SQLite files and a test clock.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-review-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const start = Date.parse('2026-11-13T09:00:00Z')
const minutes = (value: number) => value * 60_000
const days = (value: number) => value * 86_400_000

async function computer(directory: string, name: string, clock: { now: number }, join?: string) {
  const engine = await openEngine({
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const now = () => new Date(clock.now)
  const words = createWordOperations({
    store: createWordsStore(engine),
    newId: randomUUID,
    now,
    stableId
  })
  const review = createReviewOperations({
    store: createReviewStore(engine),
    newId: randomUUID,
    now,
    stableId
  })
  const caller = { libraryId: engine.status.libraryId, deviceId: engine.status.deviceId }
  const save = (headword: string, sourceId: number) => {
    const result = words.save(caller, {
      requestId: randomUUID(),
      entry: {
        language: 'ja',
        headword,
        reading: headword,
        source: { kind: 'jmdict', sourceId, packDigest: 'a'.repeat(64) }
      }
    })
    assert.ok(result.kind === 'saved')
    return result.entryId
  }
  const prompt = { headword: '食べる', reading: 'たべる', meanings: ['to eat'] }
  const answer = (entryId: string, rating: number, requestId: string = randomUUID()) =>
    review.answer(caller, { requestId, entryId, rating, prompt })
  return { engine, words, review, caller, save, answer }
}

test('the scheduler replays answers the same way every time', () => {
  const at = (offset: number) => new Date(start + offset).toISOString()
  const fresh = preview([], new Date(start))
  assert.ok(
    fresh[1] < fresh[2] && fresh[2] < fresh[3] && fresh[3] < fresh[4],
    'again < hard < good < easy'
  )
  assert.equal(replay([]).state, 'new')
  const answers = [
    { rating: 3 as const, reviewedAt: at(0) },
    { rating: 3 as const, reviewedAt: at(minutes(10)) },
    { rating: 3 as const, reviewedAt: at(days(1)) }
  ]
  const after = replay(answers)
  assert.equal(after.state, 'review')
  assert.equal(after.reps, 3)
  assert.deepEqual(replay(answers), after, 'deterministic: no fuzz')
  const lapse = replay([...answers, { rating: 1 as const, reviewedAt: at(days(5)) }])
  assert.equal(lapse.state, 'relearning')
  assert.equal(lapse.lapses, 1)
  // A computer with a slow clock: an answer "before" the last one is treated as right after it.
  const skewed = replay([...answers, { rating: 3 as const, reviewedAt: at(days(-3)) }])
  assert.equal(skewed.reps, 4)
  assert.ok(Date.parse(skewed.due!) > Date.parse(after.lastReview!))
  // Unreadable answers are skipped, not fatal.
  assert.deepEqual(
    replay([
      { rating: 9 as never, reviewedAt: at(0) },
      { rating: 3, reviewedAt: 'x' }
    ]),
    replay([])
  )
  assert.match(SCHEDULER, /^ts-fsrs v5\.4\.2 using FSRS-6\.0; retention 0\.9; no fuzz$/)
})

test('the queue: new words up to the daily limit, answers recorded once, due times followed', () =>
  withTemp(async (directory) => {
    const clock = { now: start }
    const a = await computer(directory, 'A', clock)
    const dayStart = new Date(start - minutes(60)).toISOString()
    try {
      // Saved one after another; new words come in the order they were saved.
      clock.now = start - minutes(3)
      const eat = a.save('食べる', 1358280)
      clock.now = start - minutes(2)
      const food = a.save('食べ物', 1358300)
      clock.now = start - minutes(1)
      a.save('テレビ', 1080000)
      clock.now = start
      // Opening the review records nothing.
      let queue = a.review.queue({ dayStart, newLimit: 2 })
      assert.deepEqual(
        queue.fresh.map((item) => item.headword),
        ['食べる', '食べ物']
      )
      assert.equal(queue.counts.freshAvailable, 3)
      assert.equal(queue.fresh[0].prompt, null, 'no exercise until the first answer')
      assert.equal(
        a.engine.transaction((db) =>
          Number(db.prepare('SELECT count(*) AS n FROM review_events').get()?.n)
        ),
        0
      )

      const first = a.answer(eat, 3, 'request-0001')
      assert.equal(first.kind, 'answered')
      assert.deepEqual(a.answer(eat, 3, 'request-0001'), first, 'a retry records nothing new')
      queue = a.review.queue({ dayStart, newLimit: 2 })
      assert.equal(queue.counts.newToday, 1)
      assert.equal(queue.counts.reviewedToday, 1)
      assert.deepEqual(
        queue.fresh.map((item) => item.headword),
        ['食べ物'],
        'one new left today'
      )
      assert.equal(queue.due.length, 0)
      assert.equal(queue.nextDue, new Date(start + minutes(10)).toISOString())

      // Ten minutes later it is due again (learning step).
      clock.now = start + minutes(11)
      queue = a.review.queue({ dayStart, newLimit: 2 })
      assert.deepEqual(
        queue.due.map((item) => item.headword),
        ['食べる']
      )
      assert.deepEqual(queue.due[0].prompt, {
        headword: '食べる',
        reading: 'たべる',
        meanings: ['to eat']
      })
      assert.ok(queue.due[0].preview[3] > new Date(clock.now).toISOString())
      a.answer(eat, 3)
      a.answer(food, 4)
      queue = a.review.queue({ dayStart, newLimit: 2 })
      assert.equal(queue.counts.newToday, 2)
      assert.deepEqual(queue.fresh, [], 'the daily limit is reached')
      assert.equal(queue.counts.reviewedToday, 3)

      // Removed from the word list: out of the queue, answers kept.
      a.words.unsave(a.caller, food)
      clock.now = start + days(30)
      queue = a.review.queue({
        dayStart: new Date(clock.now - minutes(60)).toISOString(),
        newLimit: 20
      })
      assert.deepEqual(
        queue.due.map((item) => item.headword),
        ['食べる']
      )
      assert.equal(
        a.engine.transaction((db) =>
          Number(db.prepare('SELECT count(*) AS n FROM review_events').get()?.n)
        ),
        3
      )
      // A word that is not in the list cannot be started; bad input is refused.
      const loose = randomUUID()
      assert.deepEqual(a.answer(loose, 3), { kind: 'rejected', reason: 'not_found' })
      for (const bad of [
        { requestId: 'x', entryId: eat, rating: 3 },
        { requestId: randomUUID(), entryId: eat, rating: 5 },
        { requestId: randomUUID(), entryId: '../x', rating: 3 }
      ])
        assert.equal(a.review.answer(a.caller, bad).kind, 'rejected', JSON.stringify(bad))
      const events = a.engine.transaction((db) =>
        db.prepare('SELECT scheduler, dirty FROM review_events').all()
      )
      assert.ok(events.every((row) => row.scheduler === SCHEDULER && row.dirty === 1))
    } finally {
      a.engine.close()
    }
  }))

test('two computers answering offline keep every answer and agree on the schedule', () =>
  withTemp(async (directory) => {
    const clock = { now: start }
    const a = await computer(directory, 'A', clock)
    const b = await computer(directory, 'B', clock, a.engine.status.libraryId)
    const { pass } = sharedFolder(directory)
    const dayStart = new Date(start - minutes(60)).toISOString()
    try {
      const eat = a.save('食べる', 1358280)
      await pass(a.engine)
      await pass(b.engine)
      // Both answer offline, at different times.
      a.answer(eat, 3)
      clock.now += minutes(15)
      b.answer(eat, 1)
      clock.now += minutes(15)
      a.answer(eat, 3)
      await pass(a.engine)
      await pass(b.engine)
      await pass(a.engine)
      clock.now += days(2)
      const onA = a.review.queue({ dayStart, newLimit: 20 })
      const onB = b.review.queue({ dayStart, newLimit: 20 })
      const schedule = (queue: typeof onA) =>
        [...queue.due, ...queue.fresh].map((item) => item.schedule)
      assert.deepEqual(schedule(onA), schedule(onB), 'same answers, same schedule')
      assert.equal(schedule(onA)[0].reps, 3, 'all three answers count')
      for (const side of [a, b])
        assert.equal(
          side.engine.transaction((db) =>
            Number(db.prepare('SELECT count(*) AS n FROM exercises').get()?.n)
          ),
          1,
          'one exercise, though both computers created it'
        )
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))

test('the host bridge keeps the exercise snapshot when the dictionary changes', () =>
  withTemp(async (directory) => {
    const clock = { now: start }
    const a = await computer(directory, 'A', clock)
    const eat = a.save('食べる', 1358280)
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, a.engine)
    const client = connectDatabase(port1, a.engine.status, once(port1, 'close'))
    let gloss = 'to eat'
    const entry = (): DictionaryEntry => ({
      sourceId: 1358280,
      common: true,
      writings: [{ text: '食べる', common: true, info: [] }],
      readings: [{ text: 'たべる', common: true, info: [], onlyFor: [], noKanji: false }],
      senses: [
        {
          pos: [],
          misc: [],
          field: [],
          dialect: [],
          glosses: [gloss],
          info: [],
          onlyFor: [],
          crossReferences: [],
          antonyms: [],
          examples: []
        }
      ]
    })
    const bridge = createReviewBridge({
      database: Promise.resolve(client),
      pack: { entries: async () => ({ entries: new Map([[1358280, entry()]]) }) },
      now: () => new Date(clock.now)
    })
    try {
      let queue = await bridge.queue()
      assert.ok(queue.ok)
      assert.deepEqual(
        queue.cards.map((card) => [card.headword, card.meanings, card.isNew]),
        [['食べる', ['to eat'], true]]
      )
      assert.equal(queue.counts.newLimit, 20)
      const answered = await bridge.answer(randomUUID(), eat, 3)
      assert.ok(answered.ok)
      // The base pack is updated and the word is answered again: the exercise keeps
      // what it showed the first time. (The database thread here runs on the real
      // clock, so the snapshot is read directly rather than waiting for it to be due.)
      gloss = 'to consume'
      assert.ok((await bridge.answer(randomUUID(), eat, 1)).ok)
      const stored = a.engine.transaction((db) =>
        db
          .prepare('SELECT prompt_json FROM exercises')
          .all()
          .map((row) => JSON.parse(String(row.prompt_json)))
      )
      assert.deepEqual(stored, [{ headword: '食べる', reading: '食べる', meanings: ['to eat'] }])
      queue = await bridge.queue()
      assert.ok(queue.ok)
      assert.ok(queue.cards.every((card) => card.entryId !== eat || !card.isNew))
      assert.deepEqual(await bridge.answer(randomUUID(), randomUUID(), 3), {
        ok: false,
        code: 'not_found'
      })
      const offline = createReviewBridge({
        database: Promise.resolve(null),
        pack: { entries: async () => ({ entries: new Map() }) }
      })
      assert.deepEqual(await offline.queue(), { ok: false, code: 'database_unavailable' })
    } finally {
      await client.close()
    }
  }))
