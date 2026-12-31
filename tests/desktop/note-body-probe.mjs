// Actual candidate editor, with application-domain preflight. No production UI,
// file access, provider calls, or media downloads are introduced by this probe.
import { Editor, Extension, Mark, Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { UniqueID } from '@tiptap/extension-unique-id'
import { TableKit } from '@tiptap/extension-table'
import { CellSelection } from '@tiptap/pm/tables'
import { inspectNoteBody, copyNoteBody } from '../../src/main/modules/notes'
import { fullNoteBody, emptyNoteBody, noteParagraph, noteBudget } from '../note-fixtures'

const clone = (value) => JSON.parse(JSON.stringify(value))
const ok = (value, message) => {
  if (!value) throw new Error(message)
}
const canonical = (value) =>
  JSON.stringify(
    Array.isArray(value)
      ? value.map((v) => JSON.parse(canonical(v)))
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, JSON.parse(canonical(value[key]))])
          )
        : value
  )
const equal = (actual, expected, message) =>
  ok(
    canonical(actual) === canonical(expected),
    `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`
  )
const blocks = [
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
  'horizontalRule',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'managedMedia'
]
const attributes = (names) =>
  Object.fromEntries(names.map((name) => [name, { default: null, renderHTML: () => ({}) }]))
const ObjectLink = Node.create({
  name: 'objectLink',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => attributes(['refId', 'label', 'target']),
  parseHTML: () => [{ tag: 'span[data-note-object]' }],
  renderHTML: ({ node }) => ['span', { 'data-note-object': '' }, node.attrs.label]
})
const Source = Node.create({
  name: 'sourceReference',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => attributes(['refId', 'label', 'source']),
  parseHTML: () => [{ tag: 'span[data-note-source]' }],
  renderHTML: ({ node }) => ['span', { 'data-note-source': '' }, node.attrs.label]
})
const Media = Node.create({
  name: 'managedMedia',
  group: 'block',
  atom: true,
  addAttributes: () => attributes(['mediaKind', 'asset', 'alt', 'title', 'width', 'height']),
  parseHTML: () => [{ tag: 'figure[data-note-media]' }],
  renderHTML: ({ node }) => ['figure', { 'data-note-media': node.attrs.mediaKind }, node.attrs.alt]
})
const Link = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes: () => attributes(['href', 'title']),
  parseHTML: () => [{ tag: 'a' }],
  renderHTML: ({ mark }) => ['a', { href: mark.attrs.href }, 0]
})
const Language = Mark.create({
  name: 'language',
  addAttributes: () => attributes(['tag']),
  parseHTML: () => [{ tag: 'span[lang]' }],
  renderHTML: ({ mark }) => ['span', { lang: mark.attrs.tag }, 0]
})
// Empty notes are legal in the app format; do not manufacture a saved paragraph.
const Document = Node.create({ name: 'doc', topNode: true, content: 'block*' })
const IDs = Extension.create({
  name: 'noteBlockIds',
  addGlobalAttributes: () => [{ types: blocks, attributes: { blockId: { default: null } } }]
})

// Exact, documented editor defaults are the only attributes this test adapter
// removes. Any nondefault or unknown value reaches domain validation intact.
function fromEditor(document) {
  const value = clone(document)
  function visit(node) {
    if (
      [
        'doc',
        'paragraph',
        'heading',
        'blockquote',
        'bulletList',
        'orderedList',
        'listItem',
        'codeBlock',
        'table',
        'tableRow',
        'tableCell',
        'tableHeader'
      ].includes(node.type) &&
      !node.content
    )
      node.content = []
    if (node.type === 'orderedList' && node.attrs?.type === null) delete node.attrs.type
    if (['tableCell', 'tableHeader'].includes(node.type) && node.attrs?.align === null)
      delete node.attrs.align
    if (node.type === 'managedMedia')
      for (const key of ['width', 'height']) if (node.attrs[key] === null) delete node.attrs[key]
    for (const mark of node.marks ?? [])
      if (mark.type === 'link' && mark.attrs?.title === null) delete mark.attrs.title
    for (const child of node.content ?? []) visit(child)
  }
  visit(value)
  return { schemaVersion: 1, document: value }
}

export async function verifyNoteBodyDomain() {
  const editors = new Set(),
    checks = []
  let created = 0
  async function hydrate(raw) {
    const inspection = inspectNoteBody(raw, noteBudget)
    if (inspection.kind !== 'editable') return { inspection }
    const element = document.createElement('div')
    document.body.append(element)
    let editor
    await new Promise((resolve) => {
      editor = new Editor({
        element,
        extensions: [
          StarterKit.configure({ document: false, link: false, trailingNode: false }),
          Document,
          TableKit,
          IDs,
          UniqueID.configure({ attributeName: 'blockId', types: blocks }),
          ObjectLink,
          Source,
          Media,
          Link,
          Language
        ],
        content: clone(inspection.body.document),
        onCreate: resolve
      })
    })
    editors.add(editor)
    created++
    return { inspection, editor }
  }
  const read = (editor) => {
    const result = inspectNoteBody(JSON.stringify(fromEditor(editor.getJSON())), noteBudget)
    ok(
      result.kind === 'editable',
      `Editor returned unsupported or invalid data: ${JSON.stringify(result.kind === 'editable' ? {} : result.issue)}`
    )
    return result
  }
  try {
    const raw = JSON.stringify(fullNoteBody())
    const { editor, inspection } = await hydrate(raw)
    const reopened = read(editor)
    equal(reopened.body, inspection.body, 'Full app-format editor roundtrip lost data')
    equal(reopened.references, inspection.references, 'References changed during roundtrip')
    checks.push('app-note-full-structures-six-anchors-and-media-roundtrip-with-domain-validation')
    const again = await hydrate(JSON.stringify(reopened.body))
    equal(read(again.editor).body, reopened.body, 'Reopened note changed')
    const empty = await hydrate(JSON.stringify(emptyNoteBody()))
    equal(read(empty.editor).body, emptyNoteBody(), 'Empty note gained persisted content')
    checks.push('app-note-reopen-and-empty-body-preserve-format')

    const beforeCount = created
    for (const change of [
      (value) => {
        value.schemaVersion = 99
      },
      (value) => {
        value.document.content.push({ type: 'future-node', content: [{ text: '保留' }] })
      },
      (value) => {
        value.document.content[0].attrs.unknownColor = 'red'
      }
    ]) {
      const value = fullNoteBody()
      change(value)
      const source = JSON.stringify(value, null, 2),
        result = await hydrate(source)
      ok(!result.editor, 'Unknown data reached the editor')
      equal(result.inspection.raw, source, 'Unknown raw data was modified')
    }
    equal(created, beforeCount, 'Unknown data created an editor')
    checks.push('app-note-unknown-content-blocked-before-editor-with-original-json-retained')

    let identity = 0
    const copy = copyNoteBody(
      raw,
      (kind) => `${kind}-domain-copy-${++identity}`,
      inspection.blockIds,
      noteBudget
    )
    ok(copy.kind === 'copied', 'Domain copy failed')
    editor.commands.insertContentAt(
      editor.state.doc.content.size,
      JSON.parse(copy.bodyJson).document.content
    )
    const copied = read(editor)
    equal(copied.references.length, 24, 'Copy lost or merged reference occurrences')
    equal(
      copied.blockIds.length,
      inspection.blockIds.length * 2,
      'Copy did not retain independent block identities'
    )
    checks.push('app-note-domain-copy-enters-editor-with-distinct-block-and-reference-identities')

    const simple = {
      schemaVersion: 1,
      document: { type: 'doc', content: [noteParagraph('split-source', 'ABCD')] }
    }
    const split = await hydrate(JSON.stringify(simple))
    ok(split.editor.chain().setTextSelection(3).splitBlock().run(), 'Paragraph split failed')
    const afterSplit = read(split.editor)
    equal(afterSplit.blockIds[0], 'split-source', 'Split changed first block identity')
    equal(afterSplit.blockIds.length, 2, 'Split failed to allocate a second identity')
    ok(afterSplit.blockIds[1] !== 'split-source', 'Split duplicated block ID')
    ok(split.editor.commands.joinBackward(), 'Paragraph merge failed')
    const afterMerge = read(split.editor)
    equal(
      afterMerge.blockIds,
      ['split-source'],
      'Merge silently redirected/de-identified the retained block'
    )
    equal(
      simple.document.content[0].content[0].text,
      'ABCD',
      'Original history snapshot was modified'
    )
    checks.push('app-note-editor-split-and-merge-preserve-valid-identity-and-original-snapshot')

    const moving = await hydrate(raw),
      first = moving.editor.state.doc.firstChild
    moving.editor.view.dispatch(
      moving.editor.state.tr
        .delete(0, first.nodeSize)
        .insert(moving.editor.state.doc.content.size - first.nodeSize, first)
    )
    const moved = read(moving.editor)
    equal(
      [...moved.blockIds].sort(),
      [...inspection.blockIds].sort(),
      'Move changed block identities'
    )
    equal(moved.references, inspection.references, 'Move altered fixed sources')
    checks.push('app-note-editor-block-move-retains-all-identities-and-fixed-references')

    const cell = (id, text) => ({
      type: 'tableCell',
      attrs: { blockId: id, colspan: 1, rowspan: 1, colwidth: null },
      content: [noteParagraph(`${id}-p`, text)]
    })
    const tableBody = {
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [
          {
            type: 'table',
            attrs: { blockId: 'merge-table' },
            content: [
              {
                type: 'tableRow',
                attrs: { blockId: 'merge-row' },
                content: [cell('merge-a', 'A'), cell('merge-b', 'B')]
              }
            ]
          }
        ]
      }
    }
    const table = await hydrate(JSON.stringify(tableBody)),
      positions = []
    table.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') positions.push(pos)
    })
    table.editor.view.dispatch(
      table.editor.state.tr.setSelection(
        CellSelection.create(table.editor.state.doc, positions[0], positions[1])
      )
    )
    ok(table.editor.commands.mergeCells(), 'Real table merge failed')
    const merged = read(table.editor)
    equal(
      merged.body.document.content[0].content[0].content[0].attrs.colspan,
      2,
      'Merged table span was not stored'
    )
    const repeat = await hydrate(JSON.stringify(merged.body))
    equal(read(repeat.editor).body, merged.body, 'Merged table changed on reopen')
    checks.push('app-note-real-table-merge-validates-and-reopens-with-span-and-identity')

    const unsupported = fromEditor(table.editor.getJSON())
    unsupported.document.content[0].content[0].content[0].attrs.align = 'right'
    equal(
      inspectNoteBody(JSON.stringify(unsupported), noteBudget).kind,
      'read_only',
      'Nondefault editor attribute was silently discarded'
    )
    checks.push(
      'app-note-adapter-removes-only-known-null-defaults-and-blocks-unsupported-formatting'
    )
    return checks
  } finally {
    for (const editor of editors) {
      const element = editor.options.element
      editor.destroy()
      element.remove()
    }
  }
}
