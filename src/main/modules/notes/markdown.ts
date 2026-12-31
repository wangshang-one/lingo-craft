import type { NoteBlock, NoteInline, NoteMark } from '../../../shared/contracts/notes'
import { inspectNoteBody, type NoteBodyBudget } from './body'

// 0118: a note body as Markdown, for the assistant to read and rewrite. Only what
// the assistant's Markdown can bring back is written as Markdown; everything else
// (files, note links, sources, web links, underline, language marks, merged or
// multi-block table cells) is counted in `lossy`, and a rewrite of such a note is
// refused. The page keeps an identical copy (features/assistant/note-markdown-out.ts); a
// test checks that both give the same result.

export interface NoteMarkdown {
  readonly text: string
  readonly lossy: number
}

export function noteBlocksMarkdown(blocks: readonly NoteBlock[]): NoteMarkdown {
  let lossy = 0
  function marked(text: string, marks: readonly NoteMark[] = []): string {
    let out = text
    if (marks.some((mark) => mark.type === 'code')) out = '`' + out + '`'
    if (marks.some((mark) => mark.type === 'strike')) out = '~~' + out + '~~'
    if (marks.some((mark) => mark.type === 'italic')) out = '*' + out + '*'
    if (marks.some((mark) => mark.type === 'bold')) out = '**' + out + '**'
    if (marks.some((mark) => ['link', 'underline', 'language'].includes(mark.type))) lossy++
    return out
  }
  function inline(item: NoteInline): string {
    if (item.type === 'text') return marked(item.text, item.marks)
    if (item.type === 'hardBreak') return '\\\n'
    lossy++
    return item.attrs.label
  }
  const line = (content: readonly NoteInline[] = []) => content.map(inline).join('')
  const indent = (text: string, first: string, rest: string) =>
    text
      .split('\n')
      .map((row, index) => (index ? (row ? rest + row : row) : first + row))
      .join('\n')
  function block(item: NoteBlock): string {
    if (item.type === 'paragraph') return line(item.content)
    if (item.type === 'heading') return '#'.repeat(item.attrs.level) + ' ' + line(item.content)
    if (item.type === 'horizontalRule') return '---'
    if (item.type === 'codeBlock')
      return (
        '```' +
        (item.attrs.language ?? '') +
        '\n' +
        (item.content ?? []).map((part) => part.text).join('') +
        '\n```'
      )
    if (item.type === 'blockquote') return indent(item.content.map(block).join('\n\n'), '> ', '> ')
    if (item.type === 'bulletList' || item.type === 'orderedList') {
      const start = item.type === 'orderedList' ? (item.attrs.start ?? 1) : 1
      return item.content
        .map((entry, index) => {
          const marker = item.type === 'orderedList' ? `${start + index}. ` : '- '
          const body = entry.content.map(block).join('\n\n')
          return indent(body, marker, ' '.repeat(marker.length))
        })
        .join('\n')
    }
    if (item.type === 'table') {
      const rows = item.content.map((row, rowIndex) =>
        row.content.map((cell) => {
          if (
            cell.attrs.colspan !== 1 ||
            cell.attrs.rowspan !== 1 ||
            cell.content.length !== 1 ||
            cell.content[0].type !== 'paragraph' ||
            (cell.type === 'tableHeader') !== (rowIndex === 0)
          )
            lossy++
          return cell.content.map(block).join(' ').replace(/\n/g, ' ').replace(/\|/g, '\\|')
        })
      )
      if (!rows.length) return ''
      const width = Math.max(...rows.map((row) => row.length))
      const format = (row: string[]) =>
        '| ' + [...row, ...Array(width - row.length).fill('')].join(' | ') + ' |'
      return [format(rows[0]), '|' + ' --- |'.repeat(width), ...rows.slice(1).map(format)].join(
        '\n'
      )
    }
    if (item.type === 'managedMedia') {
      lossy++
      return item.attrs.alt
    }
    lossy++
    return ''
  }
  const text = blocks.map(block).join('\n\n')
  return { text, lossy }
}

// A stored body as Markdown; null when this version cannot read it.
export function noteMarkdown(json: string, budget: NoteBodyBudget): NoteMarkdown | null {
  const inspected = inspectNoteBody(json, budget)
  return inspected.kind === 'editable' ? noteBlocksMarkdown(inspected.body.document.content) : null
}
