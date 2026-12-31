import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder } from './shared-folder'
import { openEngine } from '../src/main/database/connection'
import { createWordsStore } from '../src/main/database/words'
import { createResourceStore } from '../src/main/database/resources'
import { serveDatabase, stableId } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { connectDatabase } from '../src/main/database'
import { createWordOperations } from '../src/main/use-cases/words'
import { createResourceOperations } from '../src/main/use-cases/resources'
import { createWordsBridge } from '../src/main/words-bridge'
import type { DictionaryEntry } from '../src/shared/contracts/dictionary'

// Saved words, excerpts and encounters (0086). Plain Node with real SQLite files.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-words-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function computer(directory: string, name: string, join?: string) {
  const engine = await openEngine({
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const words = createWordOperations({
    store: createWordsStore(engine),
    newId: randomUUID,
    now: () => new Date(),
    stableId
  })
  const caller = { libraryId: engine.status.libraryId, deviceId: engine.status.deviceId }
  return { engine, words, caller }
}

const digest = 'a'.repeat(64)
const taberu = {
  language: 'ja',
  headword: '食べる',
  reading: 'たべる',
  source: { kind: 'jmdict', sourceId: 1358280, packDigest: digest }
}
const excerpt = (text: string, page = 3) => ({
  resourceId: 'resource-1',
  assetId: 'asset-1',
  assetSize: 1234,
  anchor: { kind: 'pdf-text', page, text, rects: [[0.1, 0.2, 0.3, 0.04]] }
})

test('stable IDs look like UUIDs and depend only on their parts', () => {
  const id = stableId(['entry', 'library', 'jmdict', '1358280'])
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(stableId(['entry', 'library', 'jmdict', '1358280']), id)
  assert.notEqual(stableId(['entry', 'library', 'jmdict', '1358281']), id)
  assert.notEqual(stableId(['entry', 'other', 'jmdict', '1358280']), id)
})

test('saving words: one entry per JMdict word, retries change nothing, encounters add up', () =>
  withTemp(async (directory) => {
    const { engine, words, caller } = await computer(directory, 'A')
    try {
      const first = words.save(caller, {
        requestId: 'request-0001',
        entry: taberu,
        excerpt: excerpt('ご飯を食べる')
      })
      assert.equal(first.kind, 'saved')
      assert.ok(first.kind === 'saved')
      // The same action again (e.g. a lost reply) creates nothing new.
      assert.deepEqual(
        words.save(caller, {
          requestId: 'request-0001',
          entry: taberu,
          excerpt: excerpt('ご飯を食べる')
        }),
        first
      )
      // Meeting the word again in another place is a second encounter, same entry.
      const second = words.save(caller, {
        requestId: 'request-0002',
        entry: taberu,
        excerpt: excerpt('パンを食べる', 7)
      })
      assert.ok(second.kind === 'saved' && second.entryId === first.entryId)
      const listed = words.list()
      assert.deepEqual(
        listed.map((word) => [word.headword, word.reading, word.encounters]),
        [['食べる', 'たべる', 2]]
      )
      const detail = words.detail(first.entryId)!
      assert.equal(detail.saved, true)
      assert.deepEqual(
        detail.encounters.map((item) => [
          item.text,
          item.anchor.kind === 'pdf-text' && item.anchor.page
        ]),
        [
          ['パンを食べる', 7],
          ['ご飯を食べる', 3]
        ]
      )
      assert.deepEqual(words.savedSources(caller, [1358280, 99]), [
        { sourceId: 1358280, entryId: first.entryId }
      ])

      // Removing from the list keeps the entry and its encounters (0061).
      assert.deepEqual(words.unsave(caller, first.entryId), { kind: 'removed' })
      assert.deepEqual(words.list(), [])
      assert.equal(words.detail(first.entryId)!.saved, false)
      assert.equal(words.detail(first.entryId)!.encounters.length, 2)
      assert.deepEqual(words.savedSources(caller, [1358280]), [])
      assert.deepEqual(words.unsave(caller, first.entryId), {
        kind: 'rejected',
        reason: 'not_found'
      })
      words.save(caller, { requestId: 'request-0003', entry: taberu })
      assert.deepEqual(
        words.list().map((word) => word.encounters),
        [2]
      )

      // A word not in the base pack is kept as its own entry, one per action.
      const loose = { language: 'ja', headword: 'ぴえん', reading: 'ぴえん', source: null }
      const a = words.save(caller, { requestId: 'request-0004', entry: loose })
      const b = words.save(caller, { requestId: 'request-0005', entry: loose })
      assert.ok(a.kind === 'saved' && b.kind === 'saved' && a.entryId !== b.entryId)

      // An excerpt alone, and the full list of excerpts.
      assert.equal(words.saveExcerpt(caller, 'request-0006', excerpt('ただの文')).kind, 'saved')
      assert.equal(words.saveExcerpt(caller, 'request-0006', excerpt('ただの文')).kind, 'saved')
      assert.deepEqual(
        words
          .excerpts()
          .map((item) => item.text)
          .sort(),
        ['ご飯を食べる', 'ただの文', 'パンを食べる'].sort()
      )

      for (const bad of [
        { requestId: 'x', entry: taberu },
        { requestId: 'request-0007', entry: { ...taberu, language: 'en' } },
        { requestId: 'request-0007', entry: { ...taberu, headword: 'x'.repeat(101) } },
        {
          requestId: 'request-0007',
          entry: { ...taberu, source: { kind: 'jmdict', sourceId: 0, packDigest: digest } }
        },
        {
          requestId: 'request-0007',
          entry: taberu,
          excerpt: { ...excerpt('x'), anchor: { kind: 'pdf-page', page: 1 } }
        },
        { requestId: 'request-0007', entry: taberu, excerpt: { ...excerpt('x'), assetId: '../x' } }
      ])
        assert.equal(words.save(caller, bad).kind, 'rejected', JSON.stringify(bad))
      const dirty = engine.transaction((db) =>
        ['language_entries', 'entry_saves', 'excerpts', 'encounters'].map((table) =>
          Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE dirty = 1`).get()?.n)
        )
      )
      assert.deepEqual(dirty, [3, 3, 3, 2], 'all of it waits to sync')
    } finally {
      engine.close()
    }
  }))

test('two computers saving the same word offline end up with one entry after sync', () =>
  withTemp(async (directory) => {
    const a = await computer(directory, 'A')
    const b = await computer(directory, 'B', a.engine.status.libraryId)
    const { pass } = sharedFolder(directory)
    try {
      const onA = a.words.save(a.caller, {
        requestId: 'request-a001',
        entry: taberu,
        excerpt: excerpt('A で読んだ')
      })
      const onB = b.words.save(b.caller, {
        requestId: 'request-b001',
        entry: taberu,
        excerpt: excerpt('B で読んだ')
      })
      assert.ok(onA.kind === 'saved' && onB.kind === 'saved')
      assert.equal(onA.entryId, onB.entryId, 'the same JMdict word has the same ID everywhere')
      await pass(a.engine)
      await pass(b.engine)
      await pass(a.engine)
      for (const side of [a, b]) {
        assert.deepEqual(
          side.words.list().map((word) => [word.headword, word.encounters]),
          [['食べる', 2]]
        )
        const count = side.engine.transaction((db) =>
          Number(db.prepare('SELECT count(*) AS n FROM language_entries').get()?.n)
        )
        assert.equal(count, 1)
      }
      // Removing on one computer reaches the other.
      a.words.unsave(a.caller, onA.entryId)
      await pass(a.engine)
      await pass(b.engine)
      assert.deepEqual(b.words.list(), [])
      assert.equal(b.words.detail(onA.entryId)!.encounters.length, 2, 'encounters stay')
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))

test('the host bridge adds meanings from the base pack and resource names', () =>
  withTemp(async (directory) => {
    const { engine } = await computer(directory, 'A')
    const resources = createResourceOperations({
      store: createResourceStore(engine),
      newId: randomUUID,
      now: () => new Date()
    })
    const registered = resources.register(engine.status.deviceId, [
      { relativePath: '第一课/课本.pdf', name: '课本.pdf', kind: 'pdf', size: 1234 }
    ])
    assert.ok(registered.kind === 'registered')
    const { resourceId, assetId } = registered.registered[0]
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const dictionaryEntry: DictionaryEntry = {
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
          glosses: ['to eat'],
          info: [],
          onlyFor: [],
          crossReferences: [],
          antonyms: [],
          examples: []
        }
      ]
    }
    const bridge = createWordsBridge({
      database: Promise.resolve(client),
      pack: {
        entries: async (ids) => ({
          entries: new Map(ids.includes(1358280) ? [[1358280, dictionaryEntry]] : [])
        })
      }
    })
    try {
      const saved = await bridge.save({
        requestId: 'request-0001',
        entry: taberu as never,
        excerpt: {
          resourceId,
          assetId,
          assetSize: 1234,
          anchor: excerpt('ご飯を食べる').anchor as never
        }
      })
      assert.ok(saved.ok)
      const list = await bridge.list()
      assert.deepEqual(list.ok && list.words.map((word) => [word.headword, word.gloss]), [
        ['食べる', 'to eat']
      ])
      const detail = await bridge.detail(saved.entryId)
      assert.ok(detail.ok)
      assert.equal(detail.word.dictionary?.senses[0].glosses[0], 'to eat')
      assert.deepEqual(
        detail.word.encounters.map((item) => [item.text, item.resourceName, item.sameVersion]),
        [['ご飯を食べる', '课本.pdf', true]]
      )
      assert.deepEqual(await bridge.detail('missing'), { ok: false, code: 'not_found' })
      assert.deepEqual(await bridge.savedSources([1358280]), [
        { sourceId: 1358280, entryId: saved.entryId }
      ])
      const offline = createWordsBridge({
        database: Promise.resolve(null),
        pack: { entries: async () => ({ entries: new Map() }) }
      })
      assert.deepEqual(await offline.list(), { ok: false, code: 'database_unavailable' })
    } finally {
      await client.close()
    }
  }))
