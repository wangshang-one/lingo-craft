import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/ui/button'
import { ControlTooltip } from '@/ui/tooltip'
import { useI18n } from '@/i18n'
import { Input } from '@/ui/input'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'
import { openPdf, pageText, type PdfSession } from './pdf'
import { utf16Prefix } from './text-limit'
import { selectionAnchor } from './selection'
import { SelectionTools, type ReaderSource } from './SelectionTools'
import {
  AI_READER_PAGE_LIMIT,
  type AskAssistant,
  type ShareReaderPage
} from '../../../../shared/contracts/ai'
import type { OpenDictionary } from '../../../../shared/contracts/dictionary'
import { textAtPoint } from './point-text'
import type { ReadingSpeech } from './speech'

type TextAnchor = Extract<ReaderAnchor, { kind: 'pdf-text' }>

// Marks a kept excerpt on its page (0086). pdf.js rebuilds a page when it is drawn
// again (zoom, scrolling far away), so this runs after every draw of that page.
function drawHighlight(root: HTMLElement, highlight: TextAnchor): void {
  const page = root.querySelector<HTMLElement>(`.page[data-page-number="${highlight.page}"]`)
  if (!page) return
  for (const old of page.querySelectorAll('.reader-highlight')) old.remove()
  for (const [left, top, width, height] of highlight.rects) {
    const mark = document.createElement('div')
    mark.className = 'reader-highlight'
    mark.dataset.readerHighlight = String(highlight.page)
    mark.style.left = `${left * 100}%`
    mark.style.top = `${top * 100}%`
    mark.style.width = `${width * 100}%`
    mark.style.height = `${height * 100}%`
    page.append(mark)
  }
}

const MIN_SCALE = 0.25
const MAX_SCALE = 5

export function PdfReader({
  initialPage,
  highlight,
  source,
  onPosition,
  onError,
  askAssistant,
  openDictionary,
  readingSpeech,
  shareReaderPage
}: {
  initialPage: number | null
  // An excerpt to show on its page when the reader opens at it.
  highlight: TextAnchor | null
  source: ReaderSource
  onPosition(position: ReaderAnchor): void
  onError(): void
  askAssistant?: AskAssistant
  openDictionary?: OpenDictionary
  readingSpeech?: ReadingSpeech
  shareReaderPage?: ShareReaderPage
}): React.JSX.Element {
  const { t } = useI18n()
  const { url } = source
  const container = useRef<HTMLDivElement>(null)
  const viewer = useRef<HTMLDivElement>(null)
  const session = useRef<PdfSession | null>(null)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [label, setLabel] = useState<string | null>(null)
  const [pageInput, setPageInput] = useState('1')
  const [selected, setSelected] = useState<{
    anchor: TextAnchor
    left: number
    top: number
    // 0116: a clicked word is looked up at once, in place.
    lookUp?: boolean
  } | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const interaction = useRef(0)
  const carrier = useRef(source)
  carrier.current = source
  const mark = useRef(highlight)
  // Read once when the document opens; later saves must not move the view.
  const startPage = useRef(initialPage)
  const report = useRef(onPosition)
  report.current = onPosition
  const fail = useRef(onError)
  fail.current = onError
  const sourceName = useRef(source.name)
  sourceName.current = source.name

  useEffect(() => {
    if (!container.current || !viewer.current) return
    const current = openPdf(url, container.current, viewer.current)
    session.current = current
    let closed = false
    current.eventBus.on('pagesinit', () => {
      if (closed) return
      current.viewer.currentScaleValue = 'page-width'
      const count = current.viewer.pagesCount
      setPages(count)
      const start = startPage.current
      if (start && start > 1) current.viewer.currentPageNumber = Math.min(start, count)
    })
    let moved = startPage.current !== null
    const show = (pageNumber: number, pageLabel: string | null | undefined) => {
      if (closed) return
      interaction.current++
      setSelected(null)
      setPage(pageNumber)
      setPageInput(String(pageNumber))
      const printed = pageLabel && pageLabel !== String(pageNumber) ? pageLabel : null
      setLabel(printed)
      if (pageNumber !== 1) moved = true
      if (!moved) return
      report.current(
        printed
          ? { kind: 'pdf-page', page: pageNumber, pageLabel: printed.slice(0, 64) }
          : { kind: 'pdf-page', page: pageNumber }
      )
    }
    current.eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => {
      const wanted = mark.current
      if (!closed && wanted && pageNumber === wanted.page && container.current)
        drawHighlight(container.current, wanted)
    })
    current.eventBus.on(
      'pagechanging',
      ({ pageNumber, pageLabel }: { pageNumber: number; pageLabel?: string | null }) =>
        show(pageNumber, pageLabel)
    )
    // Printed page labels arrive after the first page is shown.
    current.document.then(
      () => show(current.viewer.currentPageNumber, current.viewer.currentPageLabel),
      () => {
        if (!closed) fail.current()
      }
    )
    // 0118: the assistant may read the page shown here (only when the model asks).
    const withdraw = shareReaderPage?.(async (requestedPage) => {
      const pdf = await current.document
      if (closed) return null
      const pageNumber = requestedPage ?? current.viewer.currentPageNumber
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages)
        return null
      const text = await pageText(pdf, pageNumber, AI_READER_PAGE_LIMIT)
      if (closed) return null
      return {
        sourceName: utf16Prefix(sourceName.current ?? '', 300),
        page: pageNumber,
        pageCount: Math.min(pdf.numPages, 100_000),
        assetId: source.assetId,
        edition: source.edition,
        text
      }
    })
    return () => {
      closed = true
      withdraw?.()
      session.current = null
      current.close()
    }
  }, [url])

  // After a text selection ends, offer the tools below it (0086).
  useEffect(() => {
    const element = container.current
    if (!element) return
    const check = (lookUp = false) => {
      const found = selectionAnchor(element)
      const frame = area.current?.getBoundingClientRect()
      if (!found || !frame) return setSelected(null)
      setSelected({
        anchor: found.anchor,
        left: Math.max(8, Math.min(found.box.left - frame.left, frame.width - 330)),
        top: Math.min(found.box.bottom - frame.top + 6, frame.height - 60),
        lookUp
      })
    }
    let down: { x: number; y: number } | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const press = (event: MouseEvent) => {
      down =
        event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey
          ? { x: event.clientX, y: event.clientY }
          : null
    }
    const later = (event: MouseEvent | KeyboardEvent) => {
      const version = ++interaction.current
      clearTimeout(timer)
      if (
        event.type !== 'mouseup' ||
        !down ||
        !(event instanceof MouseEvent) ||
        Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
      ) {
        down = null
        timer = setTimeout(() => check())
        return
      }
      down = null
      const x = event.clientX,
        y = event.clientY
      timer = setTimeout(async () => {
        if (version !== interaction.current) return
        // A double-click selects the word itself: looked up at once too (0116).
        if (!window.getSelection()?.isCollapsed) {
          check(event.detail >= 2)
          return
        }
        const found = textAtPoint(element, x, y)
        if (!found || !found.text) return
        const analysis = await window.dictionary.analyze(found.text).catch(() => null)
        if (version !== interaction.current || !analysis?.ok) return
        const token = analysis.tokens.find(
          (item) => item.start <= found.offset && item.end > found.offset
        )
        if (!token) return
        const range = found.range(token.start, token.end)
        if (!range) return
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        // 0116: the word's tools open below it with the lookup already shown.
        check(true)
      }, 180)
    }
    const hide = () => {
      interaction.current++
      setSelected(null)
      clearTimeout(timer)
    }
    element.addEventListener('mousedown', press)
    element.addEventListener('mouseup', later)
    element.addEventListener('keyup', later)
    element.addEventListener('scroll', hide)
    return () => {
      element.removeEventListener('mouseup', later)
      element.removeEventListener('keyup', later)
      element.removeEventListener('scroll', hide)
      element.removeEventListener('mousedown', press)
      interaction.current++
      clearTimeout(timer)
    }
  }, [])

  const go = (target: number) => {
    interaction.current++
    setSelected(null)
    const current = session.current
    if (!current || !pages) return
    current.viewer.currentPageNumber = Math.min(Math.max(1, Math.round(target)), pages)
  }
  const zoom = (factor: number) => {
    interaction.current++
    setSelected(null)
    const current = session.current
    if (!current) return
    current.viewer.currentScale = Math.min(
      MAX_SCALE,
      Math.max(MIN_SCALE, current.viewer.currentScale * factor)
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex flex-wrap items-center gap-1 border-b px-3 py-1.5"
        role="toolbar"
        aria-label="PDF"
      >
        <ControlTooltip label={t('previousPage')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('previousPage')}
            disabled={page <= 1}
            onClick={() => go(page - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <form
          className="flex items-center gap-1 text-sm"
          onSubmit={(event) => {
            event.preventDefault()
            const value = Number(pageInput)
            if (Number.isFinite(value)) go(value)
            else setPageInput(String(page))
          }}
        >
          <Input
            className="h-8 w-14 px-2 text-center tabular-nums"
            inputMode="numeric"
            aria-label={t('pageNumber')}
            data-page-input
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            onBlur={() => setPageInput(String(page))}
          />
          <span className="text-muted-foreground tabular-nums" data-page-total>
            {t('pageTotal', { total: pages || '…' })}
          </span>
        </form>
        <ControlTooltip label={t('nextPage')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('nextPage')}
            disabled={!pages || page >= pages}
            onClick={() => go(page + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </ControlTooltip>
        {label && (
          <span className="ml-1 text-xs text-muted-foreground" data-reader-page-label>
            {t('printedPage', { label })}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          <ControlTooltip label={t('zoomOut')}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('zoomOut')}
              onClick={() => zoom(1 / 1.2)}
            >
              <ZoomOut aria-hidden="true" />
            </Button>
          </ControlTooltip>
          <ControlTooltip label={t('zoomIn')}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('zoomIn')}
              onClick={() => zoom(1.2)}
            >
              <ZoomIn aria-hidden="true" />
            </Button>
          </ControlTooltip>
          <ControlTooltip label={t('fitWidth')}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('fitWidth')}
              onClick={() => {
                if (session.current) session.current.viewer.currentScaleValue = 'page-width'
              }}
            >
              <MoveHorizontal aria-hidden="true" />
            </Button>
          </ControlTooltip>
        </span>
      </div>
      <div ref={area} className="relative min-h-0 flex-1 bg-muted/40">
        <div ref={container} className="pdf-reader-container" data-pdf-container tabIndex={0}>
          <div ref={viewer} className="pdfViewer" />
        </div>
        {selected && (
          <SelectionTools
            readingSpeech={readingSpeech}
            openDictionary={openDictionary}
            askAssistant={askAssistant}
            key={`${selected.anchor.page}:${selected.anchor.text}:${selected.lookUp ? 1 : 0}`}
            anchor={selected.anchor}
            lookUp={selected.lookUp}
            source={source}
            left={selected.left}
            top={selected.top}
            onClose={() => {
              window.getSelection()?.removeAllRanges()
              setSelected(null)
            }}
          />
        )}
      </div>
    </div>
  )
}
