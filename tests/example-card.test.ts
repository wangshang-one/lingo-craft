import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultExampleTarget,
  duplicateExample,
  exampleCardRequest,
  selectedExampleItems,
  type ExampleCardState
} from '../src/renderer/src/features/assistant/example-card'
import { prepareChat } from '../src/main/modules/ai'
import type { AiChatTurn, AiContext } from '../src/shared/contracts/ai'

function card(): ExampleCardState {
  const original = { ja: '食べる。', reading: 'たべる。', zh: '吃。' }
  return {
    id: 'card-request-001',
    messageId: 'answer',
    model: 'model-original',
    target: { kind: 'entry', entryId: 'word-1' },
    targetInfo: {
      ok: true,
      entryId: 'word-1',
      headword: '食べる',
      reading: 'たべる',
      saved: false,
      examples: []
    },
    targetVersion: 1,
    loading: false,
    addToWords: true,
    phase: 'pending',
    items: [
      {
        ...original,
        original,
        selected: true,
        selectionTouched: false,
        keepReading: true,
        keepZh: true
      }
    ]
  }
}
test('cards require a target and selection; field omission, edits and bookmark consent have explicit payloads', () => {
  const draft = card()
  assert.equal(exampleCardRequest({ ...draft, target: null }), null)
  assert.equal(
    exampleCardRequest({ ...draft, items: [{ ...draft.items[0], selected: false }] }),
    null
  )
  const changed = exampleCardRequest({
    ...draft,
    items: [{ ...draft.items[0], ja: 'パンを食べる。', keepReading: false, keepZh: false }]
  })!
  assert.equal(changed.examples[0].edited, true)
  assert.equal(changed.examples[0].reading, null)
  assert.equal(changed.examples[0].zh, null)
  assert.equal(changed.addToWords, true)
  assert.equal(changed.model, 'model-original')
  assert.equal(
    exampleCardRequest({
      ...draft,
      targetInfo: {
        ...(draft.targetInfo as Extract<typeof draft.targetInfo, { ok: true }>),
        saved: true
      }
    })!.addToWords,
    false,
    'a hidden bookmark choice cannot authorize re-adding a removed word'
  )
})
test('existing Japanese is skipped; an uncertain retry keeps exactly the submitted request', () => {
  const draft = card()
  const request = exampleCardRequest(draft)!
  const submitted = {
    ...draft,
    phase: 'failed' as const,
    submitted: request,
    target: null,
    items: []
  }
  assert.equal(exampleCardRequest(submitted), request)
  const existing = {
    ...draft,
    targetInfo: {
      ok: true as const,
      entryId: 'word-1',
      headword: '食べる',
      reading: 'たべる',
      saved: true,
      examples: [
        {
          id: 'example-1',
          entryId: 'word-1',
          ja: ' 食べる。 ',
          reading: null,
          zh: null,
          model: 'test',
          source: 'ai' as const,
          edited: false,
          createdAt: '2026-11-15T00:00:00Z'
        }
      ]
    }
  }
  assert.equal(duplicateExample(existing, '食べる。'), true)
  assert.equal(selectedExampleItems(existing).length, 0)
  assert.equal(exampleCardRequest(existing), null)
})
test('defaults follow the latest attached word but never guess for selections or ambiguous attachments; local identity stays local', () => {
  const target = { kind: 'entry' as const, entryId: 'private-local-id' }
  const context: AiContext = { id: 'c1', kind: 'word', text: '食べる', wordTarget: target }
  const turns: AiChatTurn[] = [
    { role: 'user', content: '例句', contexts: [context] },
    { role: 'assistant', content: 'group' },
    { role: 'user', content: '简单一点' }
  ]
  assert.deepEqual(defaultExampleTarget(turns), target)
  assert.equal(
    defaultExampleTarget([
      ...turns,
      {
        role: 'user',
        content: '其他句子',
        contexts: [{ id: 'c2', kind: 'selection', text: '飲みます' }]
      }
    ]),
    null
  )
  assert.equal(
    defaultExampleTarget([
      {
        role: 'user',
        content: 'two',
        contexts: [
          context,
          { ...context, id: 'other', wordTarget: { kind: 'entry', entryId: 'other-word' } }
        ]
      }
    ]),
    null
  )
  assert.equal(
    prepareChat({ turnId: 'request', purpose: 'examples', turns }).turns[0].content.includes(
      'private-local-id'
    ),
    false
  )
})
