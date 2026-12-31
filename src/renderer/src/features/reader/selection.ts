import type { ReaderAnchor } from '../../../../shared/contracts/reader'

type TextAnchor = Extract<ReaderAnchor, { kind: 'pdf-text' }>

const MAX_TEXT = 4000
const MAX_RECTS = 64
const round = (value: number) => Math.round(value * 10_000) / 10_000
const clamp = (value: number) => Math.min(1, Math.max(0, value))

function pageOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest<HTMLElement>('.page[data-page-number]') ?? null
}

// The current text selection inside `container` as a pdf-text anchor (0083/0086):
// page order, printed page label, the selected text and its boxes as fractions of
// the page. Null when nothing usable is selected or it spans several pages.
export function selectionAnchor(
  container: HTMLElement
): { readonly anchor: TextAnchor; readonly box: DOMRect } | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer)) return null
  const page = pageOf(range.startContainer)
  if (!page || page !== pageOf(range.endContainer)) return null
  const text = selection.toString().replace(/\s+/g, ' ').trim()
  if (!text || text.length > MAX_TEXT) return null
  const frame = page.getBoundingClientRect()
  if (frame.width < 1 || frame.height < 1) return null
  const rects = Array.from(range.getClientRects())
    .filter((rect) => rect.width > 1 && rect.height > 1)
    .slice(0, MAX_RECTS)
    .map((rect): [number, number, number, number] => {
      const left = clamp((rect.left - frame.left) / frame.width)
      const top = clamp((rect.top - frame.top) / frame.height)
      return [
        round(left),
        round(top),
        round(Math.min(rect.width / frame.width, 1 - left)),
        round(Math.min(rect.height / frame.height, 1 - top))
      ]
    })
    .filter(([, , width, height]) => width > 0 && height > 0)
  if (!rects.length) return null
  const number = Number(page.dataset.pageNumber)
  if (!Number.isSafeInteger(number) || number < 1) return null
  const label = page.dataset.pageLabel
  return {
    anchor: {
      kind: 'pdf-text',
      page: number,
      ...(label && label !== String(number) ? { pageLabel: label.slice(0, 64) } : {}),
      text,
      rects
    },
    box: range.getBoundingClientRect()
  }
}
