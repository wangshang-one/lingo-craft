import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chatHistory,
  emptyAssistant,
  fitAttachments,
  receiveChat,
  replyBody,
  type AssistantState
} from '../src/renderer/src/features/assistant/state'

test('structured fallback examples remove only their raw payload and keep adjacent prose and citations', () => {
  const examples = { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }] }
  const payload = `\`\`\`json\n${JSON.stringify(examples)}\n\`\`\``
  const text = `Before\n\n${payload}\n\nAfter.`
  const start = text.indexOf('After')
  assert.deepEqual(
    replyBody(text, examples, [{ url: 'https://example.org', start, end: start + 5 }]),
    {
      text: 'Before\n\n\n\nAfter.',
      citations: [
        {
          url: 'https://example.org',
          start: start - payload.length,
          end: start - payload.length + 5
        }
      ]
    }
  )
  assert.equal(replyBody(JSON.stringify(examples), examples).text, '')
  assert.equal(replyBody('An ordinary explanation.', examples).text, 'An ordinary explanation.')
})

test('assistant ignores stale events after clear/stop and keeps completed history on later turns', () => {
  const state: AssistantState = {
    ...emptyAssistant(),
    active: 'new',
    messages: [{ id: 'new', purpose: 'chat', role: 'assistant', content: 'a', state: 'streaming' }]
  }
  assert.equal(receiveChat(state, { turnId: 'old', kind: 'delta', text: 'stale' }), state)
  const next = receiveChat(state, { turnId: 'new', kind: 'delta', text: 'b' })
  assert.equal(next.messages[0].content, 'ab')
  const stopped = receiveChat(next, { turnId: 'new', kind: 'done', stopped: true })
  assert.equal(stopped.active, null)
  assert.equal(receiveChat(stopped, { turnId: 'new', kind: 'delta', text: 'late' }), stopped)
  assert.equal(
    receiveChat(emptyAssistant(), { turnId: 'new', kind: 'done', stopped: false }).messages.length,
    0
  )
})

test('example IDs survive follow-up history and regeneration advances the group number', () => {
  const initial: AssistantState = {
    ...emptyAssistant(),
    active: 'one',
    messages: [
      { id: 'one', purpose: 'examples', role: 'assistant', content: '', state: 'streaming' }
    ]
  }
  const candidates = { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }] }
  const first = receiveChat(initial, {
    turnId: 'one',
    kind: 'done',
    stopped: false,
    examples: candidates
  })
  assert.equal(first.messages[0].exampleGroup, 1)
  assert.match(chatHistory(first.messages).turns[0].content, /1-1:/)
  const regenerated = receiveChat(
    { ...first, active: 'two', messages: [{ ...initial.messages[0], id: 'two' }] },
    { turnId: 'two', kind: 'done', stopped: false, examples: candidates }
  )
  assert.equal(regenerated.messages[0].exampleGroup, 2)
  const many = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    purpose: 'chat' as const,
    content: 'x'.repeat(2000),
    state: 'done' as const
  }))
  const history = chatHistory(many)
  assert.equal(history.trimmed, true)
  assert.equal(history.turns[0].role, 'user')
  assert.ok(history.turns.reduce((sum, item) => sum + item.content.length, 0) <= 24000)
})

test('0117: later questions resend earlier files, newest first within 20 MB', () => {
  const MB = 1024 * 1024
  const file = (id: string, size: number) => ({
    id,
    name: `${id}.pdf`,
    type: 'application/pdf' as const,
    size
  })
  const fitted = fitAttachments([
    { role: 'user', content: '一', attachments: [file('a', 8 * MB), file('b', 4 * MB)] },
    { role: 'assistant', content: '答' },
    { role: 'user', content: '二', attachments: [file('c', 10 * MB)] },
    { role: 'assistant', content: '答' },
    { role: 'user', content: '三', attachments: [file('d', 5 * MB)] }
  ])
  // d (5) and c (10) fit; b (4) makes 19 and fits; a (8) does not.
  assert.deepEqual(
    fitted.turns.map((turn) => turn.attachments?.map((item) => item.id) ?? []),
    [['b'], [], ['c'], [], ['d']]
  )
  assert.equal(fitted.leftOut, 1)
  // A file whose content is gone is never sent.
  const history = chatHistory([
    {
      id: '1',
      role: 'user',
      content: '看',
      purpose: 'chat',
      state: 'done',
      attachments: [{ ...file('x', 10), missing: true }, file('y', 10)]
    }
  ])
  assert.deepEqual(
    history.turns[0].attachments?.map((item) => item.id),
    ['y']
  )
})

test('review: once a file does not fit, older ones are left out too', () => {
  const MB = 1024 * 1024
  const file = (id: string, size: number) => ({
    id,
    name: `${id}.pdf`,
    type: 'application/pdf' as const,
    size
  })
  const fitted = fitAttachments([
    { role: 'user', content: '一', attachments: [file('small', 1 * MB)] },
    { role: 'assistant', content: '答' },
    { role: 'user', content: '二', attachments: [file('big', 15 * MB)] },
    { role: 'assistant', content: '答' },
    { role: 'user', content: '三', attachments: [file('new', 10 * MB)] }
  ])
  assert.deepEqual(
    fitted.turns.map((turn) => turn.attachments?.map((item) => item.id) ?? []),
    [[], [], [], [], ['new']],
    'the older small file is not sent when a newer one was left out'
  )
  assert.equal(fitted.leftOut, 2)
})
