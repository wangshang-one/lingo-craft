import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ASSISTANT_TOOLS, readSaveProposal } from '../src/main/modules/ai'
import { createChatHost } from '../src/main/ai/chat'
import { openEngine } from '../src/main/database/connection'
import { createWordsStore } from '../src/main/database/words'
import { createWordOperations } from '../src/main/use-cases/words'
import { stableId } from '../src/main/database/worker'
import { savedMessage } from '../src/main/use-cases/chats'
import { fakeToolResponse, type FakeToolStep } from './desktop/fake-ai-stream'
import { lineDiff, noteBodyMarkdown } from '../src/renderer/src/features/assistant/note-text'
import { noteBlocksMarkdown as noteBlocksMarkdownPage } from '../src/renderer/src/features/assistant/note-markdown-out'
import { markdownBlocks } from '../src/renderer/src/features/assistant/note-markdown'
import { noteBlocksMarkdown } from '../src/main/modules/notes'
import type { NoteBlock } from '../src/shared/contracts/notes'
import { undoableProposal, type AiChatEvent } from '../src/shared/contracts/ai'

// 0118 ② and ③: change proposals, the setting that runs them directly, undo.

test('change proposals: strict arguments, distinct IDs, at most thirty items', () => {
  assert.deepEqual(
    readSaveProposal('propose_add_words', {
      words: [{ headword: ' 食べる ', reading: 'たべる' }]
    }),
    { kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }
  )
  assert.equal(readSaveProposal('propose_add_words', { words: [] }), null)
  assert.equal(
    readSaveProposal('propose_add_words', { words: [{ headword: '食べる', reading: '', id: 1 }] }),
    null
  )
  const many = Array.from({ length: 31 }, (_, index) => 'e' + index)
  assert.equal(readSaveProposal('propose_remove_words', { entryIds: many }), null)
  assert.equal(readSaveProposal('propose_trash_notes', { noteIds: ['a', 'a'] }), null)
  assert.deepEqual(readSaveProposal('propose_trash_notes', { noteIds: ['a', 'b'] }), {
    kind: 'trash-notes',
    noteIds: ['a', 'b']
  })
  assert.deepEqual(
    readSaveProposal('propose_edit_note', { noteId: 'n', title: null, text: '# 新' }),
    { kind: 'edit-note', noteId: 'n', title: null, text: '# 新' }
  )
  assert.equal(readSaveProposal('propose_edit_note', { noteId: 'n', title: '', text: 'x' }), null)
  assert.equal(readSaveProposal('propose_edit_note', { noteId: 'n', text: 'x' }), null)
  assert.deepEqual(
    readSaveProposal('propose_delete_examples', { entryId: 'w', exampleIds: ['x'] }),
    { kind: 'delete-examples', entryId: 'w', exampleIds: ['x'] }
  )
  // Nothing can delete for good, change settings or answer reviews.
  for (const name of ['propose_purge_notes', 'purge_note', 'set_setting', 'propose_review'])
    assert.equal(readSaveProposal(name, { noteIds: ['a'] }), null)
  assert.ok(!ASSISTANT_TOOLS.some((tool) => /purge|setting|answer/.test(tool.name)))
})

test('a saved conversation keeps change proposals checked the same way', () => {
  const message = savedMessage({
    role: 'assistant',
    content: '回答',
    purpose: 'chat',
    state: 'done',
    proposals: [
      { kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] },
      { kind: 'trash-notes', noteIds: [] },
      { kind: 'edit-note', noteId: 'n', title: null, text: '正文' }
    ]
  })
  assert.deepEqual(
    message?.proposals?.map((proposal) => proposal.kind),
    ['add-words', 'edit-note']
  )
})

async function proposalTurn(
  call: { name: string; args: unknown },
  autoApply: boolean
): Promise<{ events: AiChatEvent[]; bodies: Record<string, unknown>[] }> {
  const bodies: Record<string, unknown>[] = []
  const steps: FakeToolStep[] = [{ calls: [call] }, { text: '已收到回执。' }]
  const host = createChatHost({
    connection: async () => ({ target: 'openai', choice: { model: 'test', effort: null } }),
    credential: async () => 'test',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'test' }),
    tools: async () => ({ data: {}, sources: [] }),
    autoApply: async () => autoApply,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body))
      bodies.push(body)
      const step = steps.shift()
      if (!step) throw new Error('Unexpected extra paid call')
      return fakeToolResponse('openai', body, step)
    }
  })
  const events: AiChatEvent[] = []
  const done = new Promise<void>((resolve) =>
    host.subscribe((event) => {
      events.push(event)
      if (event.kind === 'proposal' && event.auto)
        host.proposalResponse(event.turnId, event.proposalId, 'completed')
      if (event.kind === 'done' || event.kind === 'error') resolve()
    })
  )
  await host.start({ turnId: 'change', purpose: 'chat', turns: [{ role: 'user', content: '改' }] })
  await done
  return { events, bodies }
}

test('the setting marks undoable proposals to run directly; deleting examples always asks', async () => {
  const add = { name: 'propose_add_words', args: { words: [{ headword: '食べる', reading: '' }] } }
  const asked = await proposalTurn(add, false)
  const askedEvent = asked.events.find((event) => event.kind === 'proposal')
  assert.ok(askedEvent?.kind === 'proposal' && !askedEvent.auto)

  const direct = await proposalTurn(add, true)
  const directEvent = direct.events.find((event) => event.kind === 'proposal')
  assert.ok(directEvent?.kind === 'proposal' && directEvent.auto === true)

  const remove = await proposalTurn(
    { name: 'propose_delete_examples', args: { entryId: 'w', exampleIds: ['x'] } },
    true
  )
  const removeEvent = remove.events.find((event) => event.kind === 'proposal')
  assert.ok(removeEvent?.kind === 'proposal' && !removeEvent.auto)
  for (const [turn, status] of [
    [asked, 'awaiting_user_confirmation'],
    [direct, 'completed'],
    [remove, 'awaiting_user_confirmation']
  ] as const) {
    assert.equal(turn.bodies.length, 2)
    const output = (turn.bodies[1].input as { type?: string; output?: string }[]).find(
      (item) => item.type === 'function_call_output'
    )?.output
    assert.ok(output)
    assert.equal(JSON.parse(output).status, status)
    assert.equal(turn.events.at(-1)?.kind, 'done')
  }
  assert.equal(undoableProposal({ kind: 'trash-notes', noteIds: ['a'] }), true)
  assert.equal(
    undoableProposal({ kind: 'delete-examples', entryId: 'w', exampleIds: ['x'] }),
    false
  )
})

test('restoring a removed word brings back the same entry, also without a dictionary link', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-ap-restore-'))
  const engine = await openEngine({
    file: path.join(root, 'library.sqlite'),
    backupDirectory: path.join(root, 'backups'),
    deviceId: randomUUID()
  })
  try {
    const deps = { newId: randomUUID, now: () => new Date(), stableId }
    const words = createWordOperations({ ...deps, store: createWordsStore(engine) })
    const caller = { deviceId: engine.status.deviceId, libraryId: engine.status.libraryId }
    const saved = words.save(caller, {
      requestId: randomUUID(),
      entry: { language: 'ja', headword: '独自語', reading: 'どくじご', source: null }
    })
    assert.equal(saved.kind, 'saved')
    if (saved.kind !== 'saved') return
    assert.equal(words.unsave(caller, saved.entryId).kind, 'removed')
    assert.equal(words.list('').length, 0)
    assert.equal(words.restore(caller, saved.entryId).kind, 'restored')
    assert.deepEqual(
      words.list('').map((word) => word.entryId),
      [saved.entryId]
    )
    // Restoring a word already in the list changes nothing.
    assert.equal(words.restore(caller, saved.entryId).kind, 'restored')
    assert.equal(words.list('').length, 1)
    assert.deepEqual(words.restore(caller, randomUUID()), {
      kind: 'rejected',
      reason: 'not_found'
    })
    assert.deepEqual(words.restore(caller, '../x'), {
      kind: 'rejected',
      reason: 'invalid_request'
    })
  } finally {
    engine.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a note as Markdown keeps its structure, round-trips unchanged, and both copies agree', () => {
  const markdown = [
    '## 第3课',
    '**重点**：*食べる* 和 ~~食う~~ 的 `区别`',
    '- 第一点\n- 第二点\n\n  补充说明',
    '3. 三\n4. 四',
    '> 引用',
    '```ja\n食べる\n```',
    '---',
    '| 词 | 意思 |\n| --- | --- |\n| パン | 面包 |'
  ].join('\n\n')
  const blocks = markdownBlocks(markdown, () => randomUUID())
  const page = noteBlocksMarkdownPage(blocks)
  assert.equal(page.lossy, 0)
  // The same note read again and rewritten without changes shows no difference.
  const again = noteBlocksMarkdownPage(markdownBlocks(page.text, () => randomUUID()))
  assert.equal(again.text, page.text)
  assert.ok(lineDiff(page.text, again.text).every((line) => line.kind === 'same'))
  assert.match(page.text, /^## 第3课/)
  assert.match(page.text, /\*\*重点\*\*/)
  assert.match(page.text, /\| パン \| 面包 \|/)
  // The main process (what the assistant reads) and the page (what the card
  // compares) write the same Markdown.
  assert.deepEqual(noteBlocksMarkdown(blocks), page)
  // Formatting Markdown cannot bring back is counted, so a rewrite is refused.
  const lossy: NoteBlock[] = [
    {
      type: 'paragraph',
      attrs: { blockId: 'u' },
      content: [
        { type: 'text', text: '下线', marks: [{ type: 'underline' }] },
        {
          type: 'text',
          text: '网页',
          marks: [{ type: 'link', attrs: { href: 'https://example.com' } }]
        }
      ]
    }
  ]
  assert.equal(noteBlocksMarkdown(lossy).lossy, 2)
  assert.deepEqual(noteBlocksMarkdownPage(lossy), noteBlocksMarkdown(lossy))
})

test('note text for a rewrite: images, links and sources are counted; line diff is exact', () => {
  const body = JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { blockId: 'a', level: 2 },
          content: [{ type: 'text', text: '第3课' }]
        },
        {
          type: 'paragraph',
          attrs: { blockId: 'b' },
          content: [
            { type: 'text', text: '见 ' },
            { type: 'objectLink', attrs: { refId: 'r', label: '第2课', target: {} } }
          ]
        }
      ]
    }
  })
  assert.deepEqual(noteBodyMarkdown(body), { text: '## 第3课\n\n见 第2课', lossy: 1 })
  assert.equal(noteBodyMarkdown('{'), null)
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'removed', text: 'b' },
    { kind: 'added', text: 'x' },
    { kind: 'same', text: 'c' }
  ])
  const big = lineDiff('a\n'.repeat(700), 'b')
  assert.equal(big.filter((line) => line.kind === 'removed').length, 701)
  assert.equal(big.at(-1)?.kind, 'added')
})
