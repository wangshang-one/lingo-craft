import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  inspectNoteBody,
  copyNoteBody,
  prepareCreateNote,
  prepareUpdateNote
} from '../src/main/modules/notes'
import {
  emptyNoteBody,
  fullNoteBody,
  noteBodyJson,
  noteBudget,
  noteParagraph
} from './note-fixtures'
import type { NoteRecord } from '../src/shared/contracts/notes'

const inspect = (body: unknown) => inspectNoteBody(noteBodyJson(body), noteBudget)
const create = (body = fullNoteBody()) =>
  prepareCreateNote(
    { contractVersion: 1, libraryId: 'library-a', title: '独立笔记', bodyJson: noteBodyJson(body) },
    noteBudget
  )
const current = (body = fullNoteBody()): NoteRecord => ({
  libraryId: 'library-a',
  noteId: 'note-a',
  revision: 'note-r7',
  titleRevision: 'title-r3',
  bodyRevision: 'body-r5',
  title: '当前标题',
  bodyJson: noteBodyJson(body)
})
const update = (changes: unknown, record = current()) =>
  prepareUpdateNote(
    record,
    { contractVersion: 1, libraryId: 'library-a', noteId: 'note-a', changes },
    noteBudget
  )
const failure = (body: unknown, code: string) => {
  const result = inspect(body)
  assert.notEqual(result.kind, 'editable')
  if (result.kind !== 'editable') assert.equal(result.issue.code, code)
}

test('full note body validates all planned structures and retains immutable original JSON', () => {
  const raw = JSON.stringify(fullNoteBody(), null, 2),
    result = inspectNoteBody(raw, noteBudget)
  assert.equal(result.kind, 'editable')
  if (result.kind !== 'editable') return
  assert.equal(result.raw, raw)
  assert.equal(result.references.length, 12)
  assert.equal(new Set(result.blockIds).size, result.blockIds.length)
  assert.equal(Object.isFrozen(result.body.document.content), true)
  assert.equal(Object.isFrozen(result.references[0].reference), true)
  assert.equal(result.body.document.content[1].type, 'paragraph')
  assert.equal(inspect(emptyNoteBody()).kind, 'editable')
})

test('unknown versions, nodes, properties, marks and reference formats preserve raw content read-only', () => {
  const bodies: any[] = []
  bodies.push({ schemaVersion: 23 })
  const version = fullNoteBody()
  version.schemaVersion = 22
  bodies.push(version)
  const node = fullNoteBody()
  node.document.content.push({ type: 'future-widget', attrs: { secret: 'do not drop' } })
  bodies.push(node)
  const attr = fullNoteBody()
  attr.document.content[0].attrs.futureColor = 'purple'
  bodies.push(attr)
  const mark = fullNoteBody()
  mark.document.content[1].content[0].marks.push({ type: 'future-mark', attrs: { extra: '保留' } })
  bodies.push(mark)
  const locator = fullNoteBody()
  locator.document.content[1].content[5].attrs.source.locator = {
    kind: 'future-locator',
    data: [1, 2]
  }
  bodies.push(locator)
  for (const body of bodies) {
    const raw = JSON.stringify(body, null, 2),
      result = inspectNoteBody(raw, noteBudget)
    assert.equal(result.kind, 'read_only')
    assert.equal(result.raw, raw)
  }
})

test('malformed JSON and duplicate escaped property names cannot silently discard content', () => {
  for (const raw of [
    '{',
    '{"schemaVersion":1,"schemaVersion":1,"document":{}}',
    '{"schemaVersion":1,"schemaVersi\\u006fn":1,"document":{}}'
  ]) {
    const result = inspectNoteBody(raw, noteBudget)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.raw, raw)
  }
  const raw = '{"schemaVersion":1,"document":{"type":"doc","content":[]}}'
  assert.equal(inspectNoteBody(raw, noteBudget).kind, 'editable')
})

test('duplicate block/reference identities and illegal node placement are rejected', () => {
  const duplicate = fullNoteBody()
  duplicate.document.content.push(noteParagraph('heading-1'))
  failure(duplicate, 'duplicate_block_id')
  const ref = fullNoteBody()
  ref.document.content[1].content[5].attrs.refId = 'object-current'
  failure(ref, 'duplicate_reference_id')
  const nesting = fullNoteBody()
  nesting.document.content[0].content.push(noteParagraph('nested-block'))
  failure(nesting, 'block_in_inline_content')
  const empty = fullNoteBody()
  empty.document.content[0].content[0].text = ''
  failure(empty, 'expected_string')
  const list = fullNoteBody()
  list.document.content[3].content[0].content[0] = {
    type: 'horizontalRule',
    attrs: { blockId: 'not-a-paragraph' }
  }
  failure(list, 'list_item_requires_paragraph')
})

test('merged table grids reject holes, overflow, overlapping spans and invalid column widths', () => {
  assert.equal(inspect(fullNoteBody()).kind, 'editable')
  const ragged = fullNoteBody()
  ragged.document.content[6].content[2].content.pop()
  failure(ragged, 'ragged_table')
  const overflow = fullNoteBody()
  overflow.document.content[6].content[1].content[0].attrs.rowspan = 3
  failure(overflow, 'table_span_out_of_bounds')
  const widths = fullNoteBody()
  widths.document.content[6].content[0].content[0].attrs.colwidth = [100]
  failure(widths, 'invalid_column_widths')
  const overlap = fullNoteBody()
  const rows = overlap.document.content[6].content
  rows[0].content[0].attrs.rowspan = 2
  failure(overlap, 'table_span_out_of_bounds')
  const zero = fullNoteBody()
  zero.document.content[6].content[0].content[0].attrs.colspan = 0
  failure(zero, 'invalid_integer')
  const gridCell = (id: string, colspan = 1, rowspan = 1) => ({
    type: 'tableCell',
    attrs: { blockId: id, colspan, rowspan, colwidth: null },
    content: [noteParagraph(`${id}-p`)]
  })
  const crossing = emptyNoteBody()
  crossing.document.content = [
    {
      type: 'table',
      attrs: { blockId: 't' },
      content: [
        {
          type: 'tableRow',
          attrs: { blockId: 'r1' },
          content: [gridCell('a'), gridCell('b', 1, 2), gridCell('c')]
        },
        { type: 'tableRow', attrs: { blockId: 'r2' }, content: [gridCell('d', 2), gridCell('e')] }
      ]
    }
  ]
  failure(crossing, 'overlapping_table_cells')
  const conflicting = fullNoteBody()
  conflicting.document.content[6].content[1].content[0].attrs.colwidth = [300]
  failure(conflicting, 'conflicting_column_widths')
})

test('text runs, mark sets and partially known column widths normalize without changing source text', () => {
  const value = fullNoteBody()
  value.document.content[0].content = [
    { type: 'text', text: 'A', marks: [] },
    { type: 'text', text: '😀' }
  ]
  const result = inspect(value)
  assert.equal(result.kind, 'editable')
  if (result.kind !== 'editable') return
  const heading = result.body.document.content[0]
  assert.ok(heading.type === 'heading')
  assert.deepEqual(heading.content, [{ type: 'text', text: 'A😀' }])
  const table = result.body.document.content[6]
  assert.ok(table.type === 'table')
  assert.deepEqual(table.content[1].content[1].attrs.colwidth, [120, 0])
  assert.equal(
    value.document.content[6].content[1].content[1].attrs.colwidth,
    null,
    'Original raw input was mutated'
  )
})

test('fixed evidence geometry, target kinds and media ranges are structurally checked', () => {
  const pdf = fullNoteBody()
  pdf.document.content[1].content[5].attrs.source.locator.rectangles[0].width = 2
  failure(pdf, 'rectangle_out_of_bounds')
  const audio = fullNoteBody()
  audio.document.content[1].content[6].attrs.source.locator.endMs = 100
  failure(audio, 'invalid_integer')
  const target = fullNoteBody()
  target.document.content[1].content[5].attrs.source.target.mode = 'current'
  delete target.document.content[1].content[5].attrs.source.target.revision
  failure(target, 'source_requires_fixed_revision')
  const mismatch = fullNoteBody()
  mismatch.document.content[1].content[9].attrs.source.target.objectType = 'resource'
  failure(mismatch, 'source_target_mismatch')
  const doubleLocator = fullNoteBody()
  doubleLocator.document.content[1].content[9].attrs.source.target.blockId = 'different-block'
  failure(doubleLocator, 'source_target_has_block_link')
  const image = fullNoteBody()
  image.document.content[1].content[10].attrs.source.locator.rectangle.width = 800
  failure(image, 'rectangle_out_of_bounds')
})

test('managed media cannot store filesystem paths; dangerous external links and mark combinations are rejected', () => {
  const path = fullNoteBody()
  path.document.content[7].attrs.path = 'C:/users/private.png'
  const result = inspect(path)
  assert.equal(result.kind, 'read_only')
  const script = fullNoteBody()
  script.document.content[1].content[0].marks.find((m: any) => m.type === 'link').attrs.href =
    'javascript:alert(1)'
  failure(script, 'unsupported_link_scheme')
  const code = fullNoteBody()
  code.document.content[1].content[2].marks.push({ type: 'bold' })
  failure(code, 'code_mark_combination')
  const currentRef = fullNoteBody()
  currentRef.document.content[1].content[3].attrs.target.revision = 'unexpected'
  failure(currentRef, 'current_reference_has_revision')
})

test('note budgets bound depth, text, nodes and table width before editing', () => {
  const raw = noteBodyJson(fullNoteBody())
  for (const delta of [
    { maxCodeUnits: 10 },
    { maxDepth: 2 },
    { maxNodes: 2 },
    { maxTableColumns: 2 },
    { maxDepth: 1000 }
  ])
    assert.equal(inspectNoteBody(raw, { ...noteBudget, ...delta }).kind, 'invalid')
})

test('independent note creation prepares a complete payload without assigning persisted IDs', () => {
  const result = create()
  assert.equal(result.kind, 'prepared')
  if (result.kind !== 'prepared') return
  assert.equal(result.candidate.noteId, undefined)
  assert.deepEqual(result.candidate.expected, {})
  assert.equal(result.candidate.references.added.length, 12)
  assert.equal(Object.isFrozen(result.candidate), true)
  assert.equal(create(emptyNoteBody()).kind, 'prepared')
  assert.equal(
    prepareCreateNote(
      {
        contractVersion: 1,
        libraryId: 'library-a',
        title: '',
        bodyJson: noteBodyJson(emptyNoteBody())
      },
      noteBudget
    ).kind,
    'prepared'
  )
  assert.equal(
    prepareCreateNote(
      {
        contractVersion: 1,
        libraryId: 'library-a',
        title: '',
        bodyJson: noteBodyJson(emptyNoteBody()),
        noteId: 'client-assigned'
      },
      noteBudget
    ).kind,
    'rejected'
  )
})

test('title and body updates compare only their own versions and preserve untouched fields', () => {
  const body = fullNoteBody()
  body.document.content.push(noteParagraph('new-p', '继续输入'))
  const result = update({ body: { expectedRevision: 'body-r5', json: noteBodyJson(body) } })
  assert.equal(result.kind, 'prepared')
  if (result.kind !== 'prepared') return
  assert.equal(
    Object.hasOwn(result.candidate, 'title'),
    false,
    'A body-only write must not carry a stale title'
  )
  assert.deepEqual(result.candidate.expected, { bodyRevision: 'body-r5' })
  assert.deepEqual(result.candidate.changed, ['body'])
  const record = current()
  const renamed = { ...record, revision: 'note-r8', titleRevision: 'title-r4', title: '外部重命名' }
  const after = update({ body: { expectedRevision: 'body-r5', json: noteBodyJson(body) } }, renamed)
  assert.equal(after.kind, 'prepared')
  if (after.kind === 'prepared') assert.equal(Object.hasOwn(after.candidate, 'title'), false)
  const conflict = update({
    title: { expectedRevision: 'title-r2', value: '新标题' },
    body: { expectedRevision: 'body-r4', json: noteBodyJson(body) }
  })
  assert.equal(conflict.kind, 'conflict')
  if (conflict.kind === 'conflict')
    assert.deepEqual(
      conflict.conflicts.map((c) => c.part),
      ['title', 'body']
    )
  assert.equal(record.bodyJson, current().bodyJson)
})

test('metadata-only edits preserve future body bytes; ordinary edits cannot overwrite unknown content', () => {
  const future = fullNoteBody()
  future.schemaVersion = 100
  const record = { ...current(), bodyJson: JSON.stringify(future, null, 2) }
  const result = update({ title: { expectedRevision: 'title-r3', value: '新标题' } }, record)
  assert.equal(result.kind, 'prepared')
  if (result.kind === 'prepared') assert.equal(Object.hasOwn(result.candidate, 'bodyJson'), false)
  assert.equal(record.bodyJson, JSON.stringify(future, null, 2))
  const body = update(
    { body: { expectedRevision: 'body-r5', json: noteBodyJson(emptyNoteBody()) } },
    record
  )
  assert.equal(body.kind, 'rejected')
  if (body.kind === 'rejected') assert.equal(body.code, 'unsupported_schema')
})

test('reference changes distinguish a retained missing source from new or retargeted occurrences', () => {
  const value = fullNoteBody()
  const p = value.document.content[1]
  p.content[5].attrs.label = '只改显示标签'
  p.content[3].attrs.target.objectId = 'new-target'
  const copy = JSON.parse(JSON.stringify(p.content[4]))
  copy.attrs.refId = 'copied-reference'
  p.content.push(copy)
  const result = update({ body: { expectedRevision: 'body-r5', json: noteBodyJson(value) } })
  assert.equal(result.kind, 'prepared')
  if (result.kind !== 'prepared') return
  assert.equal(result.candidate.references.retained.length, 11)
  assert.equal(result.candidate.references.added.length, 2)
  assert.equal(result.candidate.references.removed.length, 1)
  // These are final-validation requirements, not fabricated IO availability.
  const moved = fullNoteBody()
  moved.document.content.reverse()
  const movement = update({ body: { expectedRevision: 'body-r5', json: noteBodyJson(moved) } })
  assert.equal(movement.kind, 'prepared')
  if (movement.kind === 'prepared') assert.equal(movement.candidate.references.retained.length, 12)
})

test('cross-library object, source and asset links cannot enter a new or changed body', () => {
  for (const change of [
    (v: any) => {
      v.document.content[1].content[3].attrs.target.libraryId = 'other'
    },
    (v: any) => {
      v.document.content[1].content[5].attrs.source.target.libraryId = 'other'
    },
    (v: any) => {
      v.document.content[7].attrs.asset.libraryId = 'other'
    }
  ]) {
    const value = fullNoteBody()
    change(value)
    const result = create(value)
    assert.equal(result.kind, 'rejected')
    if (result.kind === 'rejected') assert.equal(result.code, 'cross_library_reference')
  }
})

test('copying allocates all new block/reference IDs while retaining original fixed source targets', () => {
  const raw = noteBodyJson(fullNoteBody())
  let counter = 0
  const copied = copyNoteBody(raw, (kind) => `${kind}-copy-${++counter}`, ['reserved'], noteBudget)
  assert.equal(copied.kind, 'copied')
  if (copied.kind !== 'copied') return
  const before = inspectNoteBody(raw, noteBudget),
    after = inspectNoteBody(copied.bodyJson, noteBudget)
  assert.equal(after.kind, 'editable')
  if (before.kind !== 'editable' || after.kind !== 'editable') return
  assert.equal(
    after.blockIds.some((id) => before.blockIds.includes(id)),
    false
  )
  assert.equal(Object.keys(copied.blockIds).length, before.blockIds.length)
  assert.equal(Object.keys(copied.referenceIds).length, 8)
  const evidence = after.references.find(
    (use) => use.usage === 'source' && use.reference.locator.kind === 'note-block'
  )
  assert.ok(
    evidence && evidence.usage === 'source' && evidence.reference.locator.kind === 'note-block'
  )
  assert.equal(evidence.reference.locator.blockId, 'original-block')
  assert.equal(copyNoteBody(raw, () => 'reserved', ['reserved'], noteBudget).kind, 'rejected')
  assert.equal(copyNoteBody(raw, () => 'same', [], noteBudget).kind, 'rejected')
})

test('runtime command boundaries reject unknown fields, empty changes, spoofed identities and accessors', () => {
  assert.equal(update({}).kind, 'rejected')
  assert.equal(update({ title: null }).kind, 'rejected')
  assert.equal(
    update({ body: { expectedRevision: 'body-r5', json: '{}', extra: true } }).kind,
    'rejected'
  )
  assert.equal(
    prepareUpdateNote(
      current(),
      {
        contractVersion: 1,
        libraryId: 'other',
        noteId: 'note-a',
        changes: { title: { expectedRevision: 'title-r3', value: 'x' } }
      },
      noteBudget
    ).kind,
    'rejected'
  )
  let invoked = false
  const malicious = {
    contractVersion: 1,
    libraryId: 'library-a',
    get title() {
      invoked = true
      return 'x'
    },
    bodyJson: '{}'
  }
  assert.equal(prepareCreateNote(malicious, noteBudget).kind, 'rejected')
  assert.equal(invoked, false)
})
