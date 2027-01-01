import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createLibraryTools, type WeakWords } from '../src/main/ai/library-tools'
import { htmlText, readToolRequest, validChatRequest } from '../src/main/modules/ai'
import { openEngine } from '../src/main/database/connection'
import { createReviewStore } from '../src/main/database/review'
import { createWordsStore } from '../src/main/database/words'
import { createReviewOperations } from '../src/main/use-cases/review'
import { createWordOperations } from '../src/main/use-cases/words'
import { stableId } from '../src/main/database/worker'
import { savedMessage } from '../src/main/use-cases/chats'
import type { DictionaryEntry } from '../src/shared/contracts/dictionary'
import { utf16Prefix } from '../src/renderer/src/features/reader/text-limit'

// 0118 ①: more read tools for the assistant. All of them only read.

test('read tool arguments: new tools accepted, extra or oversized arguments refused', () => {
  assert.deepEqual(readToolRequest('lookup_dictionary', { query: '食べた' }), {
    name: 'lookup_dictionary',
    query: '食べた'
  })
  assert.equal(readToolRequest('lookup_dictionary', { query: ' ' }), null)
  assert.deepEqual(readToolRequest('review_overview', {}), { name: 'review_overview' })
  assert.equal(readToolRequest('review_overview', { all: true }), null)
  assert.deepEqual(readToolRequest('read_current_page', {}), { name: 'read_current_page' })
  assert.deepEqual(readToolRequest('list_excerpts', { query: '' }), {
    name: 'list_excerpts',
    query: ''
  })
  assert.ok(readToolRequest('analyze_japanese', { text: 'あ'.repeat(2000) }))
  assert.equal(readToolRequest('analyze_japanese', { text: 'あ'.repeat(2001) }), null)
  assert.equal(readToolRequest('list_library_files', { query: '', root: 'C:/' }), null)
  assert.equal(readToolRequest('toString', {}), null)
  assert.equal(readToolRequest('__proto__', {}), null)
})

test('dictionary HTML becomes plain text without scripts, styles or markup', () => {
  const plain = htmlText(
    '<style>.a{color:red}</style><script>alert(1)</script><b>食べる</b><br>to eat &amp; drink&#12354;<!-- x -->',
    100
  )
  assert.equal(plain.text, '食べる\nto eat & drink' + 'あ')
  assert.equal(plain.truncated, false)
  const long = htmlText('<p>' + '字'.repeat(50) + '</p>', 10)
  assert.equal(long.text, '字'.repeat(10))
  assert.equal(long.truncated, true)
})

test('the reader page travels with a request only within its limits', () => {
  const request = {
    turnId: 'page-test',
    purpose: 'chat' as const,
    turns: [{ role: 'user' as const, content: '这页讲什么' }]
  }
  assert.ok(
    validChatRequest({ ...request, readerPage: { sourceName: '教材.pdf', page: 3, text: '本文' } })
  )
  assert.ok(
    !validChatRequest({ ...request, readerPage: { sourceName: '教材.pdf', page: 0, text: '' } })
  )
  assert.ok(
    !validChatRequest({
      ...request,
      readerPage: { sourceName: '教材.pdf', page: 3, text: 'あ'.repeat(20_001) }
    })
  )
  assert.ok(
    !validChatRequest({
      ...request,
      readerPage: { sourceName: '教材.pdf', page: 3, text: '', path: 'C:/secret.pdf' }
    })
  )
})

test('saved conversations keep the new kinds of looked-up data and drop unknown ones', () => {
  const message = savedMessage({
    role: 'assistant',
    content: '回答',
    purpose: 'chat',
    state: 'done',
    consulted: [
      { kind: 'dictionary', id: '食べる', title: '食べる' },
      { kind: 'review', id: 'review', title: '' },
      { kind: 'secret', id: 'x', title: 'x' }
    ]
  })
  assert.deepEqual(
    message?.consulted?.map((source) => source.kind),
    ['dictionary', 'review']
  )
})

const entry: DictionaryEntry = {
  sourceId: 1,
  common: true,
  writings: [{ text: '食べる', common: true, info: [] }],
  readings: [{ text: 'たべる', common: true, info: [], onlyFor: [], noKanji: false }],
  senses: [
    {
      pos: [{ code: 'v1', label: 'Ichidan verb' }],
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

function tools(
  weak: WeakWords | null = null,
  list = async (): Promise<readonly { name: string; kind: string }[]> => [
    { name: '教材-第1课.pdf', kind: 'pdf' },
    { name: '1.mp3', kind: 'audio' }
  ]
) {
  return createLibraryTools({
    words: {
      list: async () => ({ ok: true, words: [] }),
      detail: async () => ({ ok: false, code: 'not_found' }),
      excerpts: async () => ({
        ok: true,
        excerpts: [
          {
            excerptId: 'private-excerpt-1',
            text: '古い文',
            createdAt: '2026-01-01T00:00:00.000Z',
            anchor: { kind: 'pdf-text', page: 2, text: '古い文', rects: [] },
            resourceId: 'private-resource',
            assetId: 'private-asset',
            resourceName: '教材.pdf',
            edition: 'a'.repeat(64)
          },
          {
            excerptId: 'private-excerpt-2',
            text: '新しい文',
            createdAt: '2026-02-01T00:00:00.000Z',
            anchor: { kind: 'pdf-text', page: 5, text: '新しい文', rects: [] },
            resourceId: 'private-resource',
            assetId: 'private-asset',
            resourceName: '教材.pdf',
            edition: 'a'.repeat(64)
          }
        ]
      })
    },
    notes: {
      list: async () => ({ kind: 'unresolved', reason: 'database_unavailable' }),
      read: async () => ({ kind: 'missing', changeCursor: 0 })
    },
    dictionary: {
      lookup: async (query) => ({
        ok: true,
        query,
        entries: [entry],
        more: false,
        packInstalled: true,
        dictionaries: [
          {
            id: 'private-dictionary-id',
            title: '大辞林',
            entries: [{ key: '食べる', html: '<div>たべる<script>x()</script></div>' }],
            styles: ['private.css'],
            style: null
          }
        ],
        forms: [
          { text: '食べた', kind: 'original' },
          { text: '食べる', kind: 'base' }
        ]
      }),
      analyze: async (text) => ({
        ok: true,
        text,
        tokens: [
          {
            text: '食べた',
            base: '食べる',
            reading: 'タベタ',
            pos: '動詞',
            start: 0,
            end: 3,
            known: true,
            forms: ['食べる']
          }
        ]
      })
    },
    review: {
      queue: async () => ({
        ok: true,
        cards: [],
        counts: { due: 3, newAvailable: 4, reviewedToday: 5, newToday: 1, newLimit: 20 },
        nextDue: null
      }),
      stats: async () => ({
        ok: true,
        stats: { days: [], ratings: { 1: 1, 2: 0, 3: 4, 4: 0 }, timeZone: 'Asia/Tokyo' }
      }),
      weak: async () => weak
    },
    list
  })
}

test('read tools return only learning fields: no local IDs, paths, styles or scripts', async () => {
  const read = tools({
    saved: 2,
    answered: 1,
    words: [
      {
        entryId: 'w',
        headword: '食べる',
        reading: 'たべる',
        answers: 3,
        again: 2,
        lastReview: '2026-01-01T00:00:00.000Z'
      }
    ],
    truncated: false
  })
  const dictionary = await read({ name: 'lookup_dictionary', query: '食べた' })
  const text = JSON.stringify(dictionary)
  assert.ok(text.includes('to eat') && text.includes('大辞林') && text.includes('たべる'))
  assert.ok(!text.includes('script') && !text.includes('private'))
  assert.deepEqual(dictionary.sources, [{ kind: 'dictionary', id: '食べた', title: '食べた' }])

  const analysis = await read({ name: 'analyze_japanese', text: '食べた' })
  assert.deepEqual((analysis.data as { tokens: unknown[] }).tokens, [
    { text: '食べた', base: '食べる', reading: 'タベタ', pos: '動詞' }
  ])

  const review = await read({ name: 'review_overview' })
  const overview = review.data as Record<string, unknown>
  assert.equal(overview.dueNow, 3)
  assert.deepEqual(overview.todayRatings, { again: 1, hard: 0, good: 4, easy: 0 })
  assert.equal((overview.mostForgotten as unknown[]).length, 1)

  const excerpts = await read({ name: 'list_excerpts', query: '' })
  assert.deepEqual(
    (excerpts.data as { excerpts: { text: string; page: number }[] }).excerpts.map((item) => [
      item.text,
      item.page
    ]),
    [
      ['新しい文', 5],
      ['古い文', 2]
    ]
  )
  assert.ok(!JSON.stringify(excerpts).includes('private'))
  const filtered = await read({ name: 'list_excerpts', query: '古い' })
  assert.equal((filtered.data as { excerpts: unknown[] }).excerpts.length, 1)

  const files = await read({ name: 'list_library_files', query: '教材' })
  assert.deepEqual(files.data, {
    files: [{ name: '教材-第1课.pdf', kind: 'pdf' }],
    truncated: false
  })
  assert.ok(!JSON.stringify(files).includes('path'))

  const none = await read({ name: 'read_current_page' })
  assert.deepEqual(none.data, { error: 'no_page_open' })
  const page = await read(
    { name: 'read_current_page' },
    {
      sourceName: '第1课.pdf',
      page: 4,
      text: '本文'
    }
  )
  assert.deepEqual(page.data, { file: '第1课.pdf', page: 4, text: '本文', empty: false })
})

test('a tool whose module is missing answers unavailable instead of failing', async () => {
  const read = createLibraryTools({
    words: {
      list: async () => ({ ok: true, words: [] }),
      detail: async () => ({ ok: false, code: 'not_found' })
    },
    notes: {
      list: async () => ({ kind: 'unresolved', reason: 'x' }),
      read: async () => ({ kind: 'missing', changeCursor: 0 })
    }
  })
  for (const request of [
    { name: 'lookup_dictionary', query: 'a' },
    { name: 'review_overview' },
    { name: 'list_excerpts', query: '' },
    { name: 'list_library_files', query: '' }
  ] as const)
    assert.deepEqual((await read(request)).data, { error: 'unavailable' })
  assert.deepEqual((await tools(null)({ name: 'review_overview' })).data, { error: 'unavailable' })
})

test('weak words: most "again" answers first, retracted answers ignored, nothing written', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-ap-weak-'))
  const engine = await openEngine({
    file: path.join(root, 'library.sqlite'),
    backupDirectory: path.join(root, 'backups'),
    deviceId: randomUUID()
  })
  try {
    let tick = Date.parse('2026-03-01T00:00:00.000Z')
    const deps = { newId: randomUUID, now: () => new Date((tick += 1000)), stableId }
    const words = createWordOperations({ ...deps, store: createWordsStore(engine) })
    const review = createReviewOperations({ ...deps, store: createReviewStore(engine) })
    const caller = { deviceId: engine.status.deviceId, libraryId: engine.status.libraryId }
    const save = (headword: string, reading: string, sourceId: number) => {
      const result = words.save(caller, {
        requestId: randomUUID(),
        entry: {
          language: 'ja',
          headword,
          reading,
          source: { kind: 'jmdict', sourceId, packDigest: 'a'.repeat(64) }
        }
      })
      if (result.kind !== 'saved') throw new Error('save rejected')
      return result.entryId
    }
    const prompt = {
      version: 1,
      headword: 'x',
      reading: 'x',
      meanings: ['x']
    }
    const answer = (entryId: string, rating: number) =>
      assert.equal(
        review.answer(caller, { requestId: randomUUID(), entryId, rating, prompt }).kind,
        'answered'
      )
    const eat = save('食べる', 'たべる', 1)
    const drink = save('飲む', 'のむ', 2)
    const sleep = save('寝る', 'ねる', 3)
    save('見る', 'みる', 4)
    answer(eat, 1)
    answer(eat, 1)
    answer(eat, 3)
    answer(drink, 1)
    answer(drink, 3)
    answer(sleep, 3)
    const changes = () =>
      engine.transaction(
        (db) =>
          Number(db.prepare('SELECT count(*) AS n FROM review_events').get()?.n) +
          Number(db.prepare('SELECT count(*) AS n FROM exercises').get()?.n)
      )
    const before = changes()
    const result = review.weak({ limit: 1 })
    assert.equal(result.saved, 4)
    assert.equal(result.answered, 3)
    assert.deepEqual(
      result.words.map((word) => [word.headword, word.again, word.answers]),
      [['食べる', 2, 3]]
    )
    assert.equal(result.truncated, true)
    assert.deepEqual(
      review.weak({ limit: 10 }).words.map((word) => word.headword),
      ['食べる', '飲む']
    )
    assert.equal(changes(), before)
  } finally {
    engine.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('the reader page is cut the way the main process counts, never inside a character', () => {
  assert.equal(utf16Prefix('abc', 5), 'abc')
  assert.equal(utf16Prefix('ab𠮟', 3), 'ab')
  assert.equal(utf16Prefix('ab𠮟', 4), 'ab𠮟')
  const page = utf16Prefix('𠮟'.repeat(15_000), 20_000)
  assert.ok(page.length <= 20_000)
  assert.ok(
    validChatRequest({
      turnId: 'page-utf16',
      purpose: 'chat',
      turns: [{ role: 'user', content: '这页讲什么' }],
      readerPage: { sourceName: 'x.pdf', page: 1, text: page }
    })
  )
})

test('list_library_files uses recorded names and kinds without exposing a path', async () => {
  const path = await import('node:path')
  const { put, withWorld } = await import('./folder-support')
  const { usingFiles } = await import('./library-files-support')
  await withWorld(async (world) => {
    const a = await world.computer('A')
    const confidential = path.join(a.directory, 'private-user-folder', 'recorded.pdf')
    await put(confidential, 'book bytes')
    await put(a.part('files/pdf/' + world.newId() + '/orphan.pdf'), 'unrecorded')
    await usingFiles(a, async ({ imports, client }) => {
      const result = await imports.start([{ source: confidential }], () => {})
      assert.equal(result.done.length, 1)
      const read = tools(null, async () =>
        (await client.call('resources.list', null)).map((asset) => ({
          ...asset,
          name: asset.resourceName
        }))
      )
      const listed = await read({ name: 'list_library_files', query: '' })
      assert.deepEqual(listed.data, {
        files: [{ name: 'recorded.pdf', kind: 'pdf' }],
        truncated: false
      })
      assert.ok(!JSON.stringify(listed).includes('private-user-folder'))
      assert.ok(!JSON.stringify(listed).includes('files/pdf/'))
      assert.deepEqual((await read({ name: 'list_library_files', query: 'ORPHAN' })).data, {
        files: [],
        truncated: false
      })
    })
  })
})
