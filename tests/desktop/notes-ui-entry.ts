import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'

// M3 smoke: write a note in the real app, quit normally, reopen and read it back;
// and show the "unavailable" state when the database cannot be opened. Test-only.
const target = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_TEST_PHASE
if (!target || !['write', 'reopen', 'unavailable'].includes(phase ?? ''))
  throw new Error('Notes smoke requires isolated userData and a phase')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
// Fixed UI language for text assertions; never in production.
app.getPreferredSystemLanguages = () => ['zh-CN']

const TITLE = '第一课 · Notes'
const BODY = 'こんにちは、笔记 😀'
const js = (window: BrowserWindow, code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`Renderer script failed (${String(error)}): ${code}`)
  })
const text = (selector: string) =>
  `(document.querySelector(${JSON.stringify(selector)})?.innerText ?? '')`

async function openNotes(window: BrowserWindow): Promise<void> {
  await ready(window, `!!document.querySelector('[data-notes-navigation]')`)
  await click(window, '[data-notes-navigation]')
  await ready(window, `!!document.querySelector('[data-notes-page]')`)
}

async function waitFor(window: BrowserWindow, condition: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await js(window, condition)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${condition}`)
}

app
  .whenReady()
  .then(async () => {
    const window = await startDesktop({ show: false })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await openNotes(window)
    const result: Record<string, unknown> = { phase }
    if (phase === 'unavailable') {
      await waitFor(window, `!!document.querySelector('[data-notes-unavailable]')`)
      result.unavailableText = await js(window, text('[data-notes-unavailable]'))
      result.newButton = await js(window, `!!document.querySelector('[data-new-note]')`)
    } else if (phase === 'write') {
      await waitFor(window, `!!document.querySelector('[data-new-note]')`)
      await click(window, '[data-new-note]')
      await waitFor(window, `!!document.querySelector('[data-note-editor] .ProseMirror')`)
      await js(window, `document.querySelector('[data-note-editor] input').focus()`)
      window.webContents.insertText(TITLE)
      await js(window, `document.querySelector('[data-note-editor] .ProseMirror').focus()`)
      window.webContents.insertText(BODY)
      await waitFor(
        window,
        `document.querySelector('[data-note-save-state]')?.dataset.noteSaveState === 'saved' &&
         ${text('[data-notes-list]')}.includes(${JSON.stringify(TITLE)})`
      )
      // Keep typing after the first save: the same note is updated, not duplicated.
      window.webContents.insertText('！')
      await waitFor(
        window,
        `document.querySelector('[data-note-save-state]')?.dataset.noteSaveState === 'saved' &&
         document.querySelector('[data-note-editor] .ProseMirror').innerText.endsWith('！')`
      )
      await new Promise((resolve) => setTimeout(resolve, 900))
      await waitFor(
        window,
        `document.querySelector('[data-note-save-state]')?.dataset.noteSaveState === 'saved'`
      )
      result.listed = await js(window, `document.querySelectorAll('[data-note-id]').length`)
      // Type and quit at once, before the autosave delay: the edit must still be kept.
      window.webContents.insertText('？')
      await waitFor(
        window,
        `document.querySelector('[data-note-editor] .ProseMirror').innerText.endsWith('？')`
      )
    } else {
      await waitFor(window, `${text('[data-notes-list]')}.includes(${JSON.stringify(TITLE)})`)
      result.listed = await js(window, `document.querySelectorAll('[data-note-id]').length`)
      await click(window, '[data-note-id]')
      await waitFor(window, `!!document.querySelector('[data-note-editor] .ProseMirror')`)
      result.title = await js(window, `document.querySelector('[data-note-editor] input').value`)
      result.body = await js(window, text('[data-note-editor] .ProseMirror'))
      result.state = await js(
        window,
        `document.querySelector('[data-note-save-state]').dataset.noteSaveState`
      )
      // Hidden windows may need a first frame before capturing.
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      await new Promise((resolve) => setTimeout(resolve, 200))
      const image = await window.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true
      })
      writeFileSync(path.join(target, 'notes.png'), image.toPNG())
    }
    writeFileSync(path.join(target, `notes-${phase}.json`), JSON.stringify(result, null, 2))
    // Normal quit: the database thread closes cleanly (no app.exit shortcut).
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
