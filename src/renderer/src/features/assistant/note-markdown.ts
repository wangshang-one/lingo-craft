import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import type {
  NoteBlock,
  NoteInline,
  NoteMark,
  NoteSourceReference
} from '../../../../shared/contracts/notes'
import type { AiContext } from '../../../../shared/contracts/ai'

interface MarkdownNode {
  type: string
  value?: string
  depth?: number
  lang?: string
  start?: number
  ordered?: boolean
  alt?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}
const processor = unified().use(remarkParse).use(remarkGfm)
const parse = (text: string) => {
  if (text.length > 100_000) throw new Error('Note selection exceeds its text budget')
  return processor.parse(text) as MarkdownNode
}
const children = (node: MarkdownNode) => node.children ?? []

// Group by headings; unheaded answers are selectable by top-level paragraph,
// list, or table. Keep the exact Markdown so edits can preserve its formatting.
export function noteSections(text: string): { text: string; selected: boolean }[] {
  const nodes = children(parse(text))
  const groups: MarkdownNode[][] = []
  let underHeading = false
  for (const node of nodes) {
    if (node.type === 'heading') {
      groups.push([node])
      underHeading = true
    } else if (underHeading) groups.at(-1)!.push(node)
    else groups.push([node])
  }
  return groups
    .map((group) => ({
      selected: true,
      text: text.slice(
        group[0].position?.start.offset ?? 0,
        group.at(-1)!.position?.end.offset ?? text.length
      )
    }))
    .filter((section) => section.text.trim())
}

export function markdownBlocks(
  text: string,
  newId: () => string = () => crypto.randomUUID()
): NoteBlock[] {
  const attrs = () => ({ blockId: newId() })
  function inline(node: MarkdownNode, marks: readonly NoteMark[] = []): NoteInline[] {
    if (node.type === 'text' || node.type === 'inlineCode')
      return node.value
        ? [
            {
              type: 'text',
              text: node.value,
              ...(marks.length || node.type === 'inlineCode'
                ? {
                    marks: [
                      ...marks,
                      ...(node.type === 'inlineCode' ? [{ type: 'code' as const }] : [])
                    ]
                  }
                : {})
            }
          ]
        : []
    if (node.type === 'break') return [{ type: 'hardBreak' }]
    if (node.type === 'html') return []
    if (node.type === 'image') return node.alt ? [{ type: 'text', text: node.alt }] : []
    const mark =
      node.type === 'strong'
        ? 'bold'
        : node.type === 'emphasis'
          ? 'italic'
          : node.type === 'delete'
            ? 'strike'
            : null
    return children(node).flatMap((child) =>
      inline(child, mark ? [...marks, { type: mark }] : marks)
    )
  }
  const paragraph = (
    content: readonly NoteInline[] = []
  ): Extract<NoteBlock, { type: 'paragraph' }> => ({ type: 'paragraph', attrs: attrs(), content })
  function blocks(node: MarkdownNode): NoteBlock[] {
    const content = children(node)
    if (node.type === 'paragraph') return [paragraph(content.flatMap((n) => inline(n)))]
    if (node.type === 'heading')
      return [
        {
          type: 'heading',
          attrs: { ...attrs(), level: (node.depth ?? 2) as 1 | 2 | 3 | 4 | 5 | 6 },
          content: content.flatMap((n) => inline(n))
        }
      ]
    if (node.type === 'thematicBreak') return [{ type: 'horizontalRule', attrs: attrs() }]
    if (node.type === 'code')
      return [
        {
          type: 'codeBlock',
          attrs: { ...attrs(), language: node.lang ?? null },
          content: node.value ? [{ type: 'text', text: node.value }] : []
        }
      ]
    if (node.type === 'blockquote')
      return [{ type: 'blockquote', attrs: attrs(), content: content.flatMap(blocks) }]
    if (node.type === 'list') {
      const items = content.map((item) => {
        const nested = children(item).flatMap(blocks)
        if (nested[0]?.type !== 'paragraph') nested.unshift(paragraph())
        return {
          type: 'listItem' as const,
          attrs: attrs(),
          content: nested as [Extract<NoteBlock, { type: 'paragraph' }>, ...NoteBlock[]]
        }
      })
      return node.ordered
        ? [{ type: 'orderedList', attrs: { ...attrs(), start: node.start ?? 1 }, content: items }]
        : [{ type: 'bulletList', attrs: attrs(), content: items }]
    }
    if (node.type === 'table')
      return [
        {
          type: 'table',
          attrs: attrs(),
          content: content.map((row, index) => ({
            type: 'tableRow',
            attrs: attrs(),
            content: children(row).map((cell) => ({
              type: index === 0 ? 'tableHeader' : 'tableCell',
              attrs: { ...attrs(), colspan: 1, rowspan: 1, colwidth: null },
              content: [paragraph(children(cell).flatMap((n) => inline(n)))]
            }))
          }))
        }
      ]
    if (node.type === 'html' || node.type === 'definition') return []
    return content.flatMap(blocks)
  }
  return children(parse(text)).flatMap(blocks)
}

export function noteFragment(options: {
  text: string
  contexts: readonly AiContext[]
  libraryId: string
  append: boolean
  sourceLabel: string
  provenance: string
  newId?: () => string
}): string {
  const id = options.newId ?? (() => crypto.randomUUID())
  const paragraph = (content: readonly NoteInline[]): NoteBlock => ({
    type: 'paragraph',
    attrs: { blockId: id() },
    content
  })
  const sources = options.contexts.map((ctx) => {
    const content: NoteInline[] = [
      { type: 'text', text: `${options.sourceLabel}${ctx.text.slice(0, 2000)} ` }
    ]
    if (ctx.kind === 'selection' && ctx.source?.edition && ctx.anchor?.kind === 'pdf-text') {
      const source: NoteSourceReference = {
        target: {
          libraryId: options.libraryId,
          objectType: 'resource',
          objectId: ctx.source.resourceId,
          mode: 'fixed',
          revision: ctx.source.assetId
        },
        carrierRevision: `sha256:${ctx.source.edition}`,
        locator: {
          kind: 'pdf',
          pageIndex: ctx.anchor.page - 1,
          rotation: 0,
          coordinateSpace: 'normalized-unrotated-page',
          rectangles: ctx.anchor.rects.map(([x, y, width, height]) => ({ x, y, width, height })),
          quote: { exact: ctx.anchor.text, prefix: '', suffix: '' }
        }
      }
      content.push({
        type: 'sourceReference',
        attrs: { refId: id(), label: `${ctx.sourceName ?? 'PDF'} · ${ctx.anchor.page}`, source }
      })
    }
    return paragraph(content)
  })
  return JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        ...(options.append ? [{ type: 'horizontalRule', attrs: { blockId: id() } }] : []),
        ...sources,
        ...markdownBlocks(options.text, id),
        paragraph([{ type: 'text', text: options.provenance, marks: [{ type: 'italic' }] }])
      ]
    }
  })
}
