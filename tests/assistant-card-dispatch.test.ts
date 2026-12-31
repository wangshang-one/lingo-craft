import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatDispatchedWrite, SavedChat } from '../src/shared/contracts/chats'
import type { OperationRequest } from '../src/shared/contracts/operations'
import type { ExampleSaveRequest } from '../src/shared/contracts/words'
import {
  sendChangeItems,
  sendExampleSave,
  sendNoteOperation,
  storeDispatch,
  type CardWriteApi,
  type ChangeItem,
  type ChangeKind,
  type SendGate
} from '../src/renderer/src/features/assistant/card-dispatch'
import {
  openSavedConversation,
  writesInFlight,
  type OpenConversationDeps
} from '../src/renderer/src/features/assistant/open-conversation'
import type { AssistantMessage } from '../src/renderer/src/features/assistant/state'

// A11: a proposal card's writes are recorded with the conversation before they
// are sent, never sent without that record, and the conversation is not
// replaced or continued while writes are on their way or being looked up.

function fakeApi(calls: string[]): CardWriteApi {
  return {
    words: {
      save: async (request) => {
        calls.push(`words.save:${request.requestId}`)
        return { ok: true, entryId: 'entry-new' }
      },
      unsave: async (entryId) => {
        calls.push(`words.unsave:${entryId}`)
        return { ok: true }
      },
      deleteExample: async (id) => {
        calls.push(`words.deleteExample:${id}`)
        return { ok: true }
      },
      saveExamples: async (request) => {
        calls.push(`words.saveExamples:${request.requestId}`)
        return { ok: true, entryId: 'entry-1', exampleIds: ['x'], savedCount: 1, duplicateCount: 0 }
      }
    },
    notes: {
      life: async (request) => {
        calls.push(`notes.life:${request.requestId}`)
        return { ok: true, noteId: request.noteId, revision: 'r2' }
      },
      save: async (request) => {
        calls.push(`notes.save:${request.requestId}`)
        return {
          kind: 'committed',
          requestId: request.requestId,
          noteId: 'note-1',
          revision: 'r2',
          titleRevision: 'r2',
          bodyRevision: 'r2',
          changeCursor: 1
        }
      }
    }
  }
}

function gate(calls: string[], stored: boolean | 'throws' = true, canApply = () => true) {
  const recorded: (readonly ChatDispatchedWrite[])[] = []
  const value: SendGate = {
    record: async (proposalId, writes) => {
      calls.push(`record:${proposalId}`)
      recorded.push(writes)
      if (stored === 'throws') throw new Error('save failed')
      return stored
    },
    canApply
  }
  return { gate: value, recorded }
}

const item = (key: string, fields: Partial<ChangeItem>): ChangeItem => ({
  key,
  label: key,
  detail: null,
  selected: true,
  problem: null,
  requestId: `request-${key}`,
  ...fields
})

const cards: { kind: ChangeKind; items: ChangeItem[]; call: string; write: ChatDispatchedWrite }[] =
  [
    {
      kind: 'add-words',
      items: [
        item('a', {
          entry: {
            language: 'ja',
            headword: '食べる',
            reading: 'たべる',
            source: { kind: 'jmdict', sourceId: 1358280, packDigest: 'd' }
          }
        })
      ],
      call: 'words.save:request-a',
      write: { kind: 'word-save', requestId: 'request-a', sourceId: 1358280 }
    },
    {
      kind: 'remove-words',
      items: [item('b', { entryId: 'entry-1' })],
      call: 'words.unsave:entry-1',
      write: { kind: 'word-remove', entryId: 'entry-1' }
    },
    {
      kind: 'delete-examples',
      items: [item('c', { exampleId: 'example-1' })],
      call: 'words.deleteExample:example-1',
      write: { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-1' }
    },
    {
      kind: 'trash-notes',
      items: [item('d', { noteId: 'note-1', revision: 'r1' })],
      call: 'notes.life:request-d',
      write: { kind: 'note-trash', noteId: 'note-1', requestId: 'request-d' }
    }
  ]

test('each change card kind records its writes before sending them', async () => {
  for (const card of cards) {
    const calls: string[] = []
    const { gate: recordFirst, recorded } = gate(calls)
    const done: string[] = []
    const result = await sendChangeItems(
      { kind: card.kind, proposalId: 'p1', entryId: 'entry-1', items: card.items },
      {
        gate: recordFirst,
        api: fakeApi(calls),
        live: () => true,
        done: (key) => done.push(key)
      }
    )
    assert.deepEqual(result, {}, card.kind)
    assert.deepEqual(calls, ['record:p1', card.call], card.kind)
    assert.deepEqual(recorded, [[card.write]], card.kind)
    assert.deepEqual(done, [card.items[0].key])
  }
})

test('a change card sends nothing when its record is not stored or the run stopped', async () => {
  for (const stored of [false, 'throws'] as const)
    for (const card of cards) {
      const calls: string[] = []
      const result = await sendChangeItems(
        { kind: card.kind, proposalId: 'p1', entryId: 'entry-1', items: card.items },
        { gate: gate(calls, stored).gate, api: fakeApi(calls), live: () => true, done: () => {} }
      )
      assert.deepEqual(result, { error: 'not_recorded' })
      assert.deepEqual(calls, ['record:p1'], `${card.kind} ${stored}`)
    }
  // Stopped while the record was being stored.
  let running = true
  const calls: string[] = []
  const stopping: SendGate = {
    record: async () => {
      running = false
      return true
    },
    canApply: () => running
  }
  const card = cards[0]
  assert.deepEqual(
    await sendChangeItems(
      { kind: card.kind, proposalId: 'p1', entryId: null, items: card.items },
      { gate: stopping, api: fakeApi(calls), live: () => true, done: () => {} }
    ),
    { error: 'stopped' }
  )
  assert.deepEqual(calls, [])
})

test('a multi-item card stops once it is cleared; what ran before is recorded on a retry', async () => {
  const calls: string[] = []
  const { gate: recordFirst, recorded } = gate(calls)
  let live = true
  const items = [
    item('x', { entryId: 'entry-x', done: true }),
    item('y', { entryId: 'entry-y' }),
    item('z', { entryId: 'entry-z' }),
    item('skip', { entryId: 'entry-skip', selected: false })
  ]
  const result = await sendChangeItems(
    { kind: 'remove-words', proposalId: 'p1', entryId: null, items },
    {
      gate: recordFirst,
      api: fakeApi(calls),
      live: () => live,
      done: () => {
        // Another conversation was opened after the first item.
        live = false
      }
    }
  )
  assert.deepEqual(result, { error: 'stopped' })
  assert.deepEqual(calls, ['record:p1', 'words.unsave:entry-y'])
  assert.deepEqual(
    recorded[0].map((write) => (write.kind === 'word-remove' ? write.entryId : '')),
    ['entry-x', 'entry-y', 'entry-z']
  )
})

const noteRequest = (useCase: string, noteId?: string): OperationRequest => ({
  contractVersion: 1,
  libraryId: 'library-1',
  requestId: 'request-note',
  useCaseVersion: 1,
  useCase,
  input: noteId ? { noteId } : { title: 'T' }
})
const exampleRequest: ExampleSaveRequest = {
  requestId: 'request-examples',
  target: { kind: 'entry', entryId: 'entry-1' },
  addToWords: false,
  model: 'm',
  examples: [{ ja: '食べる。', reading: null, zh: null, edited: false }]
}

test('note and example cards record before saving and send nothing without the record', async () => {
  const calls: string[] = []
  const { gate: recordFirst, recorded } = gate(calls)
  const api = fakeApi(calls)
  const update = await sendNoteOperation(
    recordFirst,
    'p1',
    noteRequest('notes.update', 'note-1'),
    api.notes
  )
  assert.equal(update.sent, true)
  const created = await sendNoteOperation(recordFirst, 'p2', noteRequest('notes.create'), api.notes)
  assert.equal(created.sent, true)
  const examples = await sendExampleSave(recordFirst, 'p3', exampleRequest, api.words)
  assert.equal(examples.sent, true)
  assert.deepEqual(calls, [
    'record:p1',
    'notes.save:request-note',
    'record:p2',
    'notes.save:request-note',
    'record:p3',
    'words.saveExamples:request-examples'
  ])
  assert.deepEqual(recorded, [
    [
      {
        kind: 'note-operation',
        useCase: 'notes.update',
        requestId: 'request-note',
        noteId: 'note-1'
      }
    ],
    [{ kind: 'note-operation', useCase: 'notes.create', requestId: 'request-note' }],
    [{ kind: 'examples-save', requestId: 'request-examples' }]
  ])

  // Not stored (or the save threw): nothing is sent.
  for (const stored of [false, 'throws'] as const) {
    const blocked: string[] = []
    const failing = gate(blocked, stored).gate
    const apiBlocked = fakeApi(blocked)
    assert.deepEqual(
      await sendNoteOperation(failing, 'p1', noteRequest('notes.append', 'n'), apiBlocked.notes),
      { sent: false, reason: 'not_recorded' }
    )
    assert.deepEqual(await sendExampleSave(failing, 'p3', exampleRequest, apiBlocked.words), {
      sent: false,
      reason: 'not_recorded'
    })
    assert.deepEqual(blocked, ['record:p1', 'record:p3'])
  }

  // Stop pressed (or the connection changed) while the record was stored.
  let running = true
  const stoppedCalls: string[] = []
  const stopping: SendGate = {
    record: async () => {
      running = false
      return true
    },
    canApply: () => running
  }
  const apiStopped = fakeApi(stoppedCalls)
  assert.deepEqual(await sendExampleSave(stopping, 'p3', exampleRequest, apiStopped.words), {
    sent: false,
    reason: 'stopped'
  })
  running = true
  assert.deepEqual(
    await sendNoteOperation(stopping, 'p1', noteRequest('notes.create'), apiStopped.notes),
    { sent: false, reason: 'stopped' }
  )
  assert.deepEqual(stoppedCalls, [])

  // A save the user started from a reply (no proposal) has nothing to record.
  const direct: string[] = []
  const directApi = fakeApi(direct)
  assert.equal(
    (
      await sendNoteOperation(
        gate(direct, false).gate,
        undefined,
        noteRequest('notes.create'),
        directApi.notes
      )
    ).sent,
    true
  )
  assert.deepEqual(direct, ['notes.save:request-note'])
})

test('the record counts as stored only once the conversation save is confirmed', async () => {
  const write: ChatDispatchedWrite = { kind: 'examples-save', requestId: 'request-examples' }
  const steps: string[] = []
  const deps = (overrides: Partial<Parameters<typeof storeDispatch>[1]>) => ({
    status: async () => ({ available: true as const, libraryId: 'library-1' }),
    apply: () => {
      steps.push('apply')
      return true
    },
    persist: async () => {
      steps.push('persist')
      return true
    },
    waitMs: 50,
    ...overrides
  })
  assert.equal(await storeDispatch([write], deps({})), true)
  assert.deepEqual(steps, ['apply', 'persist'])
  steps.length = 0
  // The library is unavailable: nothing is applied or saved.
  assert.equal(
    await storeDispatch(
      [write],
      deps({ status: async () => ({ available: false, reason: 'database_unavailable' }) })
    ),
    false
  )
  assert.equal(
    await storeDispatch([write], deps({ status: () => Promise.reject(new Error('closed')) })),
    false
  )
  assert.deepEqual(steps, [])
  // The proposal is no longer in this conversation.
  assert.equal(await storeDispatch([write], deps({ apply: () => false })), false)
  // The save failed, threw, or took too long.
  assert.equal(await storeDispatch([write], deps({ persist: async () => false })), false)
  assert.equal(
    await storeDispatch([write], deps({ persist: () => Promise.reject(new Error('disk')) })),
    false
  )
  assert.equal(
    await storeDispatch([write], deps({ persist: () => new Promise<boolean>(() => {}) })),
    false
  )
  assert.equal(await storeDispatch([], deps({})), false)
})

test('reopening is refused while a card writes; questions wait for the lookups', async () => {
  assert.equal(writesInFlight([{ phase: 'saved' }, { phase: 'saving' }]), true)
  assert.equal(writesInFlight([{ phase: 'undoing' }]), true)
  assert.equal(writesInFlight([{ phase: 'pending' }, { phase: 'failed' }]), false)

  const chat: SavedChat = {
    id: 'chat-1',
    title: 'T',
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    messages: 2,
    items: []
  }
  const messages: AssistantMessage[] = [
    { id: 'q', role: 'user', content: '加入', purpose: 'chat', state: 'done' },
    {
      id: 'a',
      role: 'assistant',
      content: '好',
      purpose: 'chat',
      state: 'done',
      proposals: [{ kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }],
      proposalStatuses: ['outcome_unknown'],
      proposalDispatches: [
        {
          state: 'dispatched',
          libraryId: 'library-1',
          writes: [{ kind: 'word-save', requestId: 'request-0001', sourceId: null }]
        }
      ]
    }
  ]
  let held = false
  const sendAllowed = () => !held
  let writing = false
  let releaseLookup: () => void = () => {}
  const steps: string[] = []
  const deps: OpenConversationDeps = {
    busy: () => held,
    writesInFlight: () => writing,
    hold: () => {
      held = true
    },
    release: () => {
      held = false
    },
    chats: {
      open: async () => {
        steps.push('open')
        return { ok: true, chat }
      }
    },
    reconcileApi: {
      words: {
        requestOutcome: async () => {
          steps.push('lookup')
          await new Promise<void>((resolve) => {
            releaseLookup = resolve
          })
          return { ok: true, outcome: 'applied' }
        },
        detail: async () => ({ ok: false, code: 'not_found' })
      },
      notes: {
        requestOutcome: async (_useCase, requestId) => ({ kind: 'not_found', requestId }),
        lifeOutcome: async () => ({ kind: 'not_found' }),
        details: async () => ({ kind: 'missing' }),
        status: async () => ({ available: true, libraryId: 'library-1' })
      }
    },
    show: () => {
      steps.push('show')
      return messages
    },
    isCurrent: () => true,
    applyReconciled: async (reconciled) => {
      steps.push(`apply:${reconciled.map((item) => item.status).join(',')}`)
    },
    reconcileWaitMs: 1000
  }

  // A card still sending: nothing is read or replaced.
  writing = true
  assert.equal(await openSavedConversation('chat-1', deps), 'writing')
  assert.equal(steps.length, 0)
  assert.equal(held, false)

  // While the lookups run, questions cannot be sent.
  writing = false
  const opening = openSavedConversation('chat-1', deps)
  for (let more = 0; more < 1000 && !steps.includes('lookup'); more++)
    await Promise.race([opening, new Promise((resolve) => setTimeout(resolve, 1))])
  assert.deepEqual(steps, ['open', 'show', 'lookup'])
  assert.equal(sendAllowed(), false)
  assert.equal(await Promise.race([opening, Promise.resolve('waiting')]), 'waiting')
  releaseLookup()
  assert.equal(await opening, 'opened')
  assert.equal(sendAllowed(), true)
  assert.deepEqual(steps, ['open', 'show', 'lookup', 'apply:completed'])

  // A card confirmed while the conversation was being read: not replaced.
  steps.length = 0
  const late: OpenConversationDeps = {
    ...deps,
    chats: {
      ...deps.chats,
      open: async () => {
        writing = true
        return { ok: true, chat }
      }
    }
  }
  assert.equal(await openSavedConversation('chat-1', late), 'writing')
  assert.deepEqual(steps, [])
  assert.equal(held, false)
})
