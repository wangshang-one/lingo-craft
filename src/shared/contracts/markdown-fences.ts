type MarkdownFence = {
  marker: string
  info: string
  line: number
  indented: boolean
  start: number
  contentStart: number
  contentEnd: number
  end: number
}

export function* markdownFences(text: string): IterableIterator<MarkdownFence> {
  let opening: Omit<MarkdownFence, 'contentEnd' | 'end'> | undefined
  let line = 0
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    line++
    const body = match[0].replace(/\r?\n$/, '')
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body)
    if (!delimiter) continue
    const [, marker, info] = delimiter
    const offset = match.index
    if (opening) {
      if (
        marker[0] !== opening.marker[0] ||
        marker.length < opening.marker.length ||
        /[^ \t]/.test(info)
      )
        continue
      yield { ...opening, contentEnd: offset, end: offset + body.length }
      opening = undefined
      continue
    }
    if (marker[0] === '`' && info.includes('`')) continue
    opening = {
      marker,
      info,
      line,
      indented: !body.startsWith(marker),
      start: offset,
      contentStart: offset + match[0].length
    }
  }
}
