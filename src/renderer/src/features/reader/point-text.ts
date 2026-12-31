// A temporary mapping from PDF text-layer nodes to original UTF-16 offsets.
// Nothing is inserted into pdf.js's DOM; a returned range selects native text.
export function textAtPoint(
  container: HTMLElement,
  x: number,
  y: number
): {
  text: string
  offset: number
  range(start: number, end: number): Range | null
} | null {
  const doc = document as Document & {
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?(x: number, y: number): Range | null
  }
  const caret = doc.caretPositionFromPoint?.(x, y)
  const fallback = caret ? null : doc.caretRangeFromPoint?.(x, y)
  const node = caret?.offsetNode ?? fallback?.startContainer
  const at = caret?.offset ?? fallback?.startOffset
  if (!node || at === undefined || node.nodeType !== Node.TEXT_NODE) return null
  const layer = node.parentElement?.closest<HTMLElement>('.textLayer')
  if (!layer || !container.contains(layer)) return null
  let hit = -1
  for (let candidate of [at, at - 1]) {
    const value = node.textContent ?? ''
    if (candidate < 0 || candidate >= value.length) continue
    if (/[\uDC00-\uDFFF]/.test(value[candidate])) candidate--
    const length = value.codePointAt(candidate)! > 0xffff ? 2 : 1
    const glyph = document.createRange()
    glyph.setStart(node, candidate)
    glyph.setEnd(node, candidate + length)
    if (
      Array.from(glyph.getClientRects()).some(
        (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      )
    ) {
      hit = candidate
      break
    }
  }
  if (hit < 0) return null
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; start: number; end: number }[] = []
  let text = '',
    offset = -1,
    current: Node | null
  while ((current = walker.nextNode())) {
    const start = text.length
    text += current.textContent ?? ''
    nodes.push({ node: current as Text, start, end: text.length })
    if (current === node) offset = start + hit
  }
  if (offset < 0 || !text) return null
  // Use the surrounding sentence, bounded to 4,000 code units for long pages.
  let start = offset,
    end = offset
  while (start > 0 && offset - start < 2000 && !/[。！？\n]/.test(text[start - 1])) start--
  while (end < text.length && end - start < 4000 && !/[。！？\n]/.test(text[end])) end++
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start++
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--
  const local = text.slice(start, end)
  return {
    text: local,
    offset: Math.min(offset - start, local.length - 1),
    range(from, to) {
      if (from < 0 || to <= from || to > local.length) return null
      const first = nodes.find((item) => item.start <= start + from && item.end > start + from)
      const last = nodes.find((item) => item.start < start + to && item.end >= start + to)
      if (!first || !last || !first.node.isConnected || !last.node.isConnected) return null
      const range = document.createRange()
      range.setStart(first.node, start + from - first.start)
      range.setEnd(last.node, start + to - last.start)
      return range.toString() === local.slice(from, to) ? range : null
    }
  }
}
