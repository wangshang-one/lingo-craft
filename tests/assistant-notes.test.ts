import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openEngine } from '../src/main/database/connection'
import { createNoteStore } from '../src/main/database/notes'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import { inspectNoteBody, notePlainText } from '../src/main/modules/notes'
import {
  markdownBlocks,
  noteFragment,
  noteSections
} from '../src/renderer/src/features/assistant/note-markdown'
import type { OperationRequest } from '../src/shared/contracts/operations'
import { createResourceStore } from '../src/main/database/resources'
import { createResourceOperations } from '../src/main/use-cases/resources'

const markdown =
  '# 意思\n\n**吃**东西。\n\n## 用法\n\n- 食べる\n- 食べます\n\n| 词 | 意思 |\n|---|---|\n|パン|面包|\n\n```ja\n食べる\n```'
test('note sections and Markdown preserve headings, lists, tables and code with fresh block IDs', () => {
  assert.equal(noteSections(markdown).length, 2)
  assert.equal(noteSections('第一段\n\n第二段').length, 2)
  const raw = noteFragment({
    text: markdown,
    contexts: [],
    libraryId: randomUUID(),
    append: false,
    sourceLabel: '出处：',
    provenance: 'AI 生成 · model · date',
    newId: randomUUID
  })
  const parsed = inspectNoteBody(raw, defaultNoteBudgets.body)
  assert.equal(parsed.kind, 'editable', JSON.stringify(parsed))
  if (parsed.kind !== 'editable') return
  assert.equal(new Set(parsed.blockIds).size, parsed.blockIds.length)
  for (const type of ['heading', 'bulletList', 'table', 'codeBlock'])
    assert.ok(raw.includes(`"type":"${type}"`))
  assert.ok(notePlainText(raw, defaultNoteBudgets.body)?.includes('パン\t面包'))
  assert.ok(notePlainText(raw, defaultNoteBudgets.body)?.includes('AI 生成'))
  assert.ok(
    !JSON.stringify(
      markdownBlocks('<script>bad()</script>\n\n[文字](https://secret.invalid)')
    ).includes('https:')
  )
})

test('confirmed note creation and append share receipts, reject busy/stale targets and retain original blocks', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-a3-notes-'))
  const engine = await openEngine({
    file: path.join(directory, 'library.sqlite'),
    backupDirectory: path.join(directory, 'backups'),
    deviceId: randomUUID()
  })
  try {
    const ops = createNoteOperations({
      store: createNoteStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      requestBudget: defaultNoteBudgets.request,
      bodyBudget: defaultNoteBudgets.body
    })
    const caller = {
      source: 'ui' as const,
      libraryId: engine.status.libraryId,
      deviceId: engine.status.deviceId
    }
    const body = (text: string, append = false) =>
      noteFragment({
        text,
        contexts: [],
        libraryId: caller.libraryId,
        append,
        sourceLabel: '出处：',
        provenance: 'AI 生成 · test · date'
      })
    const request = (useCase: string, input: OperationRequest['input']): OperationRequest => ({
      contractVersion: 1,
      libraryId: caller.libraryId,
      requestId: randomUUID(),
      useCase,
      useCaseVersion: 1,
      input
    })
    const create = request('notes.create', {
      contractVersion: 1,
      libraryId: caller.libraryId,
      title: '第3课',
      bodyJson: body('原有正文')
    })
    const created = ops.submit(caller, create)
    assert.equal(created.kind, 'committed')
    assert.deepEqual(ops.submit(caller, create), created)
    if (created.kind !== 'committed') return
    const read = ops.read(created.noteId)
    assert.equal(read.kind, 'found')
    if (read.kind !== 'found') return
    const append = request('notes.append', {
      contractVersion: 1,
      libraryId: caller.libraryId,
      noteId: created.noteId,
      expectedRevision: created.revision,
      bodyJson: body(markdown, true)
    })
    const lease = randomUUID()
    ops.editing(lease, created.noteId)
    assert.deepEqual(ops.submit(caller, append), { kind: 'rejected', reason: 'target_editing' })
    ops.editing(lease, null)
    const saved = ops.submit(caller, append)
    assert.equal(saved.kind, 'committed')
    assert.deepEqual(ops.submit(caller, append), saved)
    const current = ops.read(created.noteId)
    assert.equal(current.kind, 'found')
    if (current.kind !== 'found') return
    const original = JSON.parse(read.note.bodyJson).document.content
    assert.deepEqual(
      JSON.parse(current.note.bodyJson).document.content.slice(0, original.length),
      original
    )
    const stale = { ...append, requestId: randomUUID() }
    const conflict = ops.submit(caller, stale)
    assert.equal(conflict.kind, 'not_committed')
    if (conflict.kind === 'not_committed') assert.equal(conflict.reason, 'revision_conflict')
    assert.deepEqual(ops.submit(caller, stale), conflict)
    assert.equal(ops.list('第3').kind, 'found')
    const none = ops.list('不存在')
    assert.ok(none.kind === 'found' && !none.notes.length)
    assert.equal(
      Array.from(notePlainText(body('字'.repeat(9000)), defaultNoteBudgets.body)!).length,
      8000
    )
    const atomic = request('notes.append', {
      contractVersion: 1,
      libraryId: caller.libraryId,
      noteId: created.noteId,
      expectedRevision: current.note.revision,
      bodyJson: body('失败后重试', true)
    })
    engine.transaction((db) =>
      db.exec(
        "CREATE TRIGGER fail_a3_revision BEFORE INSERT ON note_revisions BEGIN SELECT RAISE(ABORT, 'test failure'); END"
      )
    )
    assert.equal(ops.submit(caller, atomic).kind, 'unresolved')
    assert.equal(ops.reconcile(caller, atomic).kind, 'not_found')
    assert.deepEqual(ops.read(created.noteId), current)
    engine.transaction((db) => db.exec('DROP TRIGGER fail_a3_revision'))
    assert.equal(ops.submit(caller, atomic).kind, 'committed')
  } finally {
    await engine.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('PDF source references validate the registered carrier and preserve the original quote and location', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-a3-source-'))
  const engine = await openEngine({
    file: path.join(directory, 'library.sqlite'),
    backupDirectory: path.join(directory, 'backups'),
    deviceId: randomUUID()
  })
  try {
    const resources = createResourceOperations({
      store: createResourceStore(engine),
      newId: randomUUID,
      now: () => new Date()
    })
    const registered = resources.register(engine.status.deviceId, [
      { relativePath: '第3课.pdf', name: '第3课.pdf', kind: 'pdf', size: 1200 }
    ])
    assert.equal(registered.kind, 'registered')
    if (registered.kind !== 'registered') return
    const asset = registered.registered[0]
    const bodyJson = noteFragment({
      text: '## 解释\n\n吃。',
      contexts: [
        {
          id: 'c',
          kind: 'selection',
          text: '食べる',
          sourceName: '第3课.pdf',
          page: 3,
          source: { resourceId: asset.resourceId, assetId: asset.assetId, assetSize: 1200 },
          anchor: { kind: 'pdf-text', page: 3, text: '食べる', rects: [[0.1, 0.2, 0.3, 0.1]] }
        }
      ],
      libraryId: engine.status.libraryId,
      append: false,
      sourceLabel: '出处：',
      provenance: 'AI 生成 · model · date'
    })
    const ops = createNoteOperations({
      store: createNoteStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      requestBudget: defaultNoteBudgets.request,
      bodyBudget: defaultNoteBudgets.body
    })
    const caller = {
      source: 'ui' as const,
      libraryId: engine.status.libraryId,
      deviceId: engine.status.deviceId
    }
    const request = (json: string): OperationRequest => ({
      contractVersion: 1,
      libraryId: caller.libraryId,
      requestId: randomUUID(),
      useCase: 'notes.create',
      useCaseVersion: 1,
      input: { contractVersion: 1, libraryId: caller.libraryId, title: '出处', bodyJson: json }
    })
    assert.equal(ops.submit(caller, request(bodyJson)).kind, 'committed')
    const bad = ops.submit(caller, request(bodyJson.replace('size:1200', 'size:1201')))
    assert.ok(bad.kind === 'not_committed' && bad.reason === 'reference_target_missing')
    assert.ok(!notePlainText(bodyJson, defaultNoteBudgets.body)?.includes(asset.assetId))
    engine.transaction((db) =>
      assert.equal(db.prepare('SELECT count(*) AS n FROM note_references').get()?.n, 1)
    )
  } finally {
    await engine.close()
    await rm(directory, { recursive: true, force: true })
  }
})
