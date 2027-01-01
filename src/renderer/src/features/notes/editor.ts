// Tiptap configuration for the app note format (0062/0069). Mirrors the adapter
// verified by test:editor (tests/desktop/note-body-probe.mjs): every block keeps a
// stable blockId, app-specific inline/media nodes round-trip unchanged, and only
// documented editor defaults are removed before the body is sent for saving.
import { Editor, Extension, Mark, Node, type JSONContent } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { UniqueID } from '@tiptap/extension-unique-id'
import { TableKit } from '@tiptap/extension-table'
import { Fragment, Slice, type Node as DocumentNode } from '@tiptap/pm/model'

const blockTypes = [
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
const attributes = (names: string[]) =>
  Object.fromEntries(names.map((name) => [name, { default: null, renderHTML: () => ({}) }]))
const copiedAttrs = (element: HTMLElement, key: string) => {
  try {
    return JSON.parse(element.getAttribute(key) ?? 'null') ?? false
  } catch {
    return false
  }
}

const ObjectLink = Node.create({
  name: 'objectLink',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => attributes(['refId', 'label', 'target']),
  parseHTML: () => [
    { tag: 'span[data-note-object]', getAttrs: (e) => copiedAttrs(e, 'data-note-object') }
  ],
  renderHTML: ({ node }) => [
    'span',
    {
      'data-note-object': JSON.stringify(node.attrs),
      role: 'link',
      tabindex: '0',
      class: 'cursor-pointer text-primary underline'
    },
    String(node.attrs.label ?? '')
  ]
})
const SourceReference = Node.create({
  name: 'sourceReference',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => attributes(['refId', 'label', 'source']),
  parseHTML: () => [
    { tag: 'span[data-note-source]', getAttrs: (e) => copiedAttrs(e, 'data-note-source') }
  ],
  renderHTML: ({ node }) => [
    'span',
    { 'data-note-source': JSON.stringify(node.attrs) },
    String(node.attrs.label ?? '')
  ]
})
const ManagedMedia = Node.create({
  name: 'managedMedia',
  group: 'block',
  atom: true,
  addAttributes: () => attributes(['mediaKind', 'asset', 'alt', 'title', 'width', 'height']),
  parseHTML: () => [
    { tag: 'figure[data-note-media]', getAttrs: (e) => copiedAttrs(e, 'data-note-media') }
  ],
  renderHTML: ({ node }) => [
    'figure',
    { 'data-note-media': JSON.stringify(node.attrs) },
    String(node.attrs.alt ?? '')
  ]
})
const Link = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes: () => attributes(['href', 'title']),
  parseHTML: () => [{ tag: 'a' }],
  renderHTML: ({ mark }) => ['a', { href: String(mark.attrs.href ?? '') }, 0]
})
const Language = Mark.create({
  name: 'language',
  addAttributes: () => attributes(['tag']),
  parseHTML: () => [{ tag: 'span[lang]' }],
  renderHTML: ({ mark }) => ['span', { lang: String(mark.attrs.tag ?? '') }, 0]
})
// Empty notes are legal in the app format.
const Document = Node.create({ name: 'doc', topNode: true, content: 'block*' })
const BlockIds = Extension.create({
  name: 'noteBlockIds',
  addGlobalAttributes: () => [{ types: blockTypes, attributes: { blockId: { default: null } } }]
})

const containerTypes = new Set([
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
])

// Removes only exact, documented editor defaults; anything else reaches the
// note module's validation unchanged.
export function bodyFromEditor(document: JSONContent): string {
  const value = JSON.parse(JSON.stringify(document)) as JSONContent
  function visit(node: JSONContent): void {
    if (containerTypes.has(node.type ?? '') && !node.content) node.content = []
    if (node.type === 'orderedList' && node.attrs?.type === null) delete node.attrs.type
    if ((node.type === 'tableCell' || node.type === 'tableHeader') && node.attrs?.align === null)
      delete node.attrs.align
    if (node.type === 'managedMedia' && node.attrs)
      for (const key of ['width', 'height']) if (node.attrs[key] === null) delete node.attrs[key]
    for (const mark of node.marks ?? [])
      if (mark.type === 'link' && mark.attrs?.title === null) delete mark.attrs.title
    for (const child of node.content ?? []) visit(child)
  }
  visit(value)
  return JSON.stringify({ schemaVersion: 1, document: value })
}

// An empty note gets one paragraph to type into; it is only saved after an edit.
export function editorContent(bodyJson: string, newId: () => string): JSONContent {
  const body = JSON.parse(bodyJson) as { document: JSONContent }
  return body.document.content?.length
    ? body.document
    : { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: newId() } }] }
}

export function createNoteEditor(options: {
  element: HTMLElement
  bodyJson: string
  label: string
  missingImage: string
  damagedImage: string
  unreadableImage: string
  onOpenNote?(noteId: string, libraryId: string): void
  onPasteImage?(file: File): void
  onChange(bodyJson: string): void
  onOpenSource?: import('../../../../shared/contracts/reader').OpenSource
}): Editor {
  const newId = () => crypto.randomUUID()
  const pictures = new Set<() => void>()
  const disconnect = window.folder.onChanged(() => {
    for (const retry of pictures) retry()
  })
  return new Editor({
    onDestroy: disconnect,
    element: options.element,
    extensions: [
      StarterKit.configure({ document: false, link: false, trailingNode: false }),
      Document,
      TableKit,
      BlockIds,
      UniqueID.configure({ attributeName: 'blockId', types: blockTypes, generateID: newId }),
      ObjectLink,
      SourceReference,
      ManagedMedia.extend({
        addNodeView() {
          return ({ node }) => {
            const dom = document.createElement('figure'),
              image = document.createElement('img'),
              caption = document.createElement('figcaption')
            dom.className = 'my-3 rounded-md border bg-muted/30 p-3'
            dom.dataset.noteMedia = ''
            image.className = 'h-auto max-w-full rounded'
            image.decoding = 'async'
            caption.className = 'mt-2 text-sm text-muted-foreground'
            dom.append(image, caption)
            let current = node
            let visible = false
            let source = ''
            let objectUrl = ''
            let failure = ''
            let request = 0
            const describe = () => {
              caption.textContent = failure
                ? [failure, image.alt].filter(Boolean).join(' · ')
                : image.alt
            }
            function reset() {
              request++
              if (objectUrl) URL.revokeObjectURL(objectUrl)
              objectUrl = ''
              image.onload = null
              image.onerror = null
              image.removeAttribute('src')
              failure = ''
              source = ''
            }
            function fail(message: string) {
              failure = message
              dom.dataset.imageState = 'missing'
              describe()
            }
            async function load(url: string) {
              reset()
              source = url
              const token = request
              dom.dataset.imageState = 'loading'
              try {
                const response = await fetch(url)
                if (token !== request) return
                if (!response.ok) {
                  fail(
                    response.status === 404
                      ? options.missingImage
                      : response.status === 422
                        ? options.damagedImage
                        : options.unreadableImage
                  )
                  return
                }
                const blob = await response.blob()
                if (token !== request) return
                objectUrl = URL.createObjectURL(blob)
                image.onload = () => {
                  if (token !== request) return
                  dom.dataset.imageState = 'ready'
                  describe()
                }
                image.onerror = () => {
                  if (token === request) fail(options.damagedImage)
                }
                image.src = objectUrl
              } catch {
                if (token === request) fail(options.unreadableImage)
              }
            }
            const render = () => {
              dom.dataset.blockId = String(current.attrs.blockId ?? '')
              const a = current.attrs.asset
              const valid =
                current.attrs.mediaKind === 'image' &&
                a &&
                /^[\w-]{1,100}$/.test(a.libraryId) &&
                /^[\w-]{1,100}$/.test(a.assetId) &&
                /^[a-f0-9]{64}$/.test(a.revision)
              image.alt = String(current.attrs.alt ?? '')
              image.style.width = current.attrs.width ? `${current.attrs.width}px` : ''
              if (valid && visible) {
                const url = `lingo-asset://notes/${a.libraryId}/${a.assetId}/${a.revision}`
                if (source !== url) void load(url)
              } else {
                reset()
                if (!valid) fail(options.missingImage)
                else dom.dataset.imageState = 'deferred'
              }
              describe()
            }
            const retry = () => {
              if (visible && failure && source) void load(source)
            }
            pictures.add(retry)
            const observer = new IntersectionObserver(
              ([entry]) => {
                visible = entry.isIntersecting
                render()
              },
              { rootMargin: '200px' }
            )
            observer.observe(dom)
            render()
            return {
              dom,
              update(next) {
                if (next.type !== current.type) return false
                current = next
                render()
                return true
              },
              destroy() {
                observer.disconnect()
                pictures.delete(retry)
                reset()
              }
            }
          }
        }
      }),
      Link,
      Language
    ],
    content: editorContent(options.bodyJson, newId),
    editorProps: {
      attributes: { 'aria-label': options.label, 'aria-multiline': 'true', role: 'textbox' },
      transformPasted(slice) {
        const copy = (node: DocumentNode): DocumentNode => {
          const children: DocumentNode[] = []
          node.content.forEach((child) => children.push(copy(child)))
          const attrs = { ...node.attrs }
          if (node.type.name === 'objectLink' || node.type.name === 'sourceReference')
            attrs.refId = newId()
          if (node.type.name === 'managedMedia') attrs.blockId = newId()
          return node.isText
            ? node
            : node.type.create(attrs, Fragment.fromArray(children), node.marks)
        }
        const children: DocumentNode[] = []
        slice.content.forEach((node) => children.push(copy(node)))
        return new Slice(Fragment.fromArray(children), slice.openStart, slice.openEnd)
      },
      handlePaste(_view, event) {
        const file = [...(event.clipboardData?.files ?? [])].find((f) =>
          f.type.startsWith('image/')
        )
        if (!file || !options.onPasteImage) return false
        event.preventDefault()
        options.onPasteImage(file)
        return true
      },
      handleKeyDown(view, event) {
        const element = event.target as HTMLElement
        if (event.key !== 'Enter' || !element.hasAttribute('data-note-object')) return false
        const attrs = copiedAttrs(element, 'data-note-object')
        if (attrs.target?.objectType !== 'note') return false
        options.onOpenNote?.(attrs.target.objectId, attrs.target.libraryId)
        void view
        return true
      },
      handleClickOn(_view, _pos, node) {
        if (node.type.name === 'objectLink' && node.attrs.target?.objectType === 'note') {
          options.onOpenNote?.(node.attrs.target.objectId, node.attrs.target.libraryId)
          return true
        }
        if (node.type.name !== 'sourceReference' || !options.onOpenSource) return false
        const source = node.attrs
          .source as import('../../../../shared/contracts/notes').NoteSourceReference
        if (source.locator.kind !== 'pdf' || source.target.objectType !== 'resource') return false
        options.onOpenSource(
          {
            kind: 'note',
            id: '',
            assetId: source.target.revision,
            edition: source.carrierRevision.startsWith('sha256:')
              ? source.carrierRevision.slice(7)
              : null
          },
          {
            kind: 'pdf-text',
            page: source.locator.pageIndex + 1,
            text: source.locator.quote?.exact ?? '',
            rects: source.locator.rectangles.map((r) => [r.x, r.y, r.width, r.height] as const)
          }
        )
        return true
      }
    },
    onUpdate: ({ editor }) => options.onChange(bodyFromEditor(editor.getJSON()))
  })
}
