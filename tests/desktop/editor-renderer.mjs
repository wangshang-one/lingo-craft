// Real Chromium document-model experiment, not a shipped note editor or schema.
import { Editor, Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { UniqueID } from '@tiptap/extension-unique-id'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import { CellSelection } from '@tiptap/pm/tables'
import { verifyNoteBodyDomain } from './note-body-probe.mjs'

const report = { checks: [], observations: {}, nodeExposed: typeof window.require !== 'undefined' }
const equal = (actual, expected, message = 'Values differ') => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
}
const ok = (condition, message) => {
  if (!condition) throw new Error(message)
}
const clone = (value) => JSON.parse(JSON.stringify(value))
const throws = (action, pattern) => {
  try {
    action()
  } catch (error) {
    ok(pattern.test(error.message), error.message)
    return
  }
  throw new Error('Expected rejection')
}
const paragraph = (text, blockId) => ({
  type: 'paragraph',
  attrs: { blockId },
  content: text ? [{ type: 'text', text }] : []
})
const documentOf = (...content) => ({ type: 'doc', content })
const blockTypes = [
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'managedMedia'
]
const referenceAttributes = (names, numeric = []) =>
  Object.fromEntries(
    names.map((key) => [
      key,
      {
        default: null,
        parseHTML: (element) => {
          const value = element.getAttribute(`data-probe-${key.toLowerCase()}`)
          return value !== null && numeric.includes(key) ? Number(value) : value
        },
        renderHTML: (attributes) =>
          attributes[key] === null
            ? {}
            : { [`data-probe-${key.toLowerCase()}`]: String(attributes[key]) }
      }
    ])
  )
const ObjectLink = Node.create({
  name: 'objectLink',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () =>
    referenceAttributes(['libraryId', 'targetType', 'targetId', 'revision', 'label'], ['revision']),
  parseHTML: () => [{ tag: 'span[data-probe-object]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'span',
    { ...HTMLAttributes, 'data-probe-object': '' },
    node.attrs.label || '对象链接'
  ],
  renderMarkdown: (node) =>
    `[${node.attrs.label}](objects/${node.attrs.targetType}/${node.attrs.targetId}?revision=${node.attrs.revision})`
})
const SourceReference = Node.create({
  name: 'sourceReference',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () =>
    referenceAttributes(
      ['resourceId', 'revision', 'pageIndex', 'label'],
      ['revision', 'pageIndex']
    ),
  parseHTML: () => [{ tag: 'span[data-probe-source]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'span',
    { ...HTMLAttributes, 'data-probe-source': '' },
    node.attrs.label || '来源'
  ],
  renderMarkdown: (node) =>
    `[${node.attrs.label}](sources/${node.attrs.resourceId}?revision=${node.attrs.revision}&pageIndex=${node.attrs.pageIndex})`
})
const ManagedMedia = Node.create({
  name: 'managedMedia',
  group: 'block',
  atom: true,
  addAttributes: () => referenceAttributes(['assetId', 'revision', 'alt'], ['revision']),
  parseHTML: () => [{ tag: 'figure[data-probe-media]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'figure',
    { ...HTMLAttributes, 'data-probe-media': '' },
    node.attrs.alt || '媒体'
  ],
  renderMarkdown: (node) =>
    `![${node.attrs.alt}](assets/${node.attrs.assetId}?revision=${node.attrs.revision})`
})
function extensions() {
  return [
    StarterKit.configure({ link: false, trailingNode: false }),
    TableKit,
    ObjectLink,
    SourceReference,
    ManagedMedia,
    UniqueID.configure({ attributeName: 'blockId', types: blockTypes }),
    Markdown
  ]
}
const editors = new Set()
async function create(content, extra = {}) {
  const element = document.createElement('div')
  document.body.append(element)
  let editor
  await new Promise((resolve) => {
    editor = new Editor({ element, extensions: extensions(), content, ...extra, onCreate: resolve })
  })
  editors.add(editor)
  return editor
}
function ids(editor) {
  const values = []
  editor.state.doc.descendants((node) => {
    if (blockTypes.includes(node.type.name)) values.push(node.attrs.blockId)
  })
  ok(
    values.every((id) => typeof id === 'string' && id.length > 0),
    'Every referenceable block needs an ID'
  )
  equal(new Set(values).size, values.length, 'Duplicate block IDs')
  return values
}
// Candidate service preflight. Unknown fields must be rejected before entering
// the editor: ProseMirror validates structure but does not preserve arbitrary attrs.
function validateEnvelope(envelope, schema) {
  if (envelope.schemaVersion !== 1) throw new Error('unsupported-schema-version')
  const seenIds = new Set()
  const visit = (node) => {
    const spec = schema.nodes[node.type]
    if (!spec) throw new Error('unknown-node')
    for (const key of Object.keys(node.attrs || {}))
      if (!(key in spec.attrs)) throw new Error('unknown-node-attribute')
    if (blockTypes.includes(node.type)) {
      const id = node.attrs?.blockId
      if (typeof id !== 'string' || !id) throw new Error('missing-block-id')
      if (seenIds.has(id)) throw new Error('duplicate-block-id')
      seenIds.add(id)
    }
    for (const mark of node.marks || []) {
      const markSpec = schema.marks[mark.type]
      if (!markSpec) throw new Error('unknown-mark')
      for (const key of Object.keys(mark.attrs || {}))
        if (!(key in markSpec.attrs)) throw new Error('unknown-mark-attribute')
    }
    if (node.type === 'managedMedia') {
      const { assetId, revision } = node.attrs
      if (assetId !== 'asset-1' || revision !== 2) throw new Error('unavailable-asset-version')
    }
    if (node.type === 'objectLink') {
      const { libraryId, targetType, targetId, revision } = node.attrs
      if (
        libraryId !== 'library-1' ||
        targetType !== 'entry' ||
        targetId !== 'entry-1' ||
        revision !== 3
      )
        throw new Error('invalid-object-reference')
    }
    for (const child of node.content || []) visit(child)
  }
  visit(envelope.body)
  schema.nodeFromJSON(envelope.body).check()
}
function exportReadable(editor) {
  const losses = new Set(['stable-block-ids', 'version-envelope'])
  editor.state.doc.descendants((node) => {
    if (['objectLink', 'sourceReference', 'managedMedia'].includes(node.type.name))
      losses.add('structured-references-and-asset-bytes')
    if (
      ['tableCell', 'tableHeader'].includes(node.type.name) &&
      (node.attrs.colspan > 1 || node.attrs.rowspan > 1)
    )
      losses.add('merged-table-layout')
  })
  return { markdown: editor.getMarkdown(), losses: [...losses] }
}

async function run() {
  const body = documentOf(
    {
      type: 'heading',
      attrs: { level: 2, blockId: 'title' },
      content: [{ type: 'text', text: '日本語・中文笔记' }]
    },
    {
      type: 'paragraph',
      attrs: { blockId: 'p-1' },
      content: [
        { type: 'text', text: '猫の学習', marks: [{ type: 'bold' }] },
        {
          type: 'objectLink',
          attrs: {
            libraryId: 'library-1',
            targetType: 'entry',
            targetId: 'entry-1',
            revision: 3,
            label: '猫'
          }
        },
        {
          type: 'sourceReference',
          attrs: { resourceId: 'resource-1', revision: 4, pageIndex: 0, label: '教材第1页' }
        }
      ]
    },
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [paragraph('例句と语境', null)] }]
    },
    {
      type: 'managedMedia',
      attrs: { blockId: 'media', assetId: 'asset-1', revision: 2, alt: '录音附件' }
    }
  )
  const editor = await create(body)
  ids(editor)
  const saved = { schemaVersion: 1, noteId: 'note-1', revision: 7, body: editor.getJSON() }
  validateEnvelope(saved, editor.schema)
  const reopened = await create(clone(saved.body))
  equal(reopened.getJSON(), saved.body, 'JSON save/reopen changes content or IDs')
  report.checks.push('json-reopen-preserves-cjk-format-block-ids-and-versioned-references')

  const history = await create(documentOf(paragraph('日本語', 'history-p')))
  history.commands.setTextSelection(4)
  history.commands.insertContent('学习')
  equal(history.getText(), '日本語学习')
  ok(history.commands.undo(), 'Undo failed')
  equal(history.getText(), '日本語')
  ok(history.commands.redo(), 'Redo failed')
  equal(history.getText(), '日本語学习')
  equal(ids(history), ['history-p'])
  report.checks.push('cjk-command-edit-undo-redo-preserves-block-identity')

  const split = await create(documentOf(paragraph('日本語学习', 'original-block')))
  split.commands.setTextSelection(3)
  ok(split.commands.splitBlock(), 'Split failed')
  const splitIds = ids(split)
  equal(split.state.doc.childCount, 2)
  equal(split.state.doc.child(0).textContent, '日本')
  equal(split.state.doc.child(1).textContent, '語学习')
  equal(splitIds[0], 'original-block')
  ok(splitIds[1] !== splitIds[0], 'Split reused ID')
  report.observations.split = { leftRetainsId: true, rightReceivesNewId: true }
  report.checks.push('paragraph-split-keeps-left-id-and-generates-right-id')

  const splitSnapshot = clone(split.getJSON())
  split.commands.setTextSelection(split.state.doc.child(0).nodeSize + 1)
  ok(split.commands.joinBackward(), 'Join failed')
  equal(ids(split), ['original-block'])
  equal(split.getText(), '日本語学习')
  equal(splitSnapshot.content[1].attrs.blockId, splitIds[1])
  report.checks.push('joining-split-blocks-keeps-left-id-and-does-not-rewrite-saved-snapshot')

  const deleted = await create(
    documentOf(paragraph('历史内容', 'delete-a'), paragraph('保留内容', 'delete-b'))
  )
  const deletedSnapshot = clone(deleted.getJSON())
  deleted.view.dispatch(deleted.state.tr.delete(0, deleted.state.doc.firstChild.nodeSize))
  equal(ids(deleted), ['delete-b'])
  equal(deletedSnapshot.content[0].attrs.blockId, 'delete-a')
  report.checks.push('deleted-block-absent-from-current-document-but-present-in-saved-snapshot')

  const moved = await create(documentOf(paragraph('A', 'move-a'), paragraph('B', 'move-b')))
  const first = moved.state.doc.firstChild
  moved.view.dispatch(
    moved.state.tr
      .delete(0, first.nodeSize)
      .insert(moved.state.doc.content.size - first.nodeSize, first)
  )
  equal(ids(moved), ['move-b', 'move-a'])
  equal(moved.getText(), 'B\n\nA')
  report.checks.push('single-transaction-block-move-retains-identity')

  const rawCopy = await create(documentOf(paragraph('复制原文', 'copy-source')))
  rawCopy.commands.insertContentAt(rawCopy.state.doc.content.size, rawCopy.getJSON().content[0])
  throws(
    () => validateEnvelope({ ...saved, body: rawCopy.getJSON() }, rawCopy.schema),
    /duplicate-block-id/
  )
  report.observations.programmaticCopyCanDuplicateIds = true
  const copied = await create(documentOf(paragraph('复制原文', 'copy-source')))
  const copiedNode = clone(copied.getJSON().content[0])
  function resetCopiedIdentity(node) {
    if (blockTypes.includes(node.type)) node.attrs.blockId = null
    for (const child of node.content || []) resetCopiedIdentity(child)
  }
  resetCopiedIdentity(copiedNode)
  copied.commands.insertContentAt(copied.state.doc.content.size, copiedNode)
  const copyIds = ids(copied)
  equal(copyIds.length, 2)
  equal(copyIds[0], 'copy-source')
  ok(copyIds[1] !== copyIds[0], 'Programmatic copy reused ID')
  report.checks.push('raw-copy-duplicate-rejected-and-explicit-copy-reset-generates-new-id')

  const pasted = await create(documentOf(paragraph('', 'paste-target')))
  const clipboard = new DataTransfer()
  clipboard.setData('text/html', history.getHTML())
  clipboard.setData('text/plain', history.getText())
  pasted.view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true })
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  equal(pasted.getText(), history.getText())
  ok(
    ids(pasted).every((id) => !ids(history).includes(id)),
    'Cross-document paste retained source IDs'
  )
  report.checks.push('synthetic-dom-paste-across-editors-regenerates-source-ids')

  const richPaste = await create(documentOf(paragraph('', 'rich-target')))
  const richClipboard = new DataTransfer()
  richClipboard.setData('text/html', editor.getHTML())
  richClipboard.setData('text/plain', editor.getText())
  richPaste.view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: richClipboard, bubbles: true, cancelable: true })
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  validateEnvelope({ ...saved, body: richPaste.getJSON() }, richPaste.schema)
  const references = []
  richPaste.state.doc.descendants((node) => {
    if (['objectLink', 'sourceReference', 'managedMedia'].includes(node.type.name))
      references.push({
        type: node.type.name,
        attrs: Object.fromEntries(Object.entries(node.attrs).filter(([key]) => key !== 'blockId'))
      })
  })
  equal(references.length, 3)
  equal(references[0].attrs, saved.body.content[1].content[1].attrs)
  equal(references[1].attrs, saved.body.content[1].content[2].attrs)
  equal(references[2].attrs, { assetId: 'asset-1', revision: 2, alt: '录音附件' })
  ok(
    ids(richPaste).every((id) => !ids(editor).includes(id)),
    'Rich paste retained block identity'
  )
  report.checks.push('rich-dom-paste-preserves-reference-and-media-versions-with-new-block-ids')

  for (const [name, mutate, pattern] of [
    [
      'unknown-node',
      (value) => value.body.content.push({ type: 'futureWidget', attrs: { payload: '原始数据' } }),
      /unknown-node/
    ],
    [
      'unknown-mark',
      (value) => (value.body.content[0].content[0].marks = [{ type: 'futureMark' }]),
      /unknown-mark/
    ],
    [
      'unknown-attribute',
      (value) => (value.body.content[0].attrs.futureField = '保留此值'),
      /unknown-node-attribute/
    ],
    ['future-version', (value) => (value.schemaVersion = 99), /unsupported-schema-version/]
  ]) {
    const future = clone(saved)
    mutate(future)
    const original = clone(future)
    throws(() => validateEnvelope(future, editor.schema), pattern)
    equal(future, original, 'Rejected document lost raw data')
    equal(editor.getJSON(), saved.body, 'Rejected load changed active editor')
    report.checks.push(`${name}-rejected-before-editing-with-raw-json-intact`)
  }
  const unknownAttrs = clone(saved.body)
  unknownAttrs.content[0].attrs.futureField = 'would-be-lost'
  const engineOnly = editor.schema.nodeFromJSON(unknownAttrs).toJSON()
  ok(
    !('futureField' in engineOnly.content[0].attrs),
    'Expected schema attr normalization observation'
  )
  report.observations.engineDropsUnknownAttributes = true

  const badAsset = clone(saved)
  badAsset.body.content.at(-1).attrs.revision = 999
  throws(() => validateEnvelope(badAsset, editor.schema), /unavailable-asset-version/)
  const badObject = clone(saved)
  badObject.body.content[1].content[1].attrs.libraryId = 'other-library'
  throws(() => validateEnvelope(badObject, editor.schema), /invalid-object-reference/)
  const arbitraryPath = clone(saved)
  arbitraryPath.body.content.at(-1).attrs.path = 'C:/private/file'
  throws(() => validateEnvelope(arbitraryPath, editor.schema), /unknown-node-attribute/)
  report.checks.push(
    'candidate-preflight-rejects-unknown-asset-revision-cross-library-and-file-path'
  )

  const table = await create(documentOf(paragraph('表格', 'before-table')))
  table.commands.setTextSelection(table.state.doc.content.size - 1)
  ok(table.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false }), 'Insert table failed')
  const cells = []
  table.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tableCell') cells.push(pos)
  })
  table.view.dispatch(
    table.state.tr.setSelection(CellSelection.create(table.state.doc, cells[0], cells[1]))
  )
  ok(table.commands.mergeCells(), 'Merge cells failed')
  ids(table)
  const tableJSON = table.getJSON()
  const tableReopen = await create(clone(tableJSON))
  equal(tableReopen.getJSON(), tableJSON)
  ok(
    exportReadable(table).losses.includes('merged-table-layout'),
    'Merged-table export must declare layout loss'
  )
  report.checks.push('merged-table-json-reopens-and-markdown-layout-loss-is-declared')

  const exported = exportReadable(editor)
  ok(exported.markdown.includes('日本語・中文笔记'), 'Heading missing from Markdown')
  ok(
    exported.markdown.includes('entry-1') &&
      exported.markdown.includes('resource-1') &&
      exported.markdown.includes('asset-1'),
    'Export lost readable references'
  )
  equal(exported.losses, [
    'stable-block-ids',
    'version-envelope',
    'structured-references-and-asset-bytes'
  ])
  report.observations.markdownExport = exported
  equal(editor.getJSON(), saved.body, 'Export changed authoritative JSON')
  report.checks.push(
    'readable-markdown-declares-identity-envelope-and-resource-loss-without-mutating-json'
  )

  const markdown = await create('# 日本語\n\n**学习**\n\n- 猫\n- 犬', { contentType: 'markdown' })
  ids(markdown)
  ok(
    markdown.getText().includes('猫') && markdown.getText().includes('学习'),
    'Markdown import lost CJK text'
  )
  ok(
    markdown.getJSON().content.some((node) => node.type === 'bulletList'),
    'Markdown list not parsed'
  )
  report.checks.push('markdown-import-produces-schema-checked-cjk-list-and-new-ids')
  report.checks.push(...(await verifyNoteBodyDomain()))
}

run()
  .catch((error) => {
    report.error = error.stack
  })
  .finally(() => {
    for (const editor of editors) {
      editor.destroy()
      ok(editor.isDestroyed, 'Editor was not destroyed')
      editor.options.element.remove()
    }
    report.destroyedEditors = editors.size
    editors.clear()
    equal(document.querySelectorAll('[contenteditable=true]').length, 0)
    report.checks.push('all-created-editors-destroyed-and-editable-dom-released')
    window.editorProbeResult = report
  })
