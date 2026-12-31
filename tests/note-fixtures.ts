import type { NoteBodyBudget } from '../src/main/modules/notes'

// Synthetic and test-only: no actual book, user note or asset is opened.
export const noteBudget: NoteBodyBudget = {
  maxCodeUnits: 262_144,
  maxDepth: 64,
  maxNodes: 2_000,
  maxTableColumns: 64
}
export const noteParagraph = (id: string, text = '日本語 · 中文 😀'): any => ({
  type: 'paragraph',
  attrs: { blockId: id },
  content: text ? [{ type: 'text', text }] : []
})
export const emptyNoteBody = (): any => ({
  schemaVersion: 1,
  document: { type: 'doc', content: [] }
})
export const noteBodyJson = (value: unknown): string => JSON.stringify(value)
export function fullNoteBody(): any {
  const fixed = (objectType = 'resource') => ({
    libraryId: 'library-a',
    objectType,
    objectId: `${objectType}-source`,
    mode: 'fixed',
    revision: 'source-r1'
  })
  const source = (id: string, locator: unknown, target = fixed()) => ({
    type: 'sourceReference',
    attrs: { refId: id, label: '原文', source: { target, carrierRevision: 'carrier-r1', locator } }
  })
  const quote = { exact: ' 出处 😀 ', prefix: '前文', suffix: '后文' }
  const cell = (
    id: string,
    type = 'tableCell',
    colspan = 1,
    rowspan = 1,
    colwidth: number[] | null = null
  ) => ({
    type,
    attrs: { blockId: id, colspan, rowspan, colwidth },
    content: [noteParagraph(`${id}-p`)]
  })
  const media = (kind: string) => ({
    type: 'managedMedia',
    attrs: {
      blockId: `media-${kind}`,
      mediaKind: kind,
      asset: { libraryId: 'library-a', assetId: `asset-${kind}`, revision: 'asset-r1' },
      alt: '合成媒体',
      title: '媒体标题',
      width: 320,
      height: 200
    }
  })
  return {
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { blockId: 'heading-1', level: 2 },
          content: [{ type: 'text', text: '言葉のノート' }]
        },
        {
          type: 'paragraph',
          attrs: { blockId: 'paragraph-1' },
          content: [
            {
              type: 'text',
              text: ' 原样空白・文字 😀 ',
              marks: [
                { type: 'bold' },
                { type: 'italic' },
                { type: 'underline' },
                { type: 'strike' },
                { type: 'language', attrs: { tag: 'ja' } },
                {
                  type: 'link',
                  attrs: { href: 'https://example.invalid/notes?q=%E6%A1%9C', title: '外部链接' }
                }
              ]
            },
            { type: 'hardBreak', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'inline code', marks: [{ type: 'code' }] },
            {
              type: 'objectLink',
              attrs: {
                refId: 'object-current',
                label: '双向笔记链接',
                target: {
                  libraryId: 'library-a',
                  objectType: 'note',
                  objectId: 'other-note',
                  mode: 'current',
                  blockId: 'other-block'
                }
              }
            },
            {
              type: 'objectLink',
              attrs: { refId: 'object-fixed', label: '固定词义', target: fixed('entry') }
            },
            source('source-pdf', {
              kind: 'pdf',
              pageIndex: 0,
              rotation: 90,
              coordinateSpace: 'normalized-unrotated-page',
              rectangles: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }],
              quote
            }),
            source('source-media', {
              kind: 'media',
              trackId: 'audio-ja',
              startMs: 100,
              endMs: 900,
              quote
            }),
            source('source-web', {
              kind: 'web',
              captureRevision: 'capture-r1',
              quote,
              selector: '#article > p:nth-child(2)'
            }),
            source('source-epub', {
              kind: 'epub',
              documentId: 'chapter-1',
              cfi: 'epubcfi(/6/2!/4/2)',
              quote
            }),
            source(
              'source-note',
              {
                kind: 'note-block',
                blockId: 'original-block',
                startOffset: 0,
                endOffset: 2,
                offsetUnit: 'utf16'
              },
              fixed('note')
            ),
            source('source-image', {
              kind: 'image',
              originalWidth: 800,
              originalHeight: 600,
              rectangle: { x: 10, y: 20, width: 200, height: 100 }
            })
          ]
        },
        { type: 'blockquote', attrs: { blockId: 'quote-1' }, content: [noteParagraph('quote-p')] },
        {
          type: 'bulletList',
          attrs: { blockId: 'list-1' },
          content: [
            {
              type: 'listItem',
              attrs: { blockId: 'item-1' },
              content: [
                noteParagraph('item-p'),
                {
                  type: 'orderedList',
                  attrs: { blockId: 'nested-list', start: 3 },
                  content: [
                    {
                      type: 'listItem',
                      attrs: { blockId: 'nested-item' },
                      content: [noteParagraph('nested-p')]
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          type: 'codeBlock',
          attrs: { blockId: 'code-1', language: 'typescript' },
          content: [{ type: 'text', text: 'const 你好 = "桜"\n  // 空白保持\n' }]
        },
        { type: 'horizontalRule', attrs: { blockId: 'rule-1' } },
        {
          type: 'table',
          attrs: { blockId: 'table-1' },
          content: [
            {
              type: 'tableRow',
              attrs: { blockId: 'row-1' },
              content: [
                cell('head-wide', 'tableHeader', 2, 1, [100, 120]),
                cell('head-end', 'tableHeader')
              ]
            },
            {
              type: 'tableRow',
              attrs: { blockId: 'row-2' },
              content: [cell('cell-tall', 'tableCell', 1, 2), cell('cell-wide', 'tableCell', 2)]
            },
            {
              type: 'tableRow',
              attrs: { blockId: 'row-3' },
              content: [cell('cell-last-a'), cell('cell-last-b')]
            }
          ]
        },
        ...['image', 'audio', 'video', 'file'].map(media)
      ]
    }
  }
}
