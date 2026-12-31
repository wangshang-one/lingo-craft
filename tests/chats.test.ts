import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import {
  chatToSave,
  savedMessage,
  storedRecords,
  validRetention
} from '../src/main/use-cases/chats'
import { openChatFiles, type StoredAttachment } from '../src/main/chats/chat-files'
import { createChatService } from '../src/main/chats/chat-service'
import { createAttachmentHost } from '../src/main/ai/attachments'
import { CHAT_LIMITS, DEFAULT_CHAT_RETENTION, type ChatsApi } from '../src/shared/contracts/chats'

// 0110: saved assistant conversations, on this computer only.

const DAY = 24 * 60 * 60 * 1000

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-chats-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const user = (content: string) => ({ role: 'user', content, purpose: 'chat', state: 'done' })
const answer = (content: string) => ({
  role: 'assistant',
  content,
  purpose: 'chat',
  state: 'done',
  model: 'gpt-6.1-sol',
  target: 'chatgpt'
})
const saved = (id: string, ...contents: string[]) => {
  const result = chatToSave({
    id,
    items: contents.flatMap((content) => [user(content), answer(`答：${content}`)])
  })
  assert.equal(result.kind, 'ok')
  return result.kind === 'ok' ? result.chat : (null as never)
}

test('only known fields of the right type are kept; unsafe links are dropped', () => {
  const message = savedMessage({
    ...answer('答え'),
    secret: 'sk-should-not-be-kept',
    contexts: [
      {
        id: 'x',
        kind: 'selection',
        text: '食べる',
        sourceName: '課本.pdf',
        page: 3,
        anchor: { a: 1 }
      },
      { kind: 'file', text: 'no' }
    ],
    webSources: [
      { url: 'https://news.example.jp/a', title: 'A' },
      { url: 'javascript:alert(1)', title: 'bad' }
    ],
    webSearches: 2,
    webSearch: true,
    examples: { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }], note: '' },
    proposals: [{ kind: 'run' }, { kind: 'note', note: { title: 't', text: 'b', noteId: null } }],
    proposalStatuses: ['failed', 'completed']
  })
  assert.ok(message)
  assert.equal((message as unknown as Record<string, unknown>).secret, undefined)
  // Attachments are kept on questions only, without the reader position.
  const question = savedMessage({
    ...user('これは？'),
    contexts: [
      {
        id: 'x',
        kind: 'selection',
        text: '食べる',
        sourceName: '課本.pdf',
        page: 3,
        anchor: { a: 1 }
      },
      { kind: 'file', text: 'no' }
    ]
  })
  assert.deepEqual(question?.contexts, [
    { kind: 'selection', text: '食べる', sourceName: '課本.pdf', page: 3 }
  ])
  assert.equal(message.contexts, undefined)
  assert.deepEqual(message.webSources, [{ url: 'https://news.example.jp/a', title: 'A' }])
  assert.equal(message.webSearches, 2)
  assert.equal(message.proposals?.length, 1)
  assert.deepEqual(message.proposalStatuses, ['completed'])
  for (const bad of [
    null,
    { ...user('x'), role: 'system' },
    { ...user('x'), state: 'streaming' },
    { ...user('x'), content: 5 },
    { ...user('x'), purpose: 'run' }
  ])
    assert.equal(savedMessage(bad), null, JSON.stringify(bad))
})

test('a conversation is refused when empty of questions, too long or too large', () => {
  const ok = chatToSave({ id: 'c1', items: [user('  一つ目の  質問\n です  '), answer('a')] })
  assert.ok(ok.kind === 'ok')
  if (ok.kind === 'ok') assert.equal(ok.chat.title, '一つ目の 質問 です')
  const long = chatToSave({ id: 'c1', items: [user('長'.repeat(200))] })
  assert.ok(long.kind === 'ok' && Array.from(long.chat.title).length === CHAT_LIMITS.titleLength)
  assert.deepEqual(chatToSave({ id: 'c1', items: [answer('a')] }), {
    kind: 'rejected',
    reason: 'invalid_request'
  })
  assert.deepEqual(chatToSave({ id: '../x', items: [user('q')] }), {
    kind: 'rejected',
    reason: 'invalid_request'
  })
  // Only the offered options; null = keep for good.
  for (const value of [1, 7, 30, 182, 365, null]) assert.equal(validRetention(value), true)
  for (const value of [0, 2, 31, 3650, -1, '30', undefined])
    assert.equal(validRetention(value), false)
})

test('saved conversations: newest activity first, listing changes nothing, delete and clear', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-11-15T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      assert.equal(files.retention(), DEFAULT_CHAT_RETENTION)
      files.save(saved('a', '一'))
      clock += 1000
      files.save(saved('b', '二'))
      clock += 1000
      // Continuing a conversation moves it to the top and keeps its first title.
      files.save(saved('a', '一', '三'))
      assert.deepEqual(
        files.list().map((chat) => [chat.id, chat.title, chat.messages]),
        [
          ['a', '一', 4],
          ['b', '二', 2]
        ]
      )
      const before = files.list()
      clock += DAY
      files.open('b')
      assert.deepEqual(files.list(), before, 'reading never changes activity')
      assert.equal(files.open('a')?.items.at(-1)?.content, '答：三')
      assert.equal(files.open('missing'), null)
      assert.equal(files.remove('b'), true)
      assert.equal(files.remove('b'), false)
      assert.deepEqual(files.clear(['a', 'b']), ['a'])
      assert.deepEqual(files.list(), [])
    } finally {
      files.close()
    }
  }))

test('retention removes conversations without activity; shortening asks with a count first', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-01-01T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.save(saved('old', '古い'))
      clock += 20 * DAY
      files.save(saved('recent', '新しい'))
      clock += 15 * DAY
      // Spec B1: by default nothing expires until the user chooses a period.
      assert.equal(files.retention(), null)
      assert.equal(files.prune(), 0)
      // A period the user chose is kept as chosen (also a stored 30 days).
      assert.deepEqual(files.setRetention(30, files.previewRetention(30)), ['old'])
      assert.equal(files.retention(), 30)
      assert.equal(files.prune(), 0)
      assert.deepEqual(
        files.list().map((chat) => chat.id),
        ['recent']
      )
      // A shorter period: the preview names them without deleting.
      assert.deepEqual(files.previewRetention(7), ['recent'])
      assert.equal(files.list().length, 1)
      assert.deepEqual(files.setRetention(7, ['recent']), ['recent'])
      assert.equal(files.retention(), 7)
      // Kept for good: nothing expires, the setting survives reopening.
      files.save(saved('kept', '永久'))
      assert.equal(files.setRetention(null, []).length, 0)
      clock += 3650 * DAY
      assert.equal(files.prune(), 0)
    } finally {
      files.close()
    }
    const reopened = await openChatFiles(root, { now: () => clock })
    try {
      assert.equal(reopened.retention(), null)
      assert.deepEqual(
        reopened.list().map((chat) => chat.id),
        ['kept']
      )
    } finally {
      reopened.close()
    }
  }))

test(`at most ${CHAT_LIMITS.conversations} conversations, also when kept for good`, () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-11-15T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.setRetention(null, [])
      const chat = saved('x', 'q')
      for (let n = 0; n <= CHAT_LIMITS.conversations; n++) {
        clock += 1
        files.save({ ...chat, id: `c${n}` })
      }
      const list = files.list()
      assert.equal(list.length, CHAT_LIMITS.conversations)
      assert.ok(!list.some((item) => item.id === 'c0'), 'the oldest went first')
    } finally {
      files.close()
    }
  }))

test('a chat file from a newer version or another program is refused untouched', () =>
  fixture(async (root) => {
    const files = await openChatFiles(root)
    files.close()
    const file = path.join(root, 'chats.sqlite')
    let db = new DatabaseSync(file)
    db.exec('PRAGMA user_version = 3')
    db.close()
    await assert.rejects(openChatFiles(root), /Newer chat file/)
    const other = await mkdtemp(path.join(os.tmpdir(), 'lingo-chats-other-'))
    try {
      db = new DatabaseSync(path.join(other, 'chats.sqlite'))
      db.exec('CREATE TABLE notes (id TEXT)')
      db.close()
      await assert.rejects(openChatFiles(other), /Newer chat file/)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  }))

// ---- Review fixes (0110)

test('a long conversation keeps its newest rounds and its first title', () => {
  const rounds = (count: number, size = 1) =>
    Array.from({ length: count }, (_, n) => [
      user(`問${n}` + '。'.repeat(size)),
      answer(`答${n}`)
    ]).flat()
  const many = chatToSave({ id: 'c1', items: rounds(CHAT_LIMITS.messagesPerChat / 2 + 3) })
  assert.ok(many.kind === 'ok')
  if (many.kind !== 'ok') return
  assert.ok(many.chat.items.length <= CHAT_LIMITS.messagesPerChat)
  assert.equal(many.chat.items[0].role, 'user', 'starts at a question')
  assert.equal(many.chat.items.at(-1)?.content, `答${CHAT_LIMITS.messagesPerChat / 2 + 2}`)
  assert.equal(many.chat.title, '問0。', 'title stays the first question')
  const big = chatToSave({ id: 'c1', items: rounds(30, 100_000) })
  assert.ok(big.kind === 'ok')
  if (big.kind === 'ok')
    assert.ok(new TextEncoder().encode(big.chat.json).length <= CHAT_LIMITS.bytesPerChat)
})

test('saved conversation records the recipient without storing credentials', () => {
  const registrationId = '01'.repeat(16)
  const value = chatToSave({
    id: 'recipient',
    items: [
      { ...user('q'), recipient: { target: 'chatgpt', registrationId, bearer: 'synthetic' } },
      { ...answer('a'), recipient: { target: 'anthropic' } }
    ]
  })
  assert.equal(value.kind, 'ok')
  assert.deepEqual(value.chat.items[0].recipient, { target: 'chatgpt', registrationId })
  assert.equal(value.chat.items[1].recipient, undefined)
  assert.equal(
    savedMessage({ ...user('q'), recipient: { target: 'chatgpt' } })?.recipient,
    undefined
  )
})

test('fields are kept only where they belong; long text is shortened, not dropped', () => {
  const asked = savedMessage({
    ...user('q'),
    webSearch: true,
    contexts: [{ kind: 'dictionary', text: 'x', definition: '義'.repeat(9000) }],
    webSources: [{ url: 'https://e.com', title: 'e' }],
    model: 'gpt'
  })
  assert.ok(asked)
  assert.equal(asked.webSearch, true)
  assert.equal(asked.contexts?.[0].definition?.length, 8000, 'shortened, not dropped')
  assert.equal(asked.webSources, undefined, 'sources belong to answers')
  assert.equal(asked.model, undefined)
  const answered = savedMessage({
    ...answer('a'),
    webSearch: true,
    contexts: [{ kind: 'selection', text: 'x' }],
    consulted: [
      { kind: 'page', id: 'book-2', title: 'Book p.2', pdfLocation: { assetId: 'book', page: 2 } },
      {
        kind: 'page',
        id: 'bad',
        title: 'Bad location',
        pdfLocation: { assetId: '../book', page: 2 }
      },
      { kind: 'note', id: 'note-a', title: 'Note', pdfLocation: { assetId: 'book', page: 2 } }
    ],
    examples: { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }], note: '' }
  })
  assert.ok(answered)
  assert.equal(answered.contexts, undefined, 'attachments belong to questions')
  assert.equal(answered.webSearch, undefined)
  assert.deepEqual(answered.consulted, [
    { kind: 'page', id: 'book-2', title: 'Book p.2', pdfLocation: { assetId: 'book', page: 2 } },
    { kind: 'page', id: 'bad', title: 'Bad location' },
    { kind: 'note', id: 'note-a', title: 'Note' }
  ])
  assert.equal(answered.examples, undefined, 'examples without their group number are dropped')
  const grouped = savedMessage({
    ...answer('a'),
    exampleGroup: 2,
    examples: { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }], note: '' }
  })
  assert.equal(grouped?.exampleGroup, 2)
  assert.equal(savedMessage({ ...answer('長'.repeat(130_000)) })?.content.length, 120_000)
})

test('a conversation being saved is never removed, even with the clock set back at the limit', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-11-15T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.setRetention(null, [])
      const chat = saved('x', 'q')
      for (let n = 0; n < CHAT_LIMITS.conversations; n++) {
        clock += 1
        files.save({ ...chat, id: `c${n}` })
      }
      clock -= 2 * DAY
      assert.equal(
        files.save({ ...chat, id: 'fresh' }).removed,
        1,
        'one older conversation made room'
      )
      assert.ok(files.open('fresh'), 'the conversation just saved stays')
      assert.equal(files.list().length, CHAT_LIMITS.conversations)
    } finally {
      files.close()
    }
  }))

test('retention: exactly at the limit stays, a moment past it goes', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-11-01T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.save(saved('edge', 'q'))
      clock += 7 * DAY
      assert.equal(files.previewRetention(7).length, 0, 'exactly 7 days old is kept')
      clock += 1
      assert.deepEqual(files.previewRetention(7), ['edge'])
    } finally {
      files.close()
    }
  }))

const pngBytes = (size: number) => {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return bytes
}
const fileMeta = (id: string, size: number) => ({
  id,
  name: `${id}.png`,
  type: 'image/png' as const,
  size
})
const storedFile = (id: string, size: number) => ({ ...fileMeta(id, size), bytes: pngBytes(size) })
const chatWithFiles = (id: string, ...rounds: [string, string, number][]) => {
  const result = chatToSave({
    id,
    items: rounds.flatMap(([content, file, size]) => [
      { ...user(content), attachments: [{ ...fileMeta(file, size), missing: true }] },
      answer('答')
    ])
  })
  assert.equal(result.kind, 'ok')
  return result.kind === 'ok' ? result.chat : (null as never)
}

test('0117: files are kept with their conversation, within per-chat and total limits', () =>
  fixture(async (root) => {
    let clock = 1_000
    const files = await openChatFiles(root, {
      now: () => clock,
      fileLimits: { perChat: 100, total: 140 }
    })
    try {
      // A page cannot store "missing" itself; only known fields are kept.
      const one = chatWithFiles('chat-a', ['看第一张', 'a1', 60])
      assert.deepEqual(one.items[0].attachments, [fileMeta('a1', 60)])
      files.save(one, [storedFile('a1', 60), storedFile('stray', 10)])
      assert.deepEqual(files.attachmentIds('chat-a'), ['a1'], 'only named files are kept')
      // Over the per-chat limit: the oldest file of this conversation goes.
      clock += 1
      files.save(chatWithFiles('chat-a', ['看第一张', 'a1', 60], ['看第二张', 'a2', 60]), [
        storedFile('a2', 60)
      ])
      assert.deepEqual(files.attachmentIds('chat-a'), ['a2'])
      const opened = files.open('chat-a')!
      assert.deepEqual(
        opened.items.filter((item) => item.role === 'user').map((item) => item.attachments),
        [[{ ...fileMeta('a1', 60), missing: true }], [fileMeta('a2', 60)]],
        'the removed file is shown as missing; the text stays'
      )
      assert.equal(files.attachments('chat-a')[0].bytes.length, 60)
      // Over the total: the least recently used conversation loses its files first.
      clock += 1
      files.save(chatWithFiles('chat-b', ['另一段', 'b1', 90]), [storedFile('b1', 90)])
      assert.deepEqual(files.attachmentIds('chat-a'), [])
      assert.deepEqual(files.attachmentIds('chat-b'), ['b1'])
      assert.ok(files.open('chat-a'), 'the older conversation itself stays')
      // A round trimmed away takes its file with it.
      clock += 1
      files.save(chatWithFiles('chat-b', ['换一段', 'b2', 10]), [storedFile('b2', 10)])
      assert.deepEqual(files.attachmentIds('chat-b'), ['b2'])
      // Deleting a conversation, or all of them, deletes their files.
      assert.equal(files.remove('chat-b'), true)
      assert.deepEqual(files.attachmentIds('chat-b'), [])
      clock += 1
      files.save(chatWithFiles('chat-c', ['再一段', 'c1', 10]), [storedFile('c1', 10)])
      files.clear(['chat-c'])
      assert.deepEqual(files.attachmentIds('chat-c'), [])
    } finally {
      files.close()
    }
  }))

test('0117: expired conversations take their files with them; reading changes nothing', () =>
  fixture(async (root) => {
    let clock = 0
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.setRetention(30, [])
      files.save(chatWithFiles('old-chat', ['旧的', 'f1', 9]), [storedFile('f1', 9)])
      const listed = files.list()
      files.open('old-chat')
      files.attachments('old-chat')
      files.attachmentIds('old-chat')
      assert.deepEqual(files.list(), listed, 'opening and reading files change no times')
      clock = 40 * DAY
      assert.equal(files.prune(), 1)
      assert.deepEqual(files.attachmentIds('old-chat'), [])
      const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
      try {
        assert.equal(Number(db.prepare('SELECT count(*) AS n FROM attachments').get()!.n), 0)
        assert.equal(Number(db.prepare('PRAGMA user_version').get()!.user_version), 2)
      } finally {
        db.close()
      }
    } finally {
      files.close()
    }
  }))

test('0117: a chat file from before files (version 1) keeps its conversations and gains files', () =>
  fixture(async (root) => {
    const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
    db.exec(`
      CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, message_count INTEGER NOT NULL, items_json TEXT NOT NULL) STRICT;
      CREATE INDEX chats_by_activity ON chats (updated_at);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      PRAGMA application_id = ${0x4c434348}; PRAGMA user_version = 1;`)
    db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?, ?, ?)').run(
      'v1-chat',
      '旧版对话',
      1,
      2,
      1,
      JSON.stringify([user('旧版对话')])
    )
    db.close()
    const files = await openChatFiles(root)
    try {
      assert.equal(files.open('v1-chat')?.items[0].content, '旧版对话')
      files.save(chatWithFiles('v1-chat', ['旧版对话', 'n1', 9]), [storedFile('n1', 9)])
      assert.deepEqual(files.attachmentIds('v1-chat'), ['n1'])
    } finally {
      files.close()
    }
  }))

// One folder, decision 16.2: "Each of the three names the conversations that the question showed to the
// user and takes these alone: one that was stored, or became too old, only after the question was shown
// … stays (what became too old goes with the next daily cleaning)."
test('one folder: a shorter time takes the conversations that the question named; one that became too old since goes with the next cleaning', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-12-01T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      files.save(chatWithFiles('old', ['旧的', 'o1', 9]), [storedFile('o1', 9)])
      clock += 2 * DAY
      files.save(chatWithFiles('open', ['开着的', 'n1', 9]), [storedFile('n1', 9)])
      clock += 6 * DAY
      const shown = files.previewRetention(7)
      assert.deepEqual(shown, ['old'])
      clock += 2 * DAY
      assert.deepEqual(files.previewRetention(7).sort(), ['old', 'open'], 'the case is met')
      assert.deepEqual(files.setRetention(7, shown), ['old'])
      assert.equal(files.retention(), 7)
      assert.deepEqual(files.attachmentIds('open'), ['n1'])
      // Another conversation is saved before the cleaning: it takes none that is too old with it.
      assert.equal(files.save(chatWithFiles('other', ['另一个', 'n2', 9]), []).removed, 0)
      assert.deepEqual(files.attachmentIds('open'), ['n1'], 'it stays until the cleaning')
      assert.equal(files.prune(), 1)
      assert.deepEqual(
        files.list().map(({ id }) => id),
        ['other']
      )
    } finally {
      files.close()
    }
  }))
// "All that were named are not saved again, also those that the store did not have at that moment."
for (const [how, remove] of [
  ['by itself', (api: ChatsApi) => api.remove('open')],
  ['with the history', (api: ChatsApi) => api.clear(['open'])],
  ['by a shorter time', (api: ChatsApi) => api.setRetention(7, ['open'])]
] as const)
  test(`one folder: a conversation is deleted ${how} after the daily cleaning has taken it: a late save does not bring it back`, () =>
    fixture(async (root) => {
      const service = createChatService({
        root,
        workerFile: path.resolve('src/main/chats/chat-worker.ts')
      })
      const save = (id: string) =>
        service.api.save({ id, items: [user('q'), answer('a')] as never })
      try {
        assert.ok((await save('open')).ok)
        assert.ok((await save('other')).ok)
        const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
        db.exec("DELETE FROM chats WHERE id = 'open'")
        db.close()
        await remove(service.api)
        assert.equal((await save('open')).ok, false)
        assert.ok((await save('other')).ok, 'others are saved')
        const listed = await service.api.list()
        assert.deepEqual(listed.ok && listed.chats.map(({ id }) => id), ['other'])
      } finally {
        await service.close()
      }
    }))
test('one folder: the time to keep is refused without the names, or with others than names', () =>
  fixture(async (root) => {
    const service = createChatService({
      root,
      workerFile: path.resolve('src/main/chats/chat-worker.ts')
    })
    try {
      for (const ids of [undefined, 'open', [''], [1], ['a b'], Array(5000).fill('a')])
        assert.deepEqual(await service.api.setRetention(7, ids as never), {
          ok: false,
          code: 'invalid_request'
        })
      const kept = await service.api.settings()
      assert.deepEqual(kept, { ok: true, retention: null }, 'and nothing is changed')
      assert.deepEqual(await service.api.previewRetention(7), { ok: true, ids: [] })
    } finally {
      await service.close()
    }
  }))

test('review: clearing gives the space back; the service saves the held files that it has taken before waiting', () =>
  fixture(async (root) => {
    const files = await openChatFiles(root)
    const file = path.join(root, 'chats.sqlite')
    try {
      files.save(chatWithFiles('big-chat', ['大文件', 'b1', 3 * 1024 * 1024]), [
        storedFile('b1', 3 * 1024 * 1024)
      ])
      // The file and its write-ahead log together.
      const onDisk = async () =>
        (await stat(file)).size + (await stat(`${file}-wal`).catch(() => ({ size: 0 }))).size
      const before = await onDisk()
      assert.ok(before > 3 * 1024 * 1024, `stored ${before}`)
      files.clear(['big-chat'])
      const after = await onDisk()
      assert.ok(after < before / 4, `freed pages were given back: ${before} -> ${after}`)
    } finally {
      files.close()
    }
    // The real service with its thread: a save that starts before a new chat
    // lets the files go still stores them, and lets go of just what it was given
    // (one folder, decision 16.2); an opening hands nothing to the holder.
    let held = new Map<string, StoredAttachment>([['s1', storedFile('s1', 20)]])
    const letGo: StoredAttachment[] = []
    const service = createChatService({
      root,
      workerFile: path.resolve('src/main/chats/chat-worker.ts'),
      attachments: {
        held: (id) => held.get(id) ?? null,
        saved: (items) => {
          letGo.push(...items)
        }
      }
    })
    try {
      const given = held.get('s1')
      const saving = service.api.save({
        id: 'svc-chat',
        items: [{ ...user('看图'), attachments: [fileMeta('s1', 20)] }, answer('答')] as never
      })
      held = new Map()
      assert.deepEqual(letGo, [], 'nothing goes before the store has it')
      assert.deepEqual(await saving, { ok: true, removed: 0 })
      assert.equal(letGo.length, 1)
      assert.equal(letGo[0], given, 'the very content that the save was given')
      const opened = await service.api.open('svc-chat')
      assert.ok(opened.ok)
      assert.equal(opened.chat.items[0].attachments?.[0].missing, undefined, 'stored')
      const [stored] = await service.files(['s1', 'unknown'])
      assert.deepEqual(
        [...stored.bytes],
        [...given!.bytes],
        'read from the store when it is needed'
      )
      assert.equal(letGo.length, 1)
      assert.deepEqual(await service.api.remove('svc-chat'), { ok: true })
      assert.deepEqual(await service.files(['s1']), [], 'what is deleted cannot be read')
    } finally {
      await service.close()
    }
  }))

// One folder (0136), decision 15.2: "It has succeeded with its commit: what the store does afterwards
// (giving back room) never makes it a failed one." The failure is a real one of SQLite: the file
// says that it has more free pages than pages. Who only frees pages does not mind; who gives them
// back stops with "database disk image is malformed", after the commit. The save goes through the
// service and its thread, as from the page.
async function cleaningFails(root: string) {
  const file = path.join(root, 'chats.sqlite')
  const handle = await open(file, 'r+')
  try {
    const pages = Buffer.alloc(4)
    pages.writeUInt32BE(1_000_000)
    await handle.write(pages, 0, 4, 36)
  } finally {
    await handle.close()
  }
  const cleaning = new DatabaseSync(file)
  try {
    assert.throws(
      () => cleaning.exec('PRAGMA incremental_vacuum'),
      /malformed/,
      'the cleaning cannot succeed here'
    )
  } finally {
    cleaning.close()
  }
}
test('one folder: a save whose cleaning after the commit fails has succeeded, and what was saved is there', () =>
  fixture(async (root) => {
    const file = path.join(root, 'chats.sqlite')
    const size = 200_000
    const files = await openChatFiles(root)
    files.save(chatWithFiles('gone', ['先占地方', 'g1', size]), [storedFile('g1', size)])
    files.save(chatWithFiles('kept', ['看图', 'k1', size]), [storedFile('k1', size)])
    files.close()
    // Free pages that nobody has given back.
    const db = new DatabaseSync(file)
    db.exec("DELETE FROM attachments WHERE chat_id = 'gone'; DELETE FROM chats WHERE id = 'gone'")
    db.close()
    await cleaningFails(root)
    const service = createChatService({
      root,
      workerFile: path.resolve('src/main/chats/chat-worker.ts')
    })
    try {
      // The question has no file any more: its pages are freed, and that is what is cleaned.
      const answered = await service.api.save({
        id: 'kept',
        items: [user('看图'), answer('新的回答')] as never
      })
      const opened = await service.api.open('kept')
      assert.ok(opened.ok)
      assert.equal(opened.chat.items[1]?.content, '新的回答', 'it is in the file')
      assert.deepEqual(answered, { ok: true, removed: 0 }, 'and that is what the page is told')
      const listed = await service.api.list()
      assert.deepEqual(listed.ok && listed.chats.map(({ id }) => id), ['kept'])
    } finally {
      await service.close()
    }
  }))

// "The same holds for every other change of the stored conversations." (15.2)
for (const [name, change, answered] of [
  ['remove', (api: ChatsApi) => api.remove('gone'), { ok: true }],
  [
    'clear',
    (api: ChatsApi) => api.clear(['gone', 'kept']),
    { ok: true, removedIds: ['gone', 'kept'] }
  ],
  [
    'a shorter time',
    (api: ChatsApi) => api.setRetention(7, ['gone']),
    { ok: true, removed: 1, removedIds: ['gone'] }
  ],
  // The clearing by age runs by itself when the service starts, and nobody is told.
  ['the clearing by age', null, null]
] as const)
  test(`one folder: ${name}: the cleaning after the commit fails, and the change has succeeded`, () =>
    fixture(async (root) => {
      const size = 200_000
      let clock = Date.now() - 20 * DAY
      const files = await openChatFiles(root, { now: () => clock })
      for (const [id, file] of [
        ['freed', 'f1'],
        ['gone', 'g1'],
        ['kept', 'k1']
      ]) {
        files.save(chatWithFiles(id, ['占地方', file, size]), [storedFile(file, size)])
        if (id === 'gone') clock = Date.now()
      }
      files.close()
      // Free pages that nobody has given back.
      const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
      db.exec(
        "DELETE FROM attachments WHERE chat_id = 'freed'; DELETE FROM chats WHERE id = 'freed'"
      )
      // Chosen before, so that the start clears what is older.
      if (!change) db.exec("INSERT INTO settings (key, value) VALUES ('retention', '7')")
      db.close()
      await cleaningFails(root)
      const service = createChatService({
        root,
        workerFile: path.resolve('src/main/chats/chat-worker.ts'),
        log: () => {}
      })
      try {
        const answer = await change?.(service.api)
        const listed = await service.api.list()
        assert.deepEqual(
          listed.ok && listed.chats.map(({ id }) => id),
          name === 'clear' ? [] : ['kept'],
          'it is done'
        )
        if (answer && 'removedIds' in answer)
          assert.deepEqual(
            { ...answer, removedIds: [...(answer.removedIds as string[])].sort() },
            answered
          )
        else if (change) assert.deepEqual(answer, answered, 'and that is what the page is told')
      } finally {
        await service.close()
      }
    }))

// Decision 16.2: "A clearing of the history names the conversations that the question showed to the user
// and takes these alone: one that was stored only after the question was shown … stays."
test('one folder: a clearing of the history takes the conversations that the question showed, and no other', () =>
  fixture(async (root) => {
    const held = new Map(['f1', 'f2', 'f3'].map((id) => [id, storedFile(id, 20)]))
    const service = createChatService({
      root,
      workerFile: path.resolve('src/main/chats/chat-worker.ts'),
      attachments: { held: (id) => held.get(id) ?? null, saved: () => {} }
    })
    const { api } = service
    const save = async (id: string, file: string) => {
      const attachments = [{ id: file, name: `${file}.png`, type: 'image/png', size: 20 }]
      const items = [{ ...user('看图'), attachments }] as never
      assert.deepEqual(await api.save({ id, items }), { ok: true, removed: 0 })
    }
    const there = async () => {
      const listed = await api.list()
      assert.ok(listed.ok)
      return listed.chats.map(({ id }) => id).sort()
    }
    try {
      await save('one', 'f1')
      await save('two', 'f2')
      const shown = await there()
      // The open conversation, which had not been stored, is stored now.
      await save('open', 'f3')
      const cleared = await api.clear(shown)
      assert.deepEqual(cleared.ok && [...cleared.removedIds].sort(), ['one', 'two'])
      assert.deepEqual(await there(), ['open'])
      assert.deepEqual(
        (await service.files(['f1', 'f2', 'f3'])).map(({ id }) => id),
        ['f3'],
        'with its file, and those of the others are gone'
      )
      // What is gone already is not said to be removed; who names none takes none.
      assert.deepEqual(await api.clear(shown), { ok: true, removedIds: [] })
      assert.deepEqual(await api.clear([]), { ok: true, removedIds: [] })
      for (const wrong of [undefined, 'open', [7]])
        assert.equal((await api.clear(wrong as never)).ok, false, JSON.stringify(wrong))
      assert.deepEqual(await there(), ['open'])
    } finally {
      await service.close()
    }
  }))

// Decision 16.2: "What is stored is read from the store of the conversations when a question needs it.
// Opening a conversation brings no content into memory." Decision 16.1: "Nothing goes because no list has
// it … or because room is needed: when there is no room, the new file is refused". The real holder of the
// program with its 70 MB, the real service and its thread.
test('one folder: an opened conversation brings no file into memory; the next question has the room, and a request reads what it needs', () =>
  fixture(async (root) => {
    const MB = 1024 * 1024
    const pdf = (size: number, fill = 0) => {
      const bytes = new Uint8Array(size).fill(fill)
      bytes.set(Buffer.from('%PDF-1.7\n'))
      return bytes
    }
    const theirs = (id: string, index: number): StoredAttachment => ({
      ...{ id, name: `${id}.pdf`, type: 'application/pdf', size: 15 * MB },
      bytes: pdf(15 * MB, index + 1)
    })
    const asked = (id: string) => ({
      ...user(`看看${id}`),
      attachments: [{ id, name: `${id}.pdf`, type: 'application/pdf', size: 15 * MB }]
    })
    const chat = chatToSave({
      id: 'other',
      items: ['t1', 't2', 't3'].flatMap((id) => [asked(id), answer('好')])
    })
    assert.ok(chat.kind === 'ok')
    const files = await openChatFiles(root)
    files.save(chat.chat, ['t1', 't2', 't3'].map(theirs))
    files.close()
    let service: ReturnType<typeof createChatService> | null = null
    const host = createAttachmentHost({
      pick: async () => [],
      stored: (ids) => service!.files(ids)
    })
    service = createChatService({
      root,
      workerFile: path.resolve('src/main/chats/chat-worker.ts'),
      attachments: host
    })
    try {
      const opened = await service.api.open('other')
      assert.ok(
        opened.ok && opened.chat.items.every(({ attachments }) => !attachments?.[0].missing)
      )
      for (const id of ['t1', 't2', 't3']) assert.equal(host.held(id), null, 'nothing in memory')
      // So all of the room is there for new files: 20, 20, 20 and 10 MB.
      const mine = [20, 20, 20, 10].map((size) => {
        const result = host.add('mein.pdf', pdf(size * MB))
        assert.ok(result.ok && result.added.length === 1, JSON.stringify(result))
        return result.added[0].id
      })
      const full = host.add('mein.pdf', pdf(MB))
      assert.deepEqual(full.ok && full.rejected, [{ name: 'mein.pdf', code: 'full' }])
      // A request reads the file of an earlier message, and nothing goes for it.
      const read = await host.files(['t2'])
      assert.ok(read.ok)
      assert.ok(Buffer.from(read.files.get('t2')!.data, 'base64').equals(pdf(15 * MB, 2)))
      assert.equal(host.held('t2'), null, 'a reading holds nothing')
      // "Taken from what the main process still holds, otherwise from the store, … also beyond the
      // room for new files."
      assert.deepEqual(await host.take(['t3']), { ok: true })
      assert.ok(host.held('t3')?.bytes.length === 15 * MB)
      for (const id of mine) assert.ok(host.held(id), 'a file of the next question')
      assert.deepEqual(await host.take(['t1', 'unknown']), {
        ...{ ok: false, code: 'attachment_missing' },
        missing: ['unknown']
      })
      assert.equal(host.held('t1'), null, 'all or none: nothing is held for it')
    } finally {
      await service.close()
    }
  }))

test('an incomplete reply keeps its flag on save and load; a question never carries it', () => {
  assert.equal(savedMessage({ ...answer('途中'), incomplete: true })?.incomplete, true)
  assert.equal(savedMessage({ ...answer('途中'), incomplete: 'yes' })?.incomplete, undefined)
  assert.equal(
    savedMessage({
      role: 'user',
      content: '问题',
      purpose: 'chat',
      state: 'done',
      incomplete: true
    })?.incomplete,
    undefined
  )
})

// ---- Second assistant review (0133)

test('B1: a period the user chose is kept as chosen, also 30 days, across reopening', () =>
  fixture(async (root) => {
    const files = await openChatFiles(root)
    try {
      assert.equal(files.retention(), null, 'kept until the user chooses a period')
      files.setRetention(30, [])
    } finally {
      files.close()
    }
    const reopened = await openChatFiles(root)
    try {
      assert.equal(reopened.retention(), 30)
    } finally {
      reopened.close()
    }
  }))

test('B1: listed by last activity; when full, the least recently updated goes', () =>
  fixture(async (root) => {
    let clock = Date.parse('2026-11-20T00:00:00Z')
    const files = await openChatFiles(root, { now: () => clock })
    try {
      for (let n = 0; n < CHAT_LIMITS.conversations; n++) {
        clock += 1
        files.save(saved(`c${n}`, 'q'))
      }
      // The oldest one is used again: it moves to the top and is kept.
      clock += 1
      files.save(saved('c0', 'q', 'again'))
      clock += 1
      assert.equal(files.save(saved('fresh', 'q')).removed, 1)
      const ids = files.list().map((chat) => chat.id)
      assert.deepEqual(ids.slice(0, 2), ['fresh', 'c0'])
      assert.ok(!ids.includes('c1'), 'the least recently updated was removed')
    } finally {
      files.close()
    }
  }))

test('A14: a full conversation keeps its newest rounds, and says so after reopening', () =>
  fixture(async (root) => {
    const rounds = (count: number) =>
      Array.from({ length: count }, (_, n) => [user(`問${n}`), answer(`答${n}`)]).flat()
    const full = chatToSave({ id: 'full', items: rounds(CHAT_LIMITS.messagesPerChat / 2 + 3) })
    assert.ok(full.kind === 'ok')
    if (full.kind !== 'ok') return
    assert.equal(full.chat.omitted, true)
    assert.deepEqual(full.chat.dropped, [0, 1, 2, 3, 4, 5])
    assert.equal(full.chat.items[0].content, '問3')
    assert.equal(full.chat.items.length, CHAT_LIMITS.messagesPerChat)
    // A page cannot claim the mark itself.
    assert.equal(savedMessage({ ...user('q'), omittedBefore: true })?.omittedBefore, undefined)
    const small = chatToSave({ id: 'small', items: rounds(2) })
    assert.ok(small.kind === 'ok' && !small.chat.omitted && !small.chat.dropped?.length)
    const files = await openChatFiles(root)
    try {
      assert.deepEqual(files.save(full.chat), { removed: 0, omitted: true })
      const opened = files.open('full')
      assert.equal(opened?.omitted, true)
      assert.equal(opened?.items[0].omittedBefore, undefined, 'the mark stays in the store')
      // The reopened page sends what it was given, plus a new round: still marked.
      const next = chatToSave({
        id: 'full',
        items: [...(opened?.items ?? []).slice(2), user('新しい'), answer('答え')]
      })
      assert.ok(next.kind === 'ok' && !next.chat.omitted)
      if (next.kind === 'ok') assert.deepEqual(files.save(next.chat), { removed: 0, omitted: true })
      assert.equal(files.open('full')?.omitted, true)
      assert.equal(files.open('full')?.items.at(-1)?.content, '答え')
      // A conversation that never reached the limit is not marked.
      if (small.kind === 'ok')
        assert.deepEqual(files.save(small.chat), { removed: 0, omitted: false })
      assert.equal(files.open('small')?.omitted, undefined)
    } finally {
      files.close()
    }
  }))

// A11 record on a proposal of the answer `content`, receipt still unknown.
const dispatched = (content: string, requestId = 'request-0001') => ({
  ...answer(content),
  proposals: [{ kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }],
  proposalStatuses: ['outcome_unknown'],
  proposalDispatches: [
    {
      state: 'dispatched',
      libraryId: 'library-1',
      writes: [{ kind: 'word-save', requestId, sourceId: 1358280 }]
    }
  ]
})

test('A14: a round holding a dispatch record or a busy card is never left out', () => {
  const rounds = (count: number) =>
    Array.from({ length: count }, (_, n) => [user(`問${n}`), answer(`答${n}`)]).flat()
  const items: unknown[] = rounds(CHAT_LIMITS.messagesPerChat / 2 + 3)
  // The oldest round holds a write in flight; the second one a card still waiting.
  items[1] = dispatched('答0')
  items[3] = { ...answer('答1'), retain: true }
  const kept = chatToSave({ id: 'records', items })
  assert.ok(kept.kind === 'ok')
  if (kept.kind !== 'ok') return
  assert.equal(kept.chat.omitted, true)
  // Rounds 2-4 went instead; rounds 0 and 1 and the newest stay.
  assert.deepEqual(kept.chat.dropped, [4, 5, 6, 7, 8, 9])
  assert.deepEqual(
    kept.chat.items.slice(0, 5).map((item) => item.content),
    ['問0', '答0', '問1', '答1', '問5']
  )
  assert.equal(kept.chat.items.length, CHAT_LIMITS.messagesPerChat)
  // `retain` is a hint for this save only, never stored.
  assert.ok(!kept.chat.json.includes('retain'))
  // The record survived, at the page's position 1, proposal 0.
  assert.deepEqual(storedRecords(kept.chat), [[1, 0]])
})

test('A14: when nothing can be left out the conversation is full; nothing is stored', () =>
  fixture(async (root) => {
    const items = Array.from({ length: CHAT_LIMITS.messagesPerChat / 2 + 1 }, (_, n) => [
      user(`問${n}`),
      dispatched(`答${n}`, `request-${String(n).padStart(4, '0')}`)
    ]).flat()
    assert.deepEqual(chatToSave({ id: 'full', items }), { kind: 'rejected', reason: 'full' })
    const service = createChatService({
      root: path.join(root, 'service'),
      workerFile: path.resolve('src/main/chats/chat-worker.ts')
    })
    try {
      assert.deepEqual(await service.api.save({ id: 'full', items } as never), {
        ok: false,
        code: 'full'
      })
      assert.deepEqual(await service.api.list(), { ok: true, chats: [] })
      // Under the limits, the save reports where each stored record came from.
      assert.deepEqual(await service.api.save({ id: 'fits', items: items.slice(0, 4) } as never), {
        ok: true,
        removed: 0,
        records: [
          [1, 0],
          [3, 0]
        ]
      })
    } finally {
      await service.close()
    }
  }))

test('A14: the room for the omitted mark is kept within the size limit', () =>
  fixture(async (root) => {
    const files = await openChatFiles(root)
    try {
      const big = (count: number, size: number) =>
        Array.from({ length: count }, (_, n) => [
          user(`問${n}`),
          answer(`答${n}` + '。'.repeat(size))
        ]).flat()
      const first = chatToSave({ id: 'edge', items: big(30, 100_000) })
      assert.ok(first.kind === 'ok')
      if (first.kind !== 'ok') return
      files.save(first.chat)
      // Saved again without the mark (as a reopened page does), the store adds it.
      const again = chatToSave({ id: 'edge', items: files.open('edge')!.items })
      assert.ok(again.kind === 'ok' && !again.chat.omitted)
      if (again.kind === 'ok') assert.equal(files.save(again.chat).omitted, true)
      const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
      try {
        const row = db.prepare('SELECT length(CAST(items_json AS BLOB)) AS n FROM chats').get()
        assert.ok(Number(row!.n) <= CHAT_LIMITS.bytesPerChat, String(row!.n))
      } finally {
        db.close()
      }
    } finally {
      files.close()
    }
  }))
