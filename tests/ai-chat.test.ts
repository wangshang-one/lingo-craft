import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createChatStream,
  chatRequest,
  prepareChat,
  validChatRequest
} from '../src/main/modules/ai'
import { createAiHost } from '../src/main/ai/api'
import { createAttachmentHost, type AttachmentHost } from '../src/main/ai/attachments'
import { createAiStore } from '../src/main/ai/store'
import type { AiChatEvent, AiChatRequest, AiTarget } from '../src/shared/contracts/ai'
import { createFakeOpenAi } from './desktop/fake-openai'

const request: AiChatRequest = {
  turnId: 'turn-1',
  purpose: 'explain',
  turns: [{ role: 'user', content: '解释：食べる' }]
}
const sse = (events: unknown[]) =>
  events.map((item) => `data: ${JSON.stringify(item)}\r\n\r\n`).join('')
const events = {
  openai: [
    { type: 'response.output_text.delta', delta: '食べる' },
    {
      type: 'response.completed',
      response: { model: 'gpt-test-snapshot', usage: { input_tokens: 7, output_tokens: 3 } }
    }
  ],
  anthropic: [
    { type: 'message_start', message: { usage: { input_tokens: 7 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '食べる' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' }
  ],
  gemini: [
    { candidates: [{ content: { parts: [{ text: '食べる' }] } }] },
    {
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 }
    }
  ]
}
for (const target of ['openai', 'anthropic', 'gemini'] as const) {
  test(`${target}: arbitrary SSE boundaries, explicit completion, interrupted and malformed stream`, () => {
    let text = ''
    const parser = createChatStream(target, (value) => {
      text += value
    })
    for (const char of sse(events[target])) parser.push(char)
    assert.equal(text, '食べる')
    assert.deepEqual(parser.finish(), { ok: true, inputTokens: 7, outputTokens: 3 })
    const cut = createChatStream(target, () => undefined)
    cut.push(sse(events[target].slice(0, -1)))
    assert.equal(cut.finish().ok, false)
    const invalid = createChatStream(target, () => undefined)
    invalid.push('data: {broken}\n\n')
    assert.equal(invalid.finish().ok, false)
  })
}
test('refusals and provider errors are failures', () => {
  for (const [target, event, code] of [
    ['openai', { type: 'response.refusal.delta' }, 'refused'],
    [
      'openai',
      {
        type: 'response.incomplete',
        response: { incomplete_details: { reason: 'content_filter' } }
      },
      'refused'
    ],
    ['anthropic', { type: 'error', error: { type: 'overloaded_error' } }, 'service_unavailable'],
    ['gemini', { candidates: [{ finishReason: 'SAFETY' }] }, 'refused'],
    ['gemini', { candidates: [{ finishReason: 'PROHIBITED_CONTENT' }] }, 'refused']
  ] as const) {
    const parser = createChatStream(target, () => undefined)
    parser.event(event)
    assert.deepEqual(parser.finish(), { ok: false, code })
  }
})
test('an early end that is not a refusal keeps the text as incomplete (spec A3, A8)', () => {
  const ends: [AiTarget, unknown[]][] = [
    [
      'openai',
      [
        { type: 'response.output_text.delta', delta: '途中' },
        {
          type: 'response.incomplete',
          response: { incomplete_details: { reason: 'max_output_tokens' } }
        }
      ]
    ],
    [
      'anthropic',
      [
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '途中' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
        { type: 'message_stop' }
      ]
    ],
    [
      'gemini',
      [{ candidates: [{ content: { parts: [{ text: '途中' }] }, finishReason: 'MAX_TOKENS' }] }]
    ],
    [
      'gemini',
      [
        { candidates: [{ content: { parts: [{ text: '途中' }] }, finishReason: 'OTHER' }] },
        { usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } }
      ]
    ]
  ]
  for (const [target, items] of ends) {
    let text = ''
    const parser = createChatStream(target, (value) => {
      text += value
    })
    for (const item of items) parser.event(item)
    const result = parser.finish()
    assert.equal(text, '途中', target)
    assert.ok(result.ok && result.incomplete && !result.calls, target)
  }
})
test('request preparation bounds attached text, preserves whole newest rounds and uses stateless provider requests', () => {
  const prepared = prepareChat({
    ...request,
    turns: [
      { role: 'user', content: 'old'.repeat(7000) },
      { role: 'assistant', content: 'old answer' },
      {
        role: 'user',
        content: 'new',
        contexts: [
          { id: 'c1', kind: 'selection', text: 'あ'.repeat(2500), sourceName: 'book.pdf', page: 2 }
        ]
      }
    ]
  })
  assert.equal(prepared.truncated, false)
  assert.equal(prepared.turns.at(-1)!.content.includes('あ'.repeat(2001)), false)
  const long = prepareChat({
    ...request,
    turns: [
      { role: 'user', content: 'x'.repeat(24_000) },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'new' }
    ]
  })
  assert.equal(long.truncated, true)
  assert.deepEqual(long.turns, [{ role: 'user', content: 'new' }])
  for (const target of ['chatgpt', 'openai', 'gemini'] as const) {
    const wire = chatRequest(target, 'secret', { model: 'test', effort: null, ...prepared })
    assert.ok(!wire.url.includes('secret'))
    const body = JSON.parse(wire.body!)
    if (target !== 'gemini') {
      assert.equal(body.store, false)
      assert.equal(body.stream, true)
      assert.equal(body.max_output_tokens, target === 'chatgpt' ? undefined : 4096)
      assert.equal(body.previous_response_id, undefined)
    } else assert.equal(body.generationConfig.maxOutputTokens, 4096)
    const ordinary = chatRequest(target, 'secret', {
      model: 'test',
      effort: null,
      ...prepared,
      providerOutputDefault: true
    })
    const ordinaryBody = JSON.parse(ordinary.body!)
    assert.equal(ordinaryBody.max_output_tokens, undefined)
    assert.equal(ordinaryBody.generationConfig?.maxOutputTokens, undefined)
  }
  const choice = {
    ...prepared,
    model: 'documented-model',
    effort: 'high',
    providerOutputDefault: true
  }
  const openai = JSON.parse(chatRequest('openai', 'secret', choice).body!)
  const gemini = JSON.parse(chatRequest('gemini', 'secret', choice).body!)
  assert.deepEqual(openai.reasoning, { effort: 'high' })
  assert.deepEqual(gemini.generationConfig, { thinkingConfig: { thinkingLevel: 'HIGH' } })
  assert.equal(validChatRequest(request), true)
  assert.equal(validChatRequest({ ...request, purpose: '__proto__' }), false)
  assert.equal(
    validChatRequest({ ...request, turns: [{ role: 'system', content: 'wrong' }] }),
    false
  )
})

async function hostTest(
  run: (
    host: ReturnType<typeof createAiHost>,
    directory: string,
    setFetch: (fetch: (url: string, init: RequestInit) => Promise<Response>) => void
  ) => Promise<void>,
  attachments?: AttachmentHost
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-chat-'))
  let fetcher: (url: string, init: RequestInit) => Promise<Response> = async () =>
    new Response(sse(events.openai))
  const store = createAiStore(directory, {
    available: async () => true,
    encrypt: async (text) => Buffer.from(text),
    decrypt: async (bytes) => bytes.toString()
  })
  await store.saveKey('openai', 'sk-test-01234567890123456789')
  await store.setProvider('openai')
  await store.setMode('api')
  await store.setChoice('openai', 'gpt-test', null)
  const host = createAiHost({
    store,
    fetch: (url, init) =>
      new URL(url).pathname === '/v1/models'
        ? Promise.resolve(Response.json({ data: [{ id: 'gpt-test' }] }))
        : fetcher(url, init),
    openExternal: async () => undefined,
    ...(attachments ? { attachments } : {})
  })
  try {
    await run(host, directory, (value) => {
      fetcher = value
    })
  } finally {
    host.chat.cancel()
    await new Promise((resolve) => setTimeout(resolve, 15))
    await rm(directory, { recursive: true, force: true })
  }
}
function terminal(host: ReturnType<typeof createAiHost>) {
  const received: AiChatEvent[] = []
  let finish!: () => void
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const remove = host.api.onChatEvent((event) => {
    received.push(event)
    if (event.kind === 'done' || event.kind === 'error') finish()
  })
  return { received, done, remove }
}
test('host streams text, rejects overlapping requests and never persists transcript', async () => {
  await hostTest(async (host, directory) => {
    const result = terminal(host)
    assert.equal((await host.api.chatStart(request)).ok, true)
    assert.equal((await host.api.chatStart({ ...request, turnId: 'overlap' })).ok, false)
    await result.done
    result.remove()
    assert.equal(result.received.map((e) => e.kind).join(','), 'started,delta,providerReply,done')
    assert.deepEqual(result.received.find((event) => event.kind === 'providerReply')?.reply, {
      model: 'gpt-test-snapshot',
      finishReason: 'completed',
      inputTokens: 7,
      outputTokens: 3
    })
    for (const file of ['settings.json', 'credentials.json'])
      assert.ok(!(await readFile(path.join(directory, file), 'utf8')).includes('食べる'))
  })
})
test('stop and connection changes abort requests and suppress late chunks; unsubscribe detaches', async () => {
  await hostTest(async (host, _directory, setFetch) => {
    let aborted = false
    setFetch(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal!.addEventListener(
                'abort',
                () => {
                  aborted = true
                  controller.close()
                },
                { once: true }
              )
              controller.enqueue(new TextEncoder().encode(sse(events.openai.slice(0, 1))))
            }
          })
        )
    )
    const result = terminal(host)
    await host.api.chatStart(request)
    while (!result.received.some((e) => e.kind === 'delta'))
      await new Promise((resolve) => setTimeout(resolve, 5))
    await host.api.setMode('chatgpt')
    await result.done
    result.remove()
    assert.equal(aborted, true)
    assert.deepEqual(result.received.at(-1), { turnId: 'turn-1', kind: 'done', stopped: true })
  })
})
test('a network failure is reported as such; no automatic retries', async () => {
  await hostTest(async (host, _directory, setFetch) => {
    let calls = 0
    setFetch(async () => {
      calls++
      throw new Error('offline')
    })
    const result = terminal(host)
    await host.api.chatStart(request)
    await result.done
    result.remove()
    assert.equal(calls, 1)
    assert.deepEqual(result.received.at(-1), {
      turnId: 'turn-1',
      kind: 'error',
      code: 'network'
    })
  })
})

for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
  test(`${provider}: real host and injected fake stream produce complete examples and recoverable failure`, async () => {
    await hostTest(async (host, _directory, setFetch) => {
      const fake = createFakeOpenAi()
      fake.chat.delayMs = 1
      setFetch(fake.fetch)
      await host.api.saveKey(
        provider,
        provider === 'gemini'
          ? 'AIzaTest0123456789abcdefghijklmn'
          : provider === 'anthropic'
            ? 'sk-ant-test-0123456789abcdefghij'
            : 'sk-test-01234567890123456789'
      )
      await host.api.useProvider(provider)
      await host.api.setModel(
        provider,
        provider === 'gemini'
          ? 'gemini-desk'
          : provider === 'anthropic'
            ? 'claude-desk'
            : 'gpt-desk',
        null
      )
      const result = terminal(host)
      await host.api.chatStart({ ...request, purpose: 'examples' })
      await result.done
      result.remove()
      const last = result.received.at(-1)!
      assert.equal(last.kind, 'done')
      if (last.kind === 'done') assert.equal(last.examples?.examples.length, 3)
      fake.chat.mode = 'cut'
      const cut = terminal(host)
      await host.api.chatStart({ ...request, turnId: 'cut' })
      await cut.done
      cut.remove()
      assert.equal(cut.received.at(-1)?.kind, 'error')
    })
  })
}

test('0117: an attached file goes with the question; one no longer held stops the turn unsent', async () => {
  await hostTest(async (host, _directory, setFetch) => {
    const bodies: string[] = []
    setFetch(async (_url, init) => {
      bodies.push(String(init.body))
      return new Response(sse(events.openai))
    })
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7])
    const added = await host.api.attachAdd('photo.png', png)
    assert.ok(added.ok && added.added.length === 1)
    const attachment = added.added[0]
    const asked = {
      turnId: 'with-file',
      purpose: 'chat' as const,
      turns: [{ role: 'user' as const, content: '图里是什么', attachments: [attachment] }]
    }
    let result = terminal(host)
    assert.equal((await host.api.chatStart(asked)).ok, true)
    await result.done
    result.remove()
    const sent = JSON.parse(bodies.at(-1)!)
    assert.deepEqual(sent.input[0].content[1], {
      type: 'input_image',
      image_url: `data:image/png;base64,${Buffer.from(png).toString('base64')}`
    })
    // Taken away by the user: asking with it again sends nothing, and says which file it was.
    await host.api.attachRelease([attachment.id])
    const before = bodies.length
    result = terminal(host)
    assert.equal((await host.api.chatStart({ ...asked, turnId: 'gone-file' })).ok, true)
    await result.done
    result.remove()
    assert.equal(bodies.length, before, 'no request without its file')
    const last = result.received.at(-1)
    assert.ok(last?.kind === 'error' && last.code === 'attachment_missing')
    assert.deepEqual(last.missing, [attachment.id])
  })
})

// One folder (0136), decision 16.3: "The files of earlier messages are read when the request is made;
// when one cannot be had, nothing is sent, that is told, and the file is shown as missing."
test('one folder: the file of an earlier message is read from the store for the request; one that is gone is named, and nothing is sent', async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 5, 5])
  const file = (id: string) =>
    ({ id, name: `${id}.png`, type: 'image/png', size: bytes.length }) as const
  const inStore = new Set(['before'])
  const attachments = createAttachmentHost({
    pick: async () => [],
    stored: async (ids) => ids.filter((id) => inStore.has(id)).map((id) => ({ ...file(id), bytes }))
  })
  await hostTest(async (host, _directory, setFetch) => {
    const bodies: string[] = []
    setFetch(async (_url, init) => {
      bodies.push(String(init.body))
      return new Response(sse(events.openai))
    })
    const own = await host.api.attachAdd('mine.png', bytes)
    assert.ok(own.ok && own.added.length === 1)
    const asks = async (turnId: string) => {
      const result = terminal(host)
      const started = await host.api.chatStart({
        turnId,
        purpose: 'chat',
        turns: [
          { role: 'user', content: '一', attachments: [file('before')] },
          { role: 'assistant', content: '答' },
          { role: 'user', content: '二', attachments: [own.added[0]] }
        ]
      })
      assert.equal(started.ok, true)
      await result.done
      result.remove()
      return result.received.at(-1)
    }
    assert.equal((await asks('has-it'))?.kind, 'done')
    const picture = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
    assert.equal(bodies.length, 1)
    assert.equal(bodies[0].split(picture).length - 1, 2, 'both files are in the request')
    assert.equal(attachments.held('before'), null, 'a reading holds nothing')
    inStore.clear()
    const last = await asks('gone')
    assert.equal(bodies.length, 1, 'nothing is sent')
    assert.ok(last?.kind === 'error' && last.code === 'attachment_missing')
    assert.deepEqual(last.missing, ['before'], 'only the one that is gone')
    assert.ok(attachments.held(own.added[0].id), 'the file of the question stays')
  }, attachments)
})
