import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createChatHost } from '../src/main/ai/chat'
import { createLibraryTools } from '../src/main/ai/library-tools'
import {
  createChatStream,
  readSaveProposal,
  readToolRequest,
  prepareChat
} from '../src/main/modules/ai'
import { fakeToolResponse, type FakeToolStep } from './desktop/fake-ai-stream'
import type { AiChatEvent, AiTarget } from '../src/shared/contracts/ai'
import type { LibraryReader } from '../src/main/ai/library-tools'
import { noteFragment } from '../src/renderer/src/features/assistant/note-markdown'

async function run(
  target: AiTarget,
  steps: FakeToolStep[],
  work: (
    events: AiChatEvent[],
    bodies: Record<string, any>[],
    reads: string[],
    directory: string
  ) => Promise<void>
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-a3-tools-'))
  const bodies: Record<string, any>[] = []
  const reads: string[] = []
  const reader: LibraryReader = async (request) => {
    reads.push(request.name)
    return {
      data: { text: '仅学习正文' },
      sources: [{ kind: 'note', id: 'note-test', title: '第3课' }]
    }
  }
  const host = createChatHost({
    connection: async () => ({ target, choice: { model: 'test-model', effort: null } }),
    credential: async () => 'test-key',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'test-model' }),
    tools: reader,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body))
      bodies.push(body)
      const step = steps.shift()
      if (!step) throw new Error('Unexpected extra paid call')
      return fakeToolResponse(target === 'chatgpt' ? 'openai' : target, body, step)
    }
  })
  const events: AiChatEvent[] = []
  let finish!: () => void
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const off = host.subscribe((event) => {
    events.push(event)
    if (event.kind === 'done' || event.kind === 'error') finish()
  })
  try {
    await host.start({
      turnId: 'tools-test',
      purpose: 'chat',
      turns: [{ role: 'user', content: '查阅我的生词和第3课笔记' }]
    })
    await Promise.race([
      done,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Tool turn timed out')), 5000).unref()
      )
    ])
    await work(events, bodies, reads, directory)
  } finally {
    off()
    host.cancel()
    await rm(directory, { recursive: true, force: true })
  }
}
for (const target of ['chatgpt', 'openai', 'anthropic', 'gemini'] as const) {
  test(`${target}: four reads then final answer, correct continuation and no persisted text`, async () => {
    await run(
      target,
      [
        { calls: [{ name: 'search_words', args: { query: '食べる' } }] },
        { calls: [{ name: 'get_word', args: { entryId: 'word-test' } }] },
        { calls: [{ name: 'search_notes', args: { query: '第3课' } }] },
        { calls: [{ name: 'read_note', args: { noteId: 'note-test' } }] },
        { text: '按查到的正文解释。' }
      ],
      async (events, bodies, reads, directory) => {
        assert.deepEqual(reads, ['search_words', 'get_word', 'search_notes', 'read_note'])
        assert.equal(bodies.length, 5)
        const final = events.at(-1)
        // 0118: twelve tool calls per turn, so four reads stay within the budget.
        assert.ok(final?.kind === 'done' && !final.toolLimit)
        assert.equal(events.filter((event) => event.kind === 'consulted').length, 4)
        assert.ok(events.some((event) => event.kind === 'delta' && event.text.includes('正文解释')))
        assert.ok(!events.some((event) => event.kind === 'delta' && event.text.includes('"tool"')))
        const next = JSON.stringify(bodies[1])
        assert.ok(next.includes('仅学习正文'))
        if (target === 'openai') {
          assert.ok(next.includes('function_call_output'))
          assert.ok(next.includes('opaque-reasoning'))
        }
        if (target === 'anthropic') assert.ok(next.includes('tool_result'))
        if (target === 'gemini') {
          const noteTool = bodies[0].tools[0].functionDeclarations.find(
            (tool: { name: string }) => tool.name === 'propose_note'
          )
          assert.equal(noteTool.parameters, undefined)
          assert.deepEqual(noteTool.parametersJsonSchema.properties.noteId.type, ['string', 'null'])
          assert.ok(next.includes('functionResponse'))
          assert.ok(next.includes('opaque-signature'))
        }
        for (const file of await readdir(directory))
          assert.ok(!(await readFile(path.join(directory, file), 'utf8')).includes('学习正文'))
      }
    )
  })
  test(`${target}: a model note proposal only emits a card and never invokes a writer`, async () => {
    await run(
      target,
      [
        {
          calls: [
            {
              name: 'propose_note',
              args: { title: '学习', text: '## 用法\n请确认的正文', noteId: null }
            }
          ]
        },
        { text: '已提出保存，等待确认。' }
      ],
      async (events, bodies, reads) => {
        assert.deepEqual(reads, [])
        // The model receives the receipt and finishes its answer (spec A10).
        assert.equal(bodies.length, 2)
        assert.ok(JSON.stringify(bodies[1]).includes('awaiting_user_confirmation'))
        const proposal = events.find((event) => event.kind === 'proposal')
        assert.ok(proposal?.kind === 'proposal' && proposal.proposal.kind === 'note')
        assert.equal(events.at(-1)?.kind, 'done')
      }
    )
  })
}
test('strict tool arguments reject extra fields, malformed proposals and unavailable operations', () => {
  assert.equal(readToolRequest('read_note', { noteId: 'n', path: 'secret' }), null)
  assert.equal(readToolRequest('delete_note', { noteId: 'n' }), null)
  assert.equal(readSaveProposal('propose_note', { title: 'a', text: '', noteId: null }), null)
  assert.equal(
    readSaveProposal('propose_note', { title: 'a', text: '正文', noteId: null, save: true }),
    null
  )
  const prepared = prepareChat({
    turnId: 'private-local',
    purpose: 'chat',
    turns: [
      {
        role: 'user',
        content: '解释',
        contexts: [
          {
            id: 'x',
            kind: 'selection',
            text: '句子',
            source: {
              resourceId: 'secret-resource',
              assetId: 'secret-asset',
              edition: 'a'.repeat(64)
            }
          }
        ]
      }
    ]
  })
  assert.ok(!JSON.stringify(prepared).includes('secret-resource'))
})

test('tool adapter exposes only saved learning fields, note text is capped and metadata stays local', async () => {
  const bodyJson = noteFragment({
    text: '字'.repeat(25000),
    contexts: [],
    libraryId: 'library',
    append: false,
    sourceLabel: '出处：',
    provenance: 'AI 生成'
  })
  const reader = createLibraryTools({
    notes: {
      list: async () => ({
        kind: 'found',
        notes: [{ noteId: 'n', title: '第3课', revision: 'private-revision', updatedAt: 'date' }],
        truncated: false,
        changeCursor: 1
      }),
      read: async () => ({
        kind: 'found',
        editable: true,
        changeCursor: 1,
        note: {
          noteId: 'n',
          libraryId: 'private-library',
          revision: 'private-revision',
          titleRevision: 'private-title',
          bodyRevision: 'private-body',
          title: '第3课',
          bodyJson
        }
      })
    },
    words: {
      list: async () => ({ ok: true, words: [] }),
      detail: async () => ({
        ok: true,
        word: {
          entryId: 'w',
          headword: '食べる',
          reading: 'たべる',
          source: null,
          saved: true,
          dictionary: null,
          examples: [],
          encounters: [
            {
              encounterId: 'private-encounter',
              excerptId: 'private-excerpt',
              text: 'private-resource',
              createdAt: 'date',
              anchor: { kind: 'pdf-page', page: 1 },
              resourceId: 'private-resource',
              assetId: 'private-asset',
              resourceName: 'private-name',
              edition: 'a'.repeat(64)
            }
          ]
        }
      })
    }
  })
  const note = await reader({ name: 'read_note', noteId: 'n' })
  // 0118: up to 20000 characters of one note (was 8000).
  assert.equal(Array.from((note.data as { markdown: string }).markdown).length, 20000)
  assert.equal((note.data as { truncated: boolean }).truncated, true)
  // A note read only in part cannot be rewritten (its end would be lost).
  assert.equal((note.data as { rewritable: boolean }).rewritable, false)
  assert.ok(!JSON.stringify(note).includes('private-'))
  const word = await reader({ name: 'get_word', entryId: 'w' })
  assert.ok(!JSON.stringify(word).includes('private-'))
  assert.equal((word.data as { headword: string }).headword, '食べる')
})

// 0119: the ChatGPT plan route takes the same function tools as an API key. With
// web search offered it ends with an empty output list; the items streamed
// before that must still be sent back.
test('chatgpt: native tools, and a call survives an empty completed output with search on', async () => {
  const bodies: Record<string, any>[] = []
  const stream = (events: unknown[]) =>
    new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' }
    })
  const host = createChatHost({
    connection: async () => ({ target: 'chatgpt', choice: { model: 'plan', effort: 'high' } }),
    credential: async () => 'plan-token',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'plan' }),
    tools: async () => ({ data: { meaning: '樱花' }, sources: [] }),
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)))
      return bodies.length === 1
        ? stream([
            {
              type: 'response.output_item.done',
              output_index: 0,
              item: { type: 'reasoning', id: 'rs-1', summary: [], encrypted_content: 'opaque' }
            },
            {
              type: 'response.output_item.done',
              output_index: 1,
              item: {
                type: 'function_call',
                id: 'fc-1',
                call_id: 'call-1',
                name: 'lookup_dictionary',
                arguments: '{"query":"桜"}'
              }
            },
            { type: 'response.completed', response: { output: [], usage: {} } }
          ])
        : stream([
            { type: 'response.output_text.delta', delta: '是樱花。' },
            { type: 'response.completed', response: { output: [], usage: {} } }
          ])
    }
  })
  const events: AiChatEvent[] = []
  const finished = new Promise<void>((resolve) =>
    host.subscribe((event) => {
      events.push(event)
      if (event.kind === 'done' || event.kind === 'error') resolve()
    })
  )
  await host.start({
    turnId: 'plan-tools',
    purpose: 'chat',
    webSearch: true,
    turns: [{ role: 'user', content: '查「桜」' }]
  })
  await finished
  assert.equal(bodies.length, 2)
  const names = bodies[0].tools.map(
    (tool: { name?: string; type: string }) => tool.name ?? tool.type
  )
  assert.ok(names.includes('lookup_dictionary') && names.includes('web_search'))
  assert.ok(
    bodies[0].tools.every(
      (tool: { strict?: boolean; type: string }) => tool.type !== 'function' || tool.strict
    )
  )
  assert.ok(!bodies[0].instructions.includes('账户兼容方式'))
  // Round two carries the reasoning, the call and its result; no search after a read.
  assert.deepEqual(
    bodies[1].input.slice(1).map((item: { type: string }) => item.type),
    ['reasoning', 'function_call', 'function_call_output']
  )
  assert.equal(bodies[1].input.at(-1).call_id, 'call-1')
  assert.ok(!bodies[1].tools.some((tool: { type: string }) => tool.type === 'web_search'))
  assert.ok(events.some((event) => event.kind === 'delta' && event.text === '是樱花。'))
  assert.equal(events.at(-1)?.kind, 'done')
})

test('chatgpt: making examples forces example_candidates and delivers the candidates', async () => {
  const candidates = {
    examples: [{ ja: '桜が咲く。', reading: 'さくらがさく。', zh: '樱花开。' }],
    note: ''
  }
  const bodies: Record<string, any>[] = []
  const host = createChatHost({
    connection: async () => ({ target: 'chatgpt', choice: { model: 'plan', effort: null } }),
    credential: async () => 'plan-token',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'plan' }),
    tools: async () => ({ data: {}, sources: [] }),
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)))
      const item = {
        type: 'function_call',
        id: 'fc-ex',
        call_id: 'call-ex',
        name: 'example_candidates',
        arguments: JSON.stringify(candidates)
      }
      return new Response(
        [
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { output: [item], usage: {} } }
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(''),
        { headers: { 'content-type': 'text/event-stream' } }
      )
    }
  })
  const finished = new Promise<AiChatEvent>((resolve) =>
    host.subscribe((event) => {
      if (event.kind === 'done' || event.kind === 'error') resolve(event)
    })
  )
  await host.start({
    turnId: 'plan-examples',
    purpose: 'examples',
    turns: [{ role: 'user', content: '桜' }]
  })
  const last = await finished
  assert.equal(bodies.length, 1)
  assert.deepEqual(bodies[0].tool_choice, { type: 'function', name: 'example_candidates' })
  assert.equal(bodies[0].max_output_tokens, undefined)
  assert.ok(last.kind === 'done' && last.examples?.examples[0].ja === '桜が咲く。')
})

test('a non-empty completed output still replaces the items streamed before it', () => {
  const parser = createChatStream('openai', () => undefined)
  parser.event({
    type: 'response.output_item.done',
    output_index: 0,
    item: {
      type: 'function_call',
      id: 'fc-1',
      call_id: 'c-1',
      name: 'search_notes',
      arguments: '{"query":"a"}'
    }
  })
  const final = [
    { type: 'reasoning', id: 'rs-final', summary: [], encrypted_content: 'final' },
    {
      type: 'function_call',
      id: 'fc-1',
      call_id: 'c-1',
      name: 'search_notes',
      arguments: '{"query":"a"}'
    }
  ]
  parser.event({ type: 'response.completed', response: { output: final, usage: {} } })
  const result = parser.finish()
  assert.ok(result.ok)
  assert.deepEqual(result.output, final)
  assert.equal(result.calls?.length, 1)
})

test('a batch past twelve tools answers the rest with a limit result, then one tool-free round', async () => {
  for (const target of ['openai', 'anthropic', 'gemini'] as const)
    await run(
      target,
      [
        {
          calls: Array.from({ length: 14 }, () => ({ name: 'search_notes', args: { query: '' } }))
        },
        { text: '按已查到的资料回答。' }
      ],
      async (events, bodies, reads) => {
        assert.equal(reads.length, 12, target)
        assert.equal(bodies.length, 2, target)
        const final = JSON.stringify(bodies[1])
        assert.equal(final.split('tool_limit_reached').length - 1, 2, target)
        if (target === 'anthropic') {
          // Earlier tool_use blocks keep their definitions; no new call is allowed.
          assert.ok(bodies[1].tools?.length, target)
          assert.deepEqual(bodies[1].tool_choice, { type: 'none' })
        } else if (target === 'openai') {
          assert.ok(!bodies[1].tools?.some((tool: any) => tool.type === 'function'), target)
        } else assert.equal(bodies[1].tools, undefined, target)
        const last = events.at(-1)
        assert.ok(last?.kind === 'done' && last.toolLimit && !last.incomplete, target)
      }
    )
})

test('invalid proposal arguments never write or show a card; the model is told and answers', async () => {
  for (const target of ['chatgpt', 'openai'] as const)
    await run(
      target,
      [
        { calls: [{ name: 'propose_note', args: { title: '标题', text: '', noteId: null } }] },
        { text: '内容为空，无法保存。' }
      ],
      async (events, bodies, reads) => {
        assert.equal(bodies.length, 2)
        assert.ok(JSON.stringify(bodies[1]).includes('invalid_tool_request'))
        assert.equal(reads.length, 0)
        assert.ok(!events.some((event) => event.kind === 'proposal'))
        assert.equal(events.at(-1)?.kind, 'done')
      }
    )
})

test('separate proposals in one answer keep separate identities', async () => {
  await run(
    'openai',
    [
      {
        calls: [
          { name: 'propose_note', args: { title: '第一篇', text: '甲', noteId: null } },
          { name: 'propose_note', args: { title: '第二篇', text: '乙', noteId: null } }
        ]
      }
    ],
    async (events) => {
      const proposals = events.filter((event) => event.kind === 'proposal')
      assert.equal(proposals.length, 2)
      assert.notEqual(proposals[0].proposalId, proposals[1].proposalId)
    }
  )
})

test('stop during a library read suppresses its late result and prevents another paid request', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-a3-stop-'))
  let release: ((value: Awaited<ReturnType<LibraryReader>>) => void) | undefined
  let calls = 0
  const events: AiChatEvent[] = []
  const host = createChatHost({
    connection: async () => ({ target: 'openai', choice: { model: 'test', effort: null } }),
    credential: async () => 'test',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'test' }),
    tools: () =>
      new Promise((resolve) => {
        release = resolve
      }),
    fetch: async (_url, init) => {
      calls++
      return fakeToolResponse('openai', JSON.parse(String(init.body)), {
        calls: [{ name: 'read_note', args: { noteId: 'n' } }]
      })
    }
  })
  const off = host.subscribe((event) => events.push(event))
  try {
    await host.start({
      turnId: 'cancel-read',
      purpose: 'chat',
      turns: [{ role: 'user', content: '读笔记' }]
    })
    while (!release) await new Promise((resolve) => setImmediate(resolve))
    host.cancel()
    release({
      data: { text: 'late-private-body' },
      sources: [{ kind: 'note', id: 'n', title: 'late' }]
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(calls, 1)
    assert.deepEqual(events.at(-1), { turnId: 'cancel-read', kind: 'done', stopped: true })
    assert.ok(!JSON.stringify(events).includes('late-private-body'))
  } finally {
    off()
    host.cancel()
    await rm(directory, { recursive: true, force: true })
  }
})

test('stop while the route is rechecked before a tool round sends nothing more', async () => {
  let fetches = 0
  let routeChecks = 0
  const host = createChatHost({
    connection: async () => ({ target: 'openai', choice: { model: 'test', effort: null } }),
    credential: async () => 'test',
    resolveChoice: async (_target, choice) => ({ ...choice, model: choice.model ?? 'test' }),
    // The user presses Stop while the second round's route is being checked.
    authorizeApi: async () => {
      if (++routeChecks === 2) host.cancel()
    },
    tools: async () => ({ data: { text: 'body' }, sources: [] }),
    fetch: async (_url, init) => {
      fetches++
      return fakeToolResponse('openai', JSON.parse(String(init.body)), {
        calls: [{ name: 'read_note', args: { noteId: 'n' } }]
      })
    }
  })
  const events: AiChatEvent[] = []
  const off = host.subscribe((event) => events.push(event))
  try {
    await host.start({
      turnId: 'stop-record',
      purpose: 'chat',
      turns: [{ role: 'user', content: '读笔记' }]
    })
    while (events.at(-1)?.kind !== 'done') await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(routeChecks, 2)
    assert.equal(fetches, 1, 'the second round never went out')
    assert.deepEqual(events.at(-1), { turnId: 'stop-record', kind: 'done', stopped: true })
  } finally {
    off()
    host.cancel()
  }
})

test('a reply past 100,000 characters keeps the first 100,000 and ends incomplete (spec A3)', async () => {
  for (const target of ['openai', 'anthropic', 'gemini'] as const)
    await run(target, [{ text: 'あ'.repeat(100_050) }], async (events, bodies) => {
      assert.equal(bodies.length, 1, target)
      const text = events.map((event) => (event.kind === 'delta' ? event.text : '')).join('')
      assert.equal(text.length, 100_000, target)
      const last = events.at(-1)
      assert.ok(last?.kind === 'done' && last.incomplete && !last.stopped, target)
    })
})

test('a length cut after example_candidates keeps the candidates (spec A3)', async () => {
  const candidates = {
    examples: [{ ja: '桜が咲く。', reading: 'さくらがさく。', zh: '樱花开。' }],
    note: ''
  }
  await run(
    'openai',
    [
      {
        calls: [
          { name: 'search_notes', args: { query: '' } },
          { name: 'example_candidates', args: candidates }
        ]
      },
      { text: 'あ'.repeat(100_050) }
    ],
    async (events, bodies) => {
      assert.equal(bodies.length, 2)
      const last = events.at(-1)
      assert.ok(last?.kind === 'done' && last.incomplete)
      assert.equal(last.examples?.examples[0].ja, '桜が咲く。')
    }
  )
})

test('a tool-free final round that still asks for a tool ends the turn without another request', async () => {
  await run(
    'openai',
    [
      { calls: Array.from({ length: 12 }, () => ({ name: 'search_notes', args: { query: '' } })) },
      { calls: [{ name: 'search_notes', args: { query: 'again' } }] }
    ],
    async (events, bodies, reads) => {
      assert.equal(reads.length, 12)
      assert.equal(bodies.length, 2)
      assert.ok(JSON.stringify(bodies[1].instructions ?? bodies[1]).includes('工具次数已经用完'))
      const last = events.at(-1)
      assert.ok(last?.kind === 'done' && last.toolLimit)
    }
  )
})
