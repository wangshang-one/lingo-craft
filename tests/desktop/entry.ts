import { app, type BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import { chooseImportFiles, mediaOpener } from './material-page-contract'
import {
  closeFolderTip,
  click,
  hearPages,
  ready,
  verifyLayout,
  verifyLibrarySelection,
  verifyRefusedFolder
} from './ui'
import { verifyLocalization, verifyLocalizedError } from './localization'
import { verifyThemes } from './theme'
import { verifyPresentation } from './presentation'
import assert from 'node:assert/strict'

const target = process.env.LINGO_CRAFT_TEST_DATA
if (!target) throw new Error('Desktop tests require isolated userData')
// Without a library the choice of the folder stands in place of the list (0136, decision 5).
const chosen = process.env.LINGO_CRAFT_TEST_CHOSEN === 'true'
const settled = chosen
  ? "document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false'"
  : "!!document.querySelector('[data-folder-page=choice]')"
// Hidden CI windows do not need GPU acceleration; keep this out of production.
app.disableHardwareAcceleration()
app.setPath('userData', target)
// OS language simulation stays in the isolated test host, never in production.
app.getPreferredSystemLanguages = () =>
  JSON.parse(process.env.LINGO_CRAFT_TEST_LANGUAGES ?? '["zh-CN"]')

async function waitForLibrary(window: BrowserWindow): Promise<void> {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(settled)) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Library UI did not become ready')
}

async function capture(window: BrowserWindow, name = 'screenshot.png'): Promise<void> {
  // Reloads discard injected CSS. Restore it before capturing theme/focus states.
  await window.webContents.insertCSS(
    '* { animation: none !important; transition: none !important; }'
  )
  window.webContents.invalidate()
  // The first hidden capture wakes the compositor; allow the next frame to paint portals.
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 150))
  // DOM readiness can precede a compositor frame for a hidden window.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const screenshot = await window.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true
      })
      if (screenshot.isEmpty()) throw new Error('Empty screenshot')
      await writeFile(path.join(target!, name), screenshot.toPNG())
      return
    } catch (error) {
      if (attempt === 2) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

app
  .whenReady()
  .then(async () => {
    const fixture = process.env.LINGO_CRAFT_TEST_FIXTURE
    if (!fixture) throw new Error('Desktop tests require an isolated fixture')
    const missing = path.join(fixture, 'missing')
    const selections = chosen ? [missing] : [null, fixture, missing]
    const pickerLocales: (string | undefined)[] = []
    const rendererErrors: string[] = []
    hearPages((event) => {
      // Chromium reports a resize observer pass deferred to the next frame as an
      // error; it is benign. Since 0133 the assistant stays docked while the
      // window narrows, and its pixel limits move with the width (spec D9).
      if (
        event.level === 'error' &&
        !/^ResizeObserver loop completed with undelivered notifications\.?$/.test(event.message)
      )
        rendererErrors.push(event.message)
    })
    const window = await startDesktop({
      show: false,
      pickFiles: async () =>
        ['入门/第 1 课.pdf', '入门/01-01.mp3'].map((file) => path.join(fixture, file)),
      pickDirectory: async (locale) => {
        pickerLocales.push(locale)
        return selections.shift() ?? null
      }
    })
    window.webContents.setBackgroundThrottling(false)
    if (chosen) await closeFolderTip(window)
    // Name the failing renderer script instead of Electron's generic message.
    const execute = window.webContents.executeJavaScript.bind(window.webContents)
    window.webContents.executeJavaScript = (code: string, gesture?: boolean) =>
      execute(code, gesture).catch((error: unknown) => {
        throw new Error(`Renderer script failed (${String(error)}): ${code.slice(0, 400)}`)
      })
    await window.webContents.insertCSS(
      '* { animation: none !important; transition: none !important; }'
    )
    await waitForLibrary(window)
    if (path.basename(target) === 'library') {
      await chooseImportFiles(window)
      await mediaOpener(window, '第 1 课.pdf')
      await mediaOpener(window, '01-01.mp3')
    }
    if (path.basename(target) === 'missing') {
      await click(window, '[data-settings-folder]')
      await ready(window, "!!document.querySelector('[data-folder-status=folderMissing]')")
    }
    assert.equal(
      await window.webContents.executeJavaScript(
        "!!document.querySelector('.startup-placeholder')"
      ),
      false,
      'React replaces the initial startup feedback'
    )
    if (path.basename(target) === 'empty') {
      const timeOrigin = await window.webContents.executeJavaScript('performance.timeOrigin')
      await window.webContents.executeJavaScript('location.reload()')
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(
        await window.webContents.executeJavaScript('performance.timeOrigin'),
        timeOrigin,
        'Ordinary build keeps its original navigation/reload restriction'
      )
    }
    const result = await window.webContents.executeJavaScript(
      `(async () => ({ title: document.title, text: document.body.innerText, locale: document.documentElement.lang, snapshot: await window.library.current(), nodeExposed: typeof window.require !== 'undefined' }))()`
    )
    await writeFile(path.join(target, 'smoke.json'), JSON.stringify(result, null, 2))
    await capture(window)
    if (path.basename(target) === 'empty') await verifyLibrarySelection(window, fixture)
    if (path.basename(target) === 'library') {
      await verifyRefusedFolder(window)
      await verifyLayout(window, target, (name) => capture(window, name))
      selections.length = 0
      await verifyLocalization(window, target, (name) => capture(window, name))
      // Compared at the end by scripts/smoke.ts, so that it hides nothing of what follows.
      await writeFile(path.join(target, 'picker-locales.json'), JSON.stringify(pickerLocales))
      await verifyThemes(window, target, (name) => capture(window, name))
      await verifyPresentation(window, target, (name) => capture(window, name))
    }
    if (path.basename(target) === 'missing') await verifyLocalizedError(window)
    await ready(window, settled)
    if (rendererErrors.length) throw new Error(rendererErrors.join('\n'))
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
