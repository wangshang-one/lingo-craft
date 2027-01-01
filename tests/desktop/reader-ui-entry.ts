import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import { click, closeFolderTip, hearPages, recordClosingQuestions } from './ui'
import { chooseImportFiles, mediaOpener, originalMaterial } from './material-page-contract'

// Reading smoke (0083): open a real PDF and a WAV from the library page, move to
// page 3 and to 1 s, quit, and reopen at those positions. Test-only entry.
const target = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_TEST_PHASE
if (!target || !['read', 'reopen'].includes(phase ?? ''))
  throw new Error('Reader smoke requires isolated userData and a phase')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']

const js = (window: BrowserWindow, code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`Renderer script failed (${String(error)}): ${code}`)
  })

async function waitFor(window: BrowserWindow, condition: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await js(window, condition)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${condition}`)
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const libraryReady = `document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false' && !!document.querySelector('[data-import-menu]')`
const pageText = (page: number) =>
  `(document.querySelector('.page[data-page-number="${page}"] .textLayer')?.textContent ?? '')`
const pageRendered = (page: number) =>
  `!!document.querySelector('.page[data-page-number="${page}"] canvas') && ${pageText(page)}.length > 0`

async function screenshot(window: BrowserWindow, name: string): Promise<void> {
  // Hidden windows may need a first frame before capturing.
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await pause(200)
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, name), image.toPNG())
}

app
  .whenReady()
  .then(async () => {
    const consoleErrors: string[] = []
    hearPages((event) => {
      if (event.level === 'error' || event.level === 'warning')
        consoleErrors.push(event.message.slice(0, 300))
    })
    const window = await startDesktop({
      show: false,
      pickFiles: async () =>
        ['第一课/课本.pdf', '第一课/会话.wav'].map((file) => originalMaterial(target, file))
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await waitFor(window, libraryReady)
    const result: Record<string, unknown> = { phase }
    if (phase === 'read') await chooseImportFiles(window)
    await click(window, await mediaOpener(window, '课本.pdf'))
    await waitFor(window, `!!document.querySelector('[data-pdf-container] .page')`)
    result.pageTotal = await js(window, `document.querySelector('[data-page-total]').innerText`)
    // The reader opens at the top of the content area, not where the list was scrolled.
    result.headerVisible = await js(
      window,
      `(() => { const r = document.querySelector('[data-reader-back]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.getElementById('library').scrollTop === 0 })()`
    )
    if (phase === 'read') {
      await waitFor(window, pageRendered(1))
      result.page1 = await js(window, pageText(1))
      result.label1 = await js(
        window,
        `document.querySelector('[data-reader-page-label]')?.innerText ?? null`
      )
      // Go to page 3 through the page number box.
      await js(
        window,
        `(() => { const input = document.querySelector('[data-page-input]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, '3'); input.dispatchEvent(new Event('input', { bubbles: true })); input.form.requestSubmit() })()`
      )
      await waitFor(window, `document.querySelector('[data-page-input]').value === '3'`)
      await waitFor(window, pageRendered(3))
      result.page3 = await js(window, pageText(3))
      result.label3 = await js(
        window,
        `document.querySelector('[data-reader-page-label]')?.innerText ?? null`
      )
      await screenshot(window, 'reader-pdf.png')
      // Let the position save, then leave the reader.
      await pause(1200)
      await click(window, '[data-reader-back]')
      await waitFor(window, `!document.querySelector('[data-reader]')`)
      // The page cannot reach files that are not registered, or outside the data folders.
      result.blocked = await js(
        window,
        `Promise.all(['lingo-asset://asset/not-registered', 'lingo-asset://asset/..%2F..%2Fdata%2Flibrary.sqlite', 'lingo-asset://pdfjs/..%2F..%2Fmain%2Findex.js', 'lingo-asset://pdfjs/cmaps/..%2F..%2Findex.html'].map((url) => fetch(url).then((r) => r.status, () => 'refused')))`
      )
    } else {
      // Reopened where the last session stopped.
      await waitFor(window, `document.querySelector('[data-page-input]').value === '3'`)
      await waitFor(window, pageRendered(3))
      result.restoredPage = await js(window, `document.querySelector('[data-page-input]').value`)
      await click(window, '[data-reader-back]')
      await waitFor(window, `!document.querySelector('[data-reader]')`)
    }
    await click(window, await mediaOpener(window, '会话.wav'))
    await waitFor(window, `document.querySelector('[data-audio-player]')?.readyState >= 1`)
    result.duration = await js(window, `document.querySelector('[data-audio-player]').duration`)
    if (phase === 'read') {
      await js(window, `document.querySelector('[data-audio-player]').currentTime = 1.4`)
      await waitFor(window, `!document.querySelector('[data-audio-player]').seeking`)
      await pause(1200)
      await screenshot(window, 'reader-audio.png')
    } else {
      await waitFor(window, `document.querySelector('[data-audio-player]').currentTime > 0.5`)
      result.restoredTime = await js(
        window,
        `document.querySelector('[data-audio-player]').currentTime`
      )
    }
    result.consoleErrors = consoleErrors
    writeFileSync(path.join(target, `reader-${phase}.json`), JSON.stringify(result, null, 2))
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
