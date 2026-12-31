import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openEngine } from '../src/main/database/connection'
import { createNoteStore } from '../src/main/database/notes'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import {
  NoteSession,
  EMPTY_BODY_JSON,
  type NoteDraft
} from '../src/renderer/src/features/notes/session'
import type { NoteRecord, NoteReconcileResult, NoteSaveResult } from '../src/shared/contracts/notes'
import type { OperationRequest } from '../src/shared/contracts/operations'

// M3: the page's save controller (version g, then g+1; first-save identity handoff).
type Call = { kind: 'save' | 'reconcile'; request: OperationRequest; settle(value: unknown): void }

function fakeApi() {
  const calls: Call[] = []
  const call = (kind: Call['kind']) => (request: OperationRequest) =>
    new Promise<never>((resolve, reject) =>
      calls.push({
        kind,
        request,
        settle: (value) => (value instanceof Error ? reject(value) : resolve(value as never))
      })
    )
  return {
    calls,
    api: {
      save: call('save') as (r: OperationRequest) => Promise<NoteSaveResult>,
      reconcile: call('reconcile') as (r: OperationRequest) => Promise<NoteReconcileResult>
    }
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))
let counter = 0
const ids = () => `req-${++counter}`
const body = (text: string) =>
  JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text }] }]
    }
  })
const committed = (request: OperationRequest, noteId: string, revision: string) => ({
  kind: 'committed',
  requestId: request.requestId,
  noteId,
  revision,
  titleRevision: revision,
  bodyRevision: revision,
  changeCursor: 1
})

test('a new note is only created after an edit, then saved', async () => {
  const { api, calls } = fakeApi()
  const session = new NoteSession(api, 'lib', null, ids)
  await session.flush()
  assert.equal(calls.length, 0, 'opening a new note saves nothing')
  assert.equal(session.snapshot().state, 'saved')
  session.update({ title: '第一课', bodyJson: EMPTY_BODY_JSON })
  assert.equal(session.snapshot().state, 'unsaved')
  const done = session.flush()
  await tick()
  assert.equal(calls[0].request.useCase, 'notes.create')
  assert.equal(session.snapshot().state, 'saving')
  calls[0].settle(committed(calls[0].request, 'n1', 'r1'))
  await done
  assert.deepEqual(session.snapshot(), { noteId: 'n1', state: 'saved' })
})

test('edits made while saving are saved next, based on the version just committed', async () => {
  const { api, calls } = fakeApi()
  const committedIds: string[] = []
  const session = new NoteSession(api, 'lib', null, ids, (id) => committedIds.push(id))
  session.update({ title: 'g', bodyJson: body('第一版') })
  const first = session.flush()
  await tick()
  session.update({ title: 'g', bodyJson: body('第二版') })
  const second = session.flush()
  calls[0].settle(committed(calls[0].request, 'n1', 'r1'))
  await tick()
  assert.equal(calls.length, 2)
  const update = calls[1].request
  assert.equal(update.useCase, 'notes.update')
  assert.deepEqual(update.input, {
    contractVersion: 1,
    libraryId: 'lib',
    noteId: 'n1',
    changes: { body: { expectedRevision: 'r1', json: body('第二版') } }
  })
  calls[1].settle({ ...committed(update, 'n1', 'r2'), titleRevision: 'r1' })
  await Promise.all([first, second])
  assert.equal(session.snapshot().state, 'saved')
  assert.deepEqual(committedIds, ['n1', 'n1'])
})

test('an unknown first save is checked and resent with the same request, never duplicated', async () => {
  const { api, calls } = fakeApi()
  const session = new NoteSession(api, 'lib', null, ids)
  session.update({ title: '标题', bodyJson: body('a') })
  let run = session.flush()
  await tick()
  const create = calls[0].request
  calls[0].settle({ kind: 'unresolved', reason: 'database_stopped' })
  await run
  assert.deepEqual(session.snapshot(), {
    noteId: null,
    state: 'failed',
    reason: 'database_stopped'
  })
  // The user keeps typing; the next save first checks the original request.
  session.update({ title: '标题', bodyJson: body('ab') })
  run = session.flush()
  await tick()
  assert.equal(calls[1].kind, 'reconcile')
  assert.equal(calls[1].request, create)
  calls[1].settle({ kind: 'not_found', requestId: create.requestId })
  await tick()
  assert.equal(calls[2].kind, 'save')
  assert.equal(calls[2].request, create, 'the very same create request is resent')
  calls[2].settle(committed(create, 'n1', 'r1'))
  await tick()
  assert.equal(calls[3].request.useCase, 'notes.update')
  calls[3].settle({ ...committed(calls[3].request, 'n1', 'r2'), titleRevision: 'r1' })
  await run
  // Two sends and one check of the create, all with one request id: at most one note.
  const creates = calls.filter((c) => c.request.useCase === 'notes.create')
  assert.deepEqual(
    creates.map((c) => c.kind),
    ['save', 'reconcile', 'save']
  )
  assert.equal(new Set(creates.map((c) => c.request.requestId)).size, 1)
  assert.equal(session.snapshot().state, 'saved')
})

test('a bridge failure counts as unknown; retry finds the earlier commit', async () => {
  const { api, calls } = fakeApi()
  const session = new NoteSession(api, 'lib', null, ids)
  session.update({ title: 'x', bodyJson: body('x') })
  let run = session.flush()
  await tick()
  calls[0].settle(new Error('IPC channel closed'))
  await run
  assert.equal(session.snapshot().state, 'failed')
  run = session.retry()
  await tick()
  assert.equal(calls[1].kind, 'reconcile')
  calls[1].settle(committed(calls[0].request, 'n1', 'r1'))
  await run
  assert.deepEqual(session.snapshot(), { noteId: 'n1', state: 'saved' })
  assert.equal(calls.length, 2)
})

test('a conflict stops saving and keeps the draft; other refusals report their reason', async () => {
  const initial: NoteRecord = {
    libraryId: 'lib',
    noteId: 'n1',
    revision: 'r1',
    titleRevision: 't1',
    bodyRevision: 'b1',
    title: '旧标题',
    bodyJson: body('正文')
  }
  const { api, calls } = fakeApi()
  const session = new NoteSession(api, 'lib', initial, ids)
  session.update({ title: '新标题', bodyJson: initial.bodyJson })
  let run = session.flush()
  await tick()
  assert.deepEqual(calls[0].request.input, {
    contractVersion: 1,
    libraryId: 'lib',
    noteId: 'n1',
    changes: { title: { expectedRevision: 't1', value: '新标题' } }
  })
  calls[0].settle({ kind: 'not_committed', requestId: 'x', reason: 'revision_conflict' })
  await run
  assert.equal(session.snapshot().state, 'conflict')
  assert.equal(session.current().title, '新标题')
  session.update({ title: '新标题！', bodyJson: initial.bodyJson })
  await session.flush()
  assert.equal(calls.length, 1, 'no further saves after a conflict')

  const other = fakeApi()
  const second = new NoteSession(other.api, 'lib', initial, ids)
  second.update({ title: '新', bodyJson: initial.bodyJson })
  run = second.flush()
  await tick()
  other.calls[0].settle({ kind: 'not_committed', requestId: 'y', reason: 'size_limit' })
  await run
  assert.deepEqual(second.snapshot(), { noteId: 'n1', state: 'failed', reason: 'size_limit' })
  // Undoing back to the saved text needs no request.
  second.update({ title: initial.title, bodyJson: initial.bodyJson })
  run = second.retry()
  await run
  assert.equal(other.calls.length, 1)
  assert.equal(second.snapshot().state, 'saved')
})

// One folder (0136), decision 11: the title and the text are saved each for itself. The reply to a
// save names the present revision of the other part too, also one that nobody has seen here. The
// real use case answers, on a real database, so that the revisions are those which it gives.
async function withNote(
  run: (note: {
    session: NoteSession
    // Another computer changes one part.
    elsewhere(part: 'title' | 'body', written: string): void
    stored(): NoteRecord
  }) => Promise<void>
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-session-'))
  const deviceId = '00000000-0000-4000-8000-0000000000aa'
  const engine = await openEngine({
    file: path.join(directory, 'library.sqlite'),
    deviceId,
    backupDirectory: path.join(directory, 'backups')
  })
  try {
    const { libraryId } = engine.status
    const ops = createNoteOperations({
      store: createNoteStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      requestBudget: defaultNoteBudgets.request,
      bodyBudget: defaultNoteBudgets.body
    })
    const caller = { source: 'ui', libraryId, deviceId } as const
    const base = () =>
      ({ contractVersion: 1, libraryId, requestId: randomUUID(), useCaseVersion: 1 }) as const
    const made = ops.submit(caller, {
      ...base(),
      useCase: 'notes.create',
      input: { contractVersion: 1, libraryId, title: '标题', bodyJson: body('正文') }
    })
    assert.ok(made.kind === 'committed')
    const { noteId } = made
    const stored = () => {
      const found = ops.read(noteId)
      assert.ok(found.kind === 'found')
      return found.note
    }
    const api = {
      save: async (request: OperationRequest) => ops.submit(caller, request),
      reconcile: async (request: OperationRequest) => ops.reconcile(caller, request)
    }
    await run({
      session: new NoteSession(api, libraryId, stored(), randomUUID),
      stored,
      elsewhere(part, written) {
        const now = stored()
        const changes =
          part === 'title'
            ? { title: { expectedRevision: now.titleRevision, value: written } }
            : { body: { expectedRevision: now.bodyRevision, json: body(written) } }
        const { kind } = ops.submit(caller, {
          ...base(),
          useCase: 'notes.update',
          input: { contractVersion: 1, libraryId, noteId, changes }
        })
        assert.equal(kind, 'committed')
      }
    })
  } finally {
    engine.close()
    await rm(directory, { recursive: true, force: true })
  }
}
for (const [part, other] of [
  ['title', 'body'],
  ['body', 'title']
] as const) {
  // What the user writes: first into one part, then into the other one.
  const first = part === 'title' ? { title: '乙的标题' } : { bodyJson: body('乙的正文') }
  const second = part === 'title' ? { bodyJson: body('乙的正文') } : { title: '乙的标题' }
  const write = async (session: NoteSession, change: Partial<NoteDraft>) => {
    session.update({ ...session.current(), ...change })
    await session.flush()
  }
  test(`the ${part} saved over an unseen change of the ${other}, then the ${other} edited: neither is lost`, () =>
    withNote(async ({ session, elsewhere, stored }) => {
      elsewhere(other, '甲写的')
      await write(session, first)
      await write(session, second)
      const now = stored()
      const foreign = other === 'title' ? now.title : now.bodyJson
      assert.ok(foreign.includes('甲写的'), `the ${other} of the other computer is covered`)
      assert.deepEqual(session.current(), { ...first, ...second }, 'what was typed is kept')
      assert.equal(session.snapshot().state, 'conflict', 'and it is told')
    }))
  test(`the ${part} saved, then the ${other} edited, with no change from elsewhere: both are saved`, () =>
    withNote(async ({ session, stored }) => {
      await write(session, first)
      await write(session, second)
      await write(session, { title: '再改标题', bodyJson: body('再改正文') })
      assert.equal(session.snapshot().state, 'saved')
      const { title, bodyJson } = stored()
      assert.deepEqual({ title, bodyJson }, session.current())
    }))
}
