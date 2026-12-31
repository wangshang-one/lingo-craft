import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openEngine, type DatabaseEngine } from '../src/main/database/connection'
import { serveDatabase, type ServerPort } from '../src/main/database/worker'
import { connectDatabase, type DatabaseClient } from '../src/main/database'
import { chatToSave, savedMessage } from '../src/main/use-cases/chats'
import { CHAT_LIMITS, type ChatProposalDispatch } from '../src/shared/contracts/chats'
import type { AiSaveProposal } from '../src/shared/contracts/ai'
import type { NoteDetailsResult, NoteReconcileResult } from '../src/shared/contracts/notes'
import type { WordDetailResult } from '../src/shared/contracts/words'
import {
  applyReconciled,
  combinedStatus,
  pendingDispatches,
  reconcileDispatches,
  type ReconcileApi
} from '../src/renderer/src/features/assistant/reconcile'
import {
  chatHistory,
  clearProposalDispatch,
  emptyAssistant,
  recordProposalDispatch,
  recordProposalStatuses,
  type AssistantMessage
} from '../src/renderer/src/features/assistant/state'

// A11: proposed writes are stored as dispatched before they are sent; a reopened
// conversation looks them up read-only and the next turn carries the receipt.

async function withDatabase(
  run: (context: {
    engine: DatabaseEngine
    client: DatabaseClient
    changes(): number
  }) => Promise<void>
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-reconcile-'))
  const engine = await openEngine({
    file: path.join(directory, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, 'backups')
  })
  const { port1, port2 } = new MessageChannel()
  try {
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    // Rows changed on this connection so far: a lookup must not add any.
    const changes = () =>
      Number(engine.transaction((db) => db.prepare('SELECT total_changes() AS n').get()?.n))
    await run({ engine, client, changes })
  } finally {
    port1.close()
    engine.close()
    await rm(directory, { recursive: true, force: true })
  }
}

const entry = {
  language: 'ja' as const,
  headword: '食べる',
  reading: 'たべる',
  source: { kind: 'jmdict' as const, sourceId: 1358280, packDigest: 'a'.repeat(64) }
}

test('words: request outcomes come from receipts and derived IDs, without writing', () =>
  withDatabase(async ({ client, changes }) => {
    const examples = randomUUID()
    const saved = await client.call('words.saveExamples', {
      requestId: examples,
      target: { kind: 'dictionary', entry },
      addToWords: true,
      model: 'gpt-test',
      examples: [{ ja: '毎朝パンを食べます。', reading: null, zh: null, edited: false }]
    })
    assert.ok(saved.ok)
    const loose = randomUUID()
    const looseSave = await client.call('words.save', {
      requestId: loose,
      entry: { language: 'ja', headword: 'ぴえん', reading: 'ぴえん', source: null }
    })
    assert.equal(looseSave.kind, 'saved')
    const before = changes()
    const outcome = (lookup: unknown) => client.call('words.requestOutcome', lookup)
    assert.deepEqual(await outcome({ kind: 'examples', requestId: examples }), {
      ok: true,
      outcome: 'applied'
    })
    assert.deepEqual(await outcome({ kind: 'examples', requestId: randomUUID() }), {
      ok: true,
      outcome: 'not_applied'
    })
    // The example save also put 食べる in the word list.
    assert.deepEqual(await outcome({ kind: 'save', requestId: randomUUID(), sourceId: 1358280 }), {
      ok: true,
      outcome: 'applied'
    })
    assert.deepEqual(await outcome({ kind: 'save', requestId: randomUUID(), sourceId: 99 }), {
      ok: true,
      outcome: 'not_applied'
    })
    assert.deepEqual(await outcome({ kind: 'save', requestId: loose, sourceId: null }), {
      ok: true,
      outcome: 'applied'
    })
    assert.deepEqual(await outcome({ kind: 'save', requestId: randomUUID(), sourceId: null }), {
      ok: true,
      outcome: 'not_applied'
    })
    for (const bad of [
      null,
      { kind: 'examples', requestId: 'short' },
      { kind: 'save', requestId: randomUUID(), sourceId: 0 },
      { kind: 'save', requestId: randomUUID() },
      { kind: 'other', requestId: randomUUID() }
    ])
      assert.deepEqual(await outcome(bad), { ok: false, code: 'invalid_request' }, String(bad))
    assert.equal(changes(), before, 'lookups never write')

    // Removed from the list since: the library cannot tell whether this save ran.
    const entryId = saved.ok ? saved.entryId : ''
    assert.equal((await client.call('words.unsave', { entryId })).kind, 'removed')
    const afterRemoval = changes()
    assert.deepEqual(await outcome({ kind: 'save', requestId: randomUUID(), sourceId: 1358280 }), {
      ok: true,
      outcome: 'unknown'
    })
    assert.equal(changes(), afterRemoval)
  }))

test('notes: a receipt is found by use case and request ID alone, without writing', () =>
  withDatabase(async ({ engine, client, changes }) => {
    const libraryId = engine.status.libraryId
    const bodyJson = JSON.stringify({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { blockId: 'b0' },
            content: [{ type: 'text', text: 'こんにちは' }]
          }
        ]
      }
    })
    const created = await client.call('notes.submit', {
      source: 'ui',
      request: {
        contractVersion: 1,
        libraryId,
        requestId: 'create-0001',
        useCase: 'notes.create',
        useCaseVersion: 1,
        input: { contractVersion: 1, libraryId, title: '第一课', bodyJson }
      }
    })
    assert.equal(created.kind, 'committed')
    const conflict = await client.call('notes.submit', {
      source: 'ui',
      request: {
        contractVersion: 1,
        libraryId,
        requestId: 'update-0001',
        useCase: 'notes.update',
        useCaseVersion: 1,
        input: {
          contractVersion: 1,
          libraryId,
          noteId: created.kind === 'committed' ? created.noteId : '',
          changes: { body: { expectedRevision: 'stale', json: bodyJson } }
        }
      }
    })
    assert.equal(conflict.kind, 'not_committed')
    const before = changes()
    const outcome = (useCase: string, requestId: string): Promise<NoteReconcileResult> =>
      client.call('notes.outcome', { source: 'ui', request: { useCase, requestId } })
    assert.deepEqual(await outcome('notes.create', 'create-0001'), created)
    assert.deepEqual(await outcome('notes.update', 'update-0001'), conflict)
    // The same request ID under another use case is another request.
    assert.deepEqual(await outcome('notes.append', 'create-0001'), {
      kind: 'not_found',
      requestId: 'create-0001'
    })
    assert.deepEqual(await outcome('notes.delete', 'create-0001'), {
      kind: 'rejected',
      reason: 'invalid_request'
    })
    assert.deepEqual(await outcome('notes.create', ''), {
      kind: 'rejected',
      reason: 'invalid_request'
    })
    assert.equal(changes(), before, 'lookups never write')
  }))

test('notes: a trash receipt is found by its request ID alone, without writing', () =>
  withDatabase(async ({ engine, client, changes }) => {
    const libraryId = engine.status.libraryId
    const created = await client.call('notes.submit', {
      source: 'ui',
      request: {
        contractVersion: 1,
        libraryId,
        requestId: 'create-0002',
        useCase: 'notes.create',
        useCaseVersion: 1,
        input: {
          contractVersion: 1,
          libraryId,
          title: '回收',
          bodyJson: JSON.stringify({
            schemaVersion: 1,
            document: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  attrs: { blockId: 'b0' },
                  content: [{ type: 'text', text: '旧' }]
                }
              ]
            }
          })
        }
      }
    })
    assert.ok(created.kind === 'committed')
    const trashed = await client.call('notes.life', {
      requestId: 'trash-0001',
      noteId: created.noteId,
      revision: created.revision,
      deleted: true
    })
    assert.equal(trashed.ok, true)
    const before = changes()
    assert.deepEqual(await client.call('notes.lifeOutcome', { requestId: 'trash-0001' }), {
      kind: 'found',
      result: trashed
    })
    assert.deepEqual(await client.call('notes.lifeOutcome', { requestId: 'trash-0002' }), {
      kind: 'not_found'
    })
    assert.deepEqual(await client.call('notes.lifeOutcome', { requestId: '' }), {
      kind: 'rejected',
      reason: 'invalid_request'
    })
    assert.equal(changes(), before, 'lookups never write')
  }))

const addWords: AiSaveProposal = {
  kind: 'add-words',
  words: [{ headword: '食べる', reading: 'たべる' }]
}
const deleteExamples: AiSaveProposal = {
  kind: 'delete-examples',
  entryId: 'entry-1',
  exampleIds: ['example-1', 'example-2']
}
const removeWords: AiSaveProposal = { kind: 'remove-words', entryIds: ['entry-1'] }
const dispatch = (writes: unknown[]): ChatProposalDispatch =>
  ({ state: 'dispatched', libraryId: 'library-1', writes }) as ChatProposalDispatch
const wordSave = { kind: 'word-save', requestId: 'request-0001', sourceId: 1358280 }
const answer = (proposals: AiSaveProposal[], statuses: unknown[], dispatches: unknown[]) => ({
  role: 'assistant',
  content: '好的',
  purpose: 'chat',
  state: 'done',
  proposals,
  proposalStatuses: statuses,
  proposalDispatches: dispatches
})
const storedDispatches = (proposal: AiSaveProposal, record: unknown) =>
  savedMessage(answer([proposal], ['outcome_unknown'], [record]))?.proposalDispatches

test('saved conversations keep dispatch records only while the outcome is unknown', () => {
  const kept = savedMessage(
    answer([addWords], ['outcome_unknown'], [{ ...dispatch([wordSave]), extra: 'dropped' }])
  )
  assert.deepEqual(kept?.proposalDispatches, [dispatch([wordSave])])
  // Settled: no lookup is needed, so the record is not stored.
  assert.equal(
    savedMessage(answer([addWords], ['completed'], [dispatch([wordSave])]))?.proposalDispatches,
    undefined
  )
  const rejected: unknown[] = [
    dispatch([]),
    dispatch(Array.from({ length: CHAT_LIMITS.dispatchWrites + 1 }, () => wordSave)),
    dispatch([{ kind: 'note-trash', noteId: 'note-1', requestId: 'request-0009' }]),
    dispatch([{ ...wordSave, requestId: 'short' }]),
    dispatch([{ ...wordSave, sourceId: -1 }]),
    dispatch([{ kind: 'word-save', sourceId: null }]),
    { ...dispatch([wordSave]), state: 'prepared' },
    { ...dispatch([wordSave]), libraryId: '' },
    'dispatched'
  ]
  for (const record of rejected)
    assert.equal(storedDispatches(addWords, record), undefined, JSON.stringify(record))
  // Each kind of proposal names its own writes, and only items it proposed.
  const exampleWrites = [
    { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-1' },
    { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-2' }
  ]
  assert.deepEqual(storedDispatches(deleteExamples, dispatch(exampleWrites)), [
    dispatch(exampleWrites)
  ])
  for (const write of [
    { kind: 'example-delete', entryId: 'entry-2', exampleId: 'example-1' },
    { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-9' }
  ])
    assert.equal(storedDispatches(deleteExamples, dispatch([write])), undefined)
  const removal = { kind: 'word-remove', entryId: 'entry-1' }
  assert.deepEqual(storedDispatches(removeWords, dispatch([removal])), [dispatch([removal])])
  assert.equal(
    storedDispatches(removeWords, dispatch([{ kind: 'word-remove', entryId: 'entry-9' }])),
    undefined
  )
  const trash: AiSaveProposal = { kind: 'trash-notes', noteIds: ['note-1'] }
  const trashWrite = { kind: 'note-trash', noteId: 'note-1', requestId: 'request-0005' }
  assert.deepEqual(storedDispatches(trash, dispatch([trashWrite])), [dispatch([trashWrite])])
  for (const write of [
    { ...trashWrite, noteId: 'note-9' },
    { kind: 'note-trash', noteId: 'note-1' }
  ])
    assert.equal(storedDispatches(trash, dispatch([write])), undefined, JSON.stringify(write))
  // A rewrite names its own note, once.
  const edit: AiSaveProposal = { kind: 'edit-note', noteId: 'note-1', title: null, text: '新' }
  const update = {
    kind: 'note-operation',
    useCase: 'notes.update',
    requestId: 'request-0002',
    noteId: 'note-1'
  }
  assert.deepEqual(storedDispatches(edit, dispatch([update])), [dispatch([update])])
  for (const record of [
    dispatch([{ ...update, useCase: 'notes.create' }]),
    dispatch([{ ...update, noteId: 'note-2' }]),
    dispatch([update, { ...update, requestId: 'request-0003' }])
  ])
    assert.equal(storedDispatches(edit, record), undefined, JSON.stringify(record))
  // A note card: a new note (no ID yet) or an append to the chosen note, once.
  const note: AiSaveProposal = { kind: 'note', note: { title: 'T', text: '正文', noteId: null } }
  const create = { kind: 'note-operation', useCase: 'notes.create', requestId: 'request-0006' }
  const append = { ...create, useCase: 'notes.append', noteId: 'note-3' }
  assert.deepEqual(storedDispatches(note, dispatch([create])), [dispatch([create])])
  assert.deepEqual(storedDispatches(note, dispatch([append])), [dispatch([append])])
  for (const record of [
    dispatch([{ ...create, noteId: 'note-3' }]),
    dispatch([{ ...append, noteId: undefined }]),
    dispatch([create, append])
  ])
    assert.equal(storedDispatches(note, record), undefined, JSON.stringify(record))
  const examples: AiSaveProposal = {
    kind: 'examples',
    entryId: null,
    examples: { examples: [{ ja: '食べる。', reading: 'たべる。', zh: '吃。' }] }
  }
  const save = { kind: 'examples-save', requestId: 'request-0003' }
  assert.equal(storedDispatches(examples, dispatch([save, save])), undefined)
  // The records survive the whole save path with the conversation.
  const stored = chatToSave({
    id: 'chat-1',
    items: [
      { role: 'user', content: '加入生词本', purpose: 'chat', state: 'done' },
      answer(
        [addWords, examples],
        ['outcome_unknown', 'outcome_unknown'],
        [dispatch([wordSave]), dispatch([save])]
      )
    ]
  })
  assert.ok(stored.kind === 'ok')
  assert.deepEqual(stored.chat.items[1].proposalDispatches, [
    dispatch([wordSave]),
    dispatch([save])
  ])
})

test('dispatch records are set with an unknown status, cleared once settled or undo starts', () => {
  const state = {
    ...emptyAssistant(),
    messages: [
      {
        id: 'answer',
        role: 'assistant' as const,
        content: '',
        purpose: 'chat' as const,
        state: 'streaming' as const,
        proposals: [addWords, deleteExamples],
        proposalIds: ['p1', 'p2'],
        proposalStatuses: [null, 'awaiting_user_confirmation' as const]
      }
    ]
  }
  const recorded = recordProposalDispatch(state, 'p2', dispatch([wordSave]))
  assert.deepEqual(recorded.messages[0].proposalStatuses, [null, 'outcome_unknown'])
  assert.deepEqual(recorded.messages[0].proposalDispatches, [null, dispatch([wordSave])])
  assert.equal(recordProposalDispatch(state, 'missing', dispatch([wordSave])), state)
  // A lost reply keeps the record; the result clears it.
  const unknown = recordProposalStatuses(recorded, new Map([['p2', 'outcome_unknown' as const]]))
  assert.equal(unknown, recorded)
  const done = recordProposalStatuses(recorded, new Map([['p2', 'completed' as const]]))
  assert.deepEqual(done.messages[0].proposalStatuses, [null, 'completed'])
  assert.equal(done.messages[0].proposalDispatches, undefined)
  // An undo attempt drops the record; the receipt stays as the undo sets it.
  const undoing = clearProposalDispatch(recorded, 'p2')
  assert.equal(undoing.messages[0].proposalDispatches, undefined)
  assert.deepEqual(undoing.messages[0].proposalStatuses, [null, 'outcome_unknown'])
  assert.equal(clearProposalDispatch(undoing, 'p2'), undoing)
})

test('a reopened conversation looks unsettled writes up and the next turn carries the receipt', async () => {
  assert.equal(combinedStatus(['applied', 'applied']), 'completed')
  assert.equal(combinedStatus(['not_applied']), 'failed')
  assert.equal(combinedStatus(['applied', 'not_applied']), 'partially_completed')
  assert.equal(combinedStatus(['applied', 'unknown']), 'outcome_unknown')
  assert.equal(combinedStatus([]), 'outcome_unknown')

  const calls: string[] = []
  const detail = (saved: boolean, examples: string[]): WordDetailResult => ({
    ok: true,
    word: {
      entryId: 'entry-1',
      headword: '食べる',
      reading: 'たべる',
      source: null,
      saved,
      dictionary: null,
      encounters: [],
      examples: examples.map((id) => ({
        id,
        entryId: 'entry-1',
        ja: '例',
        reading: null,
        zh: null,
        edited: false,
        source: 'ai',
        model: 'm',
        createdAt: '2026-11-20T00:00:00Z'
      }))
    }
  })
  // note-2 still exists; note-1 was deleted forever.
  const existing = new Set(['note-2'])
  let libraryId = 'library-1'
  const api: ReconcileApi = {
    words: {
      requestOutcome: async (lookup) => {
        calls.push(`words.requestOutcome:${lookup.requestId}`)
        return { ok: true, outcome: lookup.requestId === 'request-0001' ? 'applied' : 'unknown' }
      },
      detail: async (entryId) => {
        calls.push(`words.detail:${entryId}`)
        return detail(false, ['example-2'])
      }
    },
    notes: {
      requestOutcome: async (useCase, requestId) => {
        calls.push(`notes.requestOutcome:${useCase}:${requestId}`)
        return { kind: 'not_found', requestId }
      },
      lifeOutcome: async (requestId) => {
        calls.push(`notes.lifeOutcome:${requestId}`)
        return requestId === 'trash-0001'
          ? { kind: 'found', result: { ok: true, noteId: 'note-2', revision: 'r2' } }
          : { kind: 'not_found' }
      },
      details: async (noteId) => {
        calls.push(`notes.details:${noteId}`)
        return existing.has(noteId)
          ? ({ kind: 'found', deleted: false } as unknown as NoteDetailsResult)
          : { kind: 'missing' }
      },
      status: async () => ({ available: true, libraryId })
    }
  }
  const editMissing: AiSaveProposal = {
    kind: 'edit-note',
    noteId: 'note-1',
    title: null,
    text: '新'
  }
  const editKept: AiSaveProposal = { ...editMissing, noteId: 'note-2' }
  const note: AiSaveProposal = { kind: 'note', note: { title: 'T', text: '正文', noteId: null } }
  const trashDone: AiSaveProposal = { kind: 'trash-notes', noteIds: ['note-2'] }
  const trashGone: AiSaveProposal = { kind: 'trash-notes', noteIds: ['note-1'] }
  const proposals = [
    addWords,
    deleteExamples,
    removeWords,
    editKept,
    editMissing,
    note,
    trashDone,
    trashGone
  ]
  const saved = savedMessage(
    answer(
      proposals,
      proposals.map(() => 'outcome_unknown'),
      [
        dispatch([wordSave]),
        dispatch([
          { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-1' },
          { kind: 'example-delete', entryId: 'entry-1', exampleId: 'example-2' }
        ]),
        dispatch([{ kind: 'word-remove', entryId: 'entry-1' }]),
        dispatch([
          {
            kind: 'note-operation',
            useCase: 'notes.update',
            requestId: 'request-0004',
            noteId: 'note-2'
          }
        ]),
        dispatch([
          {
            kind: 'note-operation',
            useCase: 'notes.update',
            requestId: 'request-0005',
            noteId: 'note-1'
          }
        ]),
        dispatch([{ kind: 'note-operation', useCase: 'notes.create', requestId: 'request-0006' }]),
        dispatch([{ kind: 'note-trash', noteId: 'note-2', requestId: 'trash-0001' }]),
        dispatch([{ kind: 'note-trash', noteId: 'note-1', requestId: 'trash-0002' }])
      ]
    )
  )!
  const messages: AssistantMessage[] = [
    { id: 'q', role: 'user', content: '帮我整理', purpose: 'chat', state: 'done' },
    { ...saved, contexts: undefined, id: 'a', restored: true }
  ]
  assert.equal(pendingDispatches(messages).length, 8)

  const reconciled = await reconcileDispatches(messages, api)
  assert.deepEqual(reconciled, [
    { messageIndex: 1, proposalIndex: 0, status: 'completed' },
    { messageIndex: 1, proposalIndex: 1, status: 'partially_completed' },
    // Out of the list: the removal took effect.
    { messageIndex: 1, proposalIndex: 2, status: 'completed' },
    // No receipt and the note is still there: never committed.
    { messageIndex: 1, proposalIndex: 3, status: 'failed' },
    // The trash request's own receipt.
    { messageIndex: 1, proposalIndex: 6, status: 'completed' }
  ])
  // Only read calls were made. A missing receipt with the note deleted forever,
  // or for a new note, cannot be decided.
  assert.deepEqual(calls, [
    'words.requestOutcome:request-0001',
    'words.detail:entry-1',
    'words.detail:entry-1',
    'words.detail:entry-1',
    'notes.requestOutcome:notes.update:request-0004',
    'notes.details:note-2',
    'notes.requestOutcome:notes.update:request-0005',
    'notes.details:note-1',
    'notes.requestOutcome:notes.create:request-0006',
    'notes.lifeOutcome:trash-0001',
    'notes.lifeOutcome:trash-0002',
    'notes.details:note-1'
  ])
  const updated = applyReconciled(messages, reconciled)
  assert.deepEqual(updated[1].proposalStatuses, [
    'completed',
    'partially_completed',
    'completed',
    'failed',
    'outcome_unknown',
    'outcome_unknown',
    'completed',
    'outcome_unknown'
  ])
  assert.equal(pendingDispatches(updated).length, 3)

  // The next turn sends the updated receipts to the model.
  const history = chatHistory(updated).turns[1].content
  assert.match(history, /"status":"completed","proposal":\{"kind":"add-words"/)
  assert.match(history, /"status":"partially_completed","proposal":\{"kind":"delete-examples"/)
  assert.match(history, /"status":"failed","proposal":\{"kind":"edit-note","noteId":"note-2"/)
  assert.match(history, /"status":"outcome_unknown","proposal":\{"kind":"trash-notes"/)
  assert.doesNotMatch(history, /dispatched|request-0001|trash-0001/)

  // Another library cannot answer for these writes: nothing is decided.
  libraryId = 'library-2'
  calls.length = 0
  assert.deepEqual(await reconcileDispatches(messages, api), [])
  assert.deepEqual(calls, [])
})
