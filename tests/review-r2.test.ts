import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { lineText, placeOf, put, readPart } from './folder-support'
import { sharedFolder } from './shared-folder'
import { openEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { createReviewStore } from '../src/main/database/review'
import { createWordsStore } from '../src/main/database/words'
import { createReviewOperations } from '../src/main/use-cases/review'
import { createWordOperations } from '../src/main/use-cases/words'
import { stableId, serveDatabase, type ServerPort } from '../src/main/database/worker'
import { connectDatabase } from '../src/main/database'
import { createReviewBridge } from '../src/main/review-bridge'
import { createWordsBridge } from '../src/main/words-bridge'
import { maskContext, parseExercise, type ExercisePrompt } from '../src/main/modules/review'
import type { ReviewKind } from '../src/shared/contracts/review'
import type { DictionaryEntry } from '../src/shared/contracts/dictionary'

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-r2-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
async function computer(root: string, name: string, libraryId?: string) {
  const clock = { at: new Date() }
  const engine = await openEngine({
    file: path.join(root, name, 'library.sqlite'),
    backupDirectory: path.join(root, name, 'backups'),
    deviceId: randomUUID(),
    newLibraryId: libraryId
  })
  const deps = { newId: randomUUID, now: () => clock.at, stableId }
  const words = createWordOperations({ ...deps, store: createWordsStore(engine) })
  const review = createReviewOperations({ ...deps, store: createReviewStore(engine) })
  const caller = { deviceId: engine.status.deviceId, libraryId: engine.status.libraryId }
  const save = (headword: string, reading: string, sourceId: number) => {
    clock.at = new Date(clock.at.getTime() + 1)
    const r = words.save(caller, {
      requestId: randomUUID(),
      entry: {
        language: 'ja',
        headword,
        reading,
        source: { kind: 'jmdict', sourceId, packDigest: 'a'.repeat(64) }
      }
    })
    assert.equal(r.kind, 'saved')
    if (r.kind !== 'saved') throw new Error('Save rejected')
    return r.entryId
  }
  const start = new Date(clock.at)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const dayStart = start.toISOString(),
    dayEnd = end.toISOString()
  const sessionId = randomUUID()
  let seq = 0
  const answer = (
    entryId: string,
    kind: ReviewKind = 'recall',
    prompt: ExercisePrompt = {
      version: 2,
      kind,
      headword: '食べる',
      reading: 'たべる',
      meanings: ['to eat'],
      example: null
    },
    extra: Record<string, unknown> = {}
  ) => {
    const input = {
      requestId: randomUUID(),
      entryId,
      kind,
      rating: 3,
      prompt,
      response: { sessionId, sequence: ++seq, dayStart, dayEnd, choiceId: null },
      ...extra
    }
    return { input, result: review.answer(caller, input) }
  }
  const count = (table: string) =>
    engine.transaction((db) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n))
  return { engine, review, words, caller, save, answer, count, dayStart, dayEnd, sessionId, clock }
}
test('R2: separate exercises, one word budget, preserved snapshots and append-only undo with receipts', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a')
    try {
      const eat = a.save('食べる', 'たべる', 1),
        drink = a.save('飲む', 'のむ', 2)
      assert.ok(a.review.settings(a.caller, 1).ok)
      for (const bad of [-1, 101, 1.2, NaN, '20'])
        assert.equal(a.review.settings(a.caller, bad).ok, false)
      const first = a.answer(eat)
      assert.equal(first.result.kind, 'answered')
      assert.deepEqual(a.review.answer(a.caller, first.input), first.result)
      assert.equal(a.review.answer(a.caller, { ...first.input, rating: 4 }).kind, 'rejected')
      const q = a.review.queue({ dayStart: a.dayStart, dayEnd: a.dayEnd, kind: 'recognition' })
      assert.deepEqual(
        q.fresh.map((i) => i.entryId),
        [eat],
        'a new modality of an introduced word remains available, new words do not'
      )
      assert.equal(q.counts.newToday, 1)
      assert.equal(
        q.fresh[0].introduced,
        true,
        'new exercise does not relabel an introduced word as a new word'
      )
      assert.equal(a.answer(drink).result.kind, 'rejected', 'submission enforces word budget too')
      assert.equal(
        a.review.answer(a.caller, {
          requestId: randomUUID(),
          entryId: drink,
          rating: 3,
          prompt: { headword: '飲む', reading: 'のむ', meanings: ['to drink'] }
        }).kind,
        'rejected',
        'the legacy ordinary answer route cannot bypass the same allowance'
      )
      const second = a.answer(eat, 'recognition')
      assert.equal(second.result.kind, 'answered')
      assert.equal(a.count('exercises'), 2)
      assert.equal(a.count('review_events'), 2)
      if (first.result.kind !== 'answered' || second.result.kind !== 'answered') return
      assert.equal(
        a.review.undo(a.caller, {
          sessionId: a.sessionId,
          requestId: randomUUID(),
          eventId: first.result.eventId
        }).ok,
        false,
        'only last active answer in this session'
      )
      const undo = {
        sessionId: a.sessionId,
        requestId: randomUUID(),
        eventId: second.result.eventId
      }
      assert.ok(a.review.undo(a.caller, undo).ok)
      assert.deepEqual(
        a.review.undo(a.caller, undo),
        a.review.undo(a.caller, undo),
        'lost-reply retry is idempotent'
      )
      assert.equal(a.count('review_events'), 2, 'original answers are retained')
      assert.equal(a.count('review_retractions'), 1)
      const undoFirst = {
        sessionId: a.sessionId,
        requestId: randomUUID(),
        eventId: first.result.eventId
      }
      assert.ok(a.review.undo(a.caller, undoFirst).ok)
      assert.equal(
        a.review.queue({ dayStart: a.dayStart, kind: 'recall' }).counts.newToday,
        0,
        'all effective answers gone frees word allowance'
      )
      assert.equal(a.review.queue({ dayStart: a.dayStart, kind: 'recall' }).counts.reviewedToday, 0)
      const changed = a.answer(eat, 'recall', {
        version: 2,
        kind: 'recall',
        headword: '食べる',
        reading: 'たべる',
        meanings: ['changed'],
        example: null
      })
      assert.equal(changed.result.kind, 'rejected', 'undo does not replace frozen question')
      assert.ok(a.answer(drink).result.kind === 'answered')
      const rows = a.review.stats({ days: [{ date: 'today', start: a.dayStart, end: a.dayEnd }] })
      assert.deepEqual(rows.days, [{ date: 'today', reviews: 1, newWords: 1 }])
      assert.equal(rows.ratings[3], 1)
    } finally {
      a.engine.close()
    }
  }))
test('R2: listening grades and atomic rollback preserve the actual selection', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a')
    try {
      const eat = a.save('食べる', 'たべる', 1)
      const prompt: ExercisePrompt = {
        version: 2,
        kind: 'listening',
        headword: '食べる',
        reading: 'たべる',
        meanings: ['to eat'],
        example: null,
        choices: [
          { id: eat, text: '食べる', reading: 'たべる' },
          { id: 'b', text: '飲む', reading: 'のむ' },
          { id: 'c', text: '買う', reading: 'かう' },
          { id: 'd', text: '読む', reading: 'よむ' }
        ],
        correctChoiceId: eat
      }
      assert.equal(
        a.answer(eat, 'listening', prompt, {
          rating: 4,
          response: {
            sessionId: a.sessionId,
            sequence: 1,
            dayStart: a.dayStart,
            dayEnd: a.dayEnd,
            choiceId: 'b'
          }
        }).result.kind,
        'rejected'
      )
      a.engine.transaction((db) =>
        db.exec(
          "CREATE TRIGGER fail_answer BEFORE INSERT ON review_events BEGIN SELECT RAISE(ABORT,'fixture'); END;"
        )
      )
      assert.throws(() =>
        a.answer(eat, 'listening', prompt, {
          response: {
            sessionId: a.sessionId,
            sequence: 2,
            dayStart: a.dayStart,
            dayEnd: a.dayEnd,
            choiceId: eat
          }
        })
      )
      assert.equal(a.count('exercises'), 0, 'question and event roll back together')
      assert.equal(a.count('operation_receipts'), 0)
      a.engine.transaction((db) => db.exec('DROP TRIGGER fail_answer'))
      const first = a.answer(eat, 'listening', prompt, {
        rating: 1,
        response: {
          sessionId: a.sessionId,
          sequence: 3,
          dayStart: a.dayStart,
          dayEnd: a.dayEnd,
          choiceId: 'b'
        }
      })
      assert.equal(first.result.kind, 'answered')
      const stored = a.engine.transaction((db) =>
        String(db.prepare('SELECT response_json FROM review_events').get()?.response_json)
      )
      assert.equal(JSON.parse(stored).choiceId, 'b')
    } finally {
      a.engine.close()
    }
  }))
test('R2: retractions may arrive before their answers; legacy answer and settings sync converge', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a'),
      b = await computer(root, 'b', a.engine.status.libraryId)
    const drive = sharedFolder(root)
    try {
      const eat = a.save('食べる', 'たべる', 1)
      const first = a.answer(eat)
      assert.equal(first.result.kind, 'answered')
      if (first.result.kind !== 'answered') return
      assert.ok(
        a.review.undo(a.caller, {
          sessionId: a.sessionId,
          requestId: randomUUID(),
          eventId: first.result.eventId
        }).ok
      )
      assert.ok(a.review.settings(a.caller, 0).ok)
      // Deliver the retraction before the exercise and answer.
      await drive.pass(a.engine)
      const { lines } = await readPart(drive.root)
      // B sees a partial copy from the drive. A keeps its own append-only log.
      const incoming = sharedFolder(path.join(root, 'b'))
      await incoming.folder(b.engine)
      const foreign = path.join(
        incoming.root,
        placeOf(b.engine.status.libraryId, 'learning/exercises')
      )
      const undo = lines.filter((line) => line.kind === 'review-retraction')
      const following = lines.filter((line) => line.kind !== 'review-retraction')
      assert.equal(undo.length, 1)
      assert.ok(lines.some((line) => line.kind === 'exercise'))
      assert.ok(lines.some((line) => line.kind === 'review-event'))
      await put(path.join(foreign, 'undo.jsonl'), undo[0].raw + '\n')
      await incoming.pass(b.engine)
      assert.equal(b.count('review_retractions'), 1)
      assert.equal(b.count('review_events'), 0)
      assert.equal(b.count('exercises'), 0)
      await put(
        path.join(foreign, 'answers.jsonl'),
        following.map((line) => line.raw).join('\n') + '\n'
      )
      await incoming.pass(b.engine)
      assert.equal(b.count('exercises'), 1, 'the exercise arrives after its retraction')
      assert.equal(b.count('review_retractions'), 1, 'the retraction is still there')
      for (const c of [a, b]) {
        const q = c.review.queue({ dayStart: a.dayStart, kind: 'recall' })
        assert.equal(q.counts.newToday, 0)
        assert.equal(q.counts.newLimit, 0)
        assert.equal(q.fresh.length, 0)
        assert.equal(c.count('review_events'), 1)
      }
      // A format-1 answer from an older backup has no response field.
      const legacyId = randomUUID()
      const data = a.engine.transaction((db) =>
        db.prepare('SELECT * FROM review_events LIMIT 1').get()!
      )
      const record = {
        kind: 'review-event',
        id: legacyId,
        change: randomUUID(),
        device: a.caller.deviceId,
        time: a.clock.at.toISOString(),
        format: 1,
        data: {
          exerciseId: data.exercise_id,
          rating: 3,
          reviewedAt: a.clock.at.toISOString(),
          scheduler: data.scheduler
        }
      }
      await put(
        path.join(
          drive.root,
          placeOf(a.engine.status.libraryId, 'learning/exercises/foreign-old.jsonl')
        ),
        lineText({ ...record, library: a.engine.status.libraryId }) + '\n'
      )
      const report = await drive.pass(a.engine)
      assert.deepEqual(report.skipped, [])
      assert.equal(report.other, true)
      assert.equal(
        a.engine.transaction(
          (db) =>
            db.prepare('SELECT response_json FROM review_events WHERE id=?').get(legacyId)
              ?.response_json
        ),
        null
      )
      assert.equal(a.review.queue({ dayStart: a.dayStart }).counts.reviewedToday, 1)
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))
test('R2: database 11 upgrades with backup and older clients refuse format 12', () =>
  fixture(async (root) => {
    const file = path.join(root, 'library.sqlite'),
      backupDirectory = path.join(root, 'backups'),
      deviceId = randomUUID()
    const old = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 11)
    })
    old.close()
    const current = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 12)
    })
    assert.equal(current.status.formatVersion, 12)
    current.close()
    assert.ok((await readdir(backupDirectory)).some((n) => n.includes('before-format-12')))
    await assert.rejects(
      openEngine({ file, backupDirectory, deviceId, migrations: migrations.slice(0, 11) }),
      /newer|Format 12/
    )
  }))
test('R2: safe context masking and invalid or ambiguous listening snapshots', () => {
  assert.equal(
    maskContext('ご飯を食べる。', '食べる', [{ text: '食べる', start: 3, end: 6 }]),
    'ご飯を［…］。'
  )
  assert.equal(maskContext('食べる食べる', '食べる', [{ text: '食べる', start: 0, end: 3 }]), null)
  assert.equal(maskContext('食べた', '食べる', []), null)
  assert.equal(
    parseExercise({ headword: '食べる', reading: 'たべる', meanings: [] }, 'recall'),
    null
  )
})

test('R2: host freezes issued questions, retries a committed answer and restores it on undo', () =>
  fixture(async (root) => {
    const a = await computer(root, 'a')
    const words = [
      ['食べる', 'たべる', 'to eat'],
      ['飲む', 'のむ', 'to drink'],
      ['買う', 'かう', 'to buy'],
      ['読む', 'よむ', 'to read']
    ]
    const ids = words.map(([headword, reading], i) => a.save(headword, reading, i + 1))
    let changed = false
    const entries = new Map(
      words.map(([headword, reading, meaning], i): [number, DictionaryEntry] => [
        i + 1,
        {
          sourceId: i + 1,
          common: true,
          writings: [{ text: headword, common: true, info: [] }],
          readings: [{ text: reading, common: true, info: [], onlyFor: [], noKanji: false }],
          senses: [
            {
              pos: [],
              misc: [],
              field: [],
              dialect: [],
              glosses: [meaning],
              info: [],
              onlyFor: [],
              crossReferences: [],
              antonyms: [],
              examples: []
            }
          ]
        }
      ])
    )
    const pack = {
      entries: async () => ({
        entries: new Map(
          [...entries].map(([key, value]) => [
            key,
            changed
              ? {
                  ...value,
                  senses: value.senses.map((s) => ({ ...s, glosses: ['changed meaning'] }))
                }
              : value
          ])
        )
      })
    }
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, a.engine)
    const client = connectDatabase(port1, a.engine.status, once(port1, 'close'))
    let drop = true
    const flaky = new Proxy(client, {
      get(target, key) {
        if (key !== 'call') return Reflect.get(target, key)
        return async (command: string, input: unknown) => {
          const result = await Reflect.apply(target.call, target, [command, input])
          if (command === 'review.answer' && drop) {
            drop = false
            throw new Error('fixture: lost committed reply')
          }
          return result
        }
      }
    })
    const wordApi = createWordsBridge({ database: Promise.resolve(client), pack })
    const bridge = createReviewBridge({
      database: Promise.resolve(flaky),
      pack,
      words: wordApi,
      analyze: async (text) => ({
        ok: true,
        text,
        tokens: [
          {
            text: '食べる',
            base: '食べる',
            reading: 'タベル',
            pos: '動詞',
            start: 3,
            end: 6,
            known: true,
            forms: ['食べる']
          }
        ]
      })
    })
    try {
      const saved = a.words.saveExamples(a.caller, {
        requestId: randomUUID(),
        target: { kind: 'entry', entryId: ids[0] },
        addToWords: false,
        model: 'fixture',
        examples: [{ ja: 'ご飯を食べる。', reading: null, zh: null, edited: false }]
      })
      assert.ok(saved.ok)
      const opened = await bridge.begin()
      assert.ok(opened.ok)
      if (!opened.ok) return
      assert.ok((await bridge.settings(1)).ok)
      const q = await bridge.queue({ sessionId: opened.sessionId, kind: 'recall', examples: true })
      assert.ok(q.ok)
      if (!q.ok) return
      assert.equal(q.cards[0].headword, '食べる')
      assert.equal(q.cards[0].example?.masked, 'ご飯を［…］。')
      const skipped = await bridge.queue({
        sessionId: opened.sessionId,
        kind: 'recall',
        examples: true,
        skipCardId: q.cards[0].cardId
      })
      assert.ok(skipped.ok)
      if (skipped.ok)
        assert.equal(
          skipped.cards[0].headword,
          '飲む',
          'skipping with a one-word allowance can show another unintroduced word'
        )
      await bridge.queue({
        sessionId: opened.sessionId,
        kind: 'recall',
        examples: true,
        resetSkipped: true
      })
      const input = {
        sessionId: opened.sessionId,
        cardId: q.cards[0].cardId!,
        requestId: randomUUID(),
        rating: 3 as const
      }
      assert.equal((await bridge.submit(input)).ok, false)
      assert.equal(a.count('review_events'), 1)
      changed = true
      assert.ok(
        (await bridge.submit(input)).ok,
        'same prepared payload survives lost database reply'
      )
      assert.equal(a.count('review_events'), 1)
      assert.equal((await bridge.submit({ ...input, rating: 4 })).ok, false)
      const undone = await bridge.undo(opened.sessionId, randomUUID())
      assert.ok(undone.ok)
      const restored = await bridge.queue({
        sessionId: opened.sessionId,
        kind: 'recall',
        examples: false
      })
      assert.ok(restored.ok)
      if (restored.ok)
        assert.deepEqual(restored.cards[0].meanings, ['to eat'], 'undo keeps frozen prompt')
      await bridge.end(opened.sessionId)
      assert.equal((await bridge.submit(input)).ok, false, 'closed sessions cannot submit')
      changed = false
      const next = await bridge.begin()
      assert.ok(next.ok)
      if (!next.ok) return
      const listen = await bridge.queue({
        sessionId: next.sessionId,
        kind: 'listening',
        examples: false
      })
      assert.ok(listen.ok)
      if (listen.ok) {
        assert.equal(listen.cards[0].choices?.length, 4)
        assert.equal(listen.cards[0].example, null)
      }
    } finally {
      await client.close()
    }
  }))
