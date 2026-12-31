// The only place that loads pdf.js (0083). Documents are parsed in pdf.js's own
// worker; pages render with the text layer so text can be selected. PDF scripts,
// forms (XFA) and annotation editing are not enabled.
import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { PDFJS_DATA_URL } from '../../../../shared/contracts/reader'
import { utf16Prefix } from './text-limit'

GlobalWorkerOptions.workerSrc = workerUrl

export interface PdfSession {
  readonly viewer: PDFViewer
  readonly eventBus: EventBus
  readonly loading: PDFDocumentLoadingTask
  readonly document: Promise<PDFDocumentProxy>
  close(): void
}

// 0118: the text of one page, as its text layer has it, for the assistant.
export async function pageText(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  limit: number
): Promise<string> {
  const page = await pdf.getPage(pageNumber)
  const content = await page.getTextContent()
  let text = ''
  for (const item of content.items) {
    if (!('str' in item)) continue
    text += item.str + (item.hasEOL ? '\n' : '')
    if (text.length > limit) break
  }
  return utf16Prefix(text, limit)
}

// `container` must be absolutely positioned with a `.pdfViewer` child (pdf.js rule).
export function openPdf(
  url: string,
  container: HTMLDivElement,
  viewer: HTMLDivElement
): PdfSession {
  const eventBus = new EventBus()
  const linkService = new PDFLinkService({ eventBus })
  const pdfViewer = new PDFViewer({
    container,
    viewer,
    eventBus,
    linkService,
    // 1 = text layer on, so selections give real text.
    textLayerMode: 1,
    // Links are shown; form fields are not interactive.
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: AnnotationEditorType.DISABLE
  })
  linkService.setViewer(pdfViewer)
  // The app supplies character maps, Symbol and ZapfDingbats, image decoders
  // and colour profiles. Other missing standard fonts use system fonts.
  const loading = getDocument({
    url,
    cMapUrl: `${PDFJS_DATA_URL}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_DATA_URL}standard_fonts/`,
    useSystemFonts: true,
    wasmUrl: `${PDFJS_DATA_URL}wasm/`,
    iccUrl: `${PDFJS_DATA_URL}iccs/`,
    enableXfa: false
  })
  const document = loading.promise.then(async (pdf) => {
    pdfViewer.setDocument(pdf)
    linkService.setDocument(pdf)
    // Printed page numbers, when the PDF declares them; they differ from the
    // reader's page order in most textbooks.
    const labels = await pdf.getPageLabels().catch(() => null)
    if (labels) pdfViewer.setPageLabels(labels)
    return pdf
  })
  let previousWidth = container.clientWidth
  const resize = new ResizeObserver(() => {
    const width = container.clientWidth
    if (width === previousWidth) return
    previousWidth = width
    // Opening the dictionary changes the reader width. Keep an existing fit-width
    // choice responsive; a manual zoom retains its explicitly selected scale.
    if (pdfViewer.pagesCount && pdfViewer.currentScaleValue === 'page-width')
      pdfViewer.currentScaleValue = 'page-width'
  })
  resize.observe(container)
  return {
    viewer: pdfViewer,
    eventBus,
    loading,
    document,
    close() {
      resize.disconnect()
      void loading.destroy()
    }
  }
}
