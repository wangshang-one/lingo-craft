import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import { click, closeFolderTip, recordClosingQuestions } from './ui'

// M5 smoke: register files from the library page, quit, move one on disk, confirm
// the move in the app and import a file from outside the folder. Test-only entry.
const target = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_TEST_PHASE
const importFile = process.env.LINGO_CRAFT_TEST_IMPORT
if (!target || !['register', 'relocate'].includes(phase ?? '') || !importFile)
  throw new Error('Resources smoke requires isolated userData, a phase and an import file')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']

const js = (window: BrowserWindow, code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`Renderer script failed (${String(error)}): ${code}`)
  })

async function waitFor(window: BrowserWindow, condition: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await js(window, condition)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${condition}`)
}

const libraryReady = `document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false' && !!document.querySelector('[data-import-files]')`
const unregisteredCount = `document.querySelectorAll('[data-unregistered]').length`

let chosen = [importFile]

app
  .whenReady()
  .then(async () => {
    const window = await startDesktop({
      show: false,
      pickFiles: async () => chosen
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await waitFor(window, libraryReady)
    const result: Record<string, unknown> = { phase }
    if (phase === 'register') {
      result.before = await js(window, unregisteredCount)
      await click(window, '[data-register-all]')
      await waitFor(
        window,
        `${unregisteredCount} === 0 && !!document.querySelector('[data-registration-notice]')`
      )
      result.notice = await js(
        window,
        `document.querySelector('[data-registration-notice]').innerText`
      )
    } else {
      await waitFor(window, `!!document.querySelector('[data-relocate="归档/a.pdf"]')`)
      result.missingBefore = await js(
        window,
        `document.querySelector('[data-missing-resources]').innerText`
      )
      await click(window, '[data-relocate="归档/a.pdf"]')
      await waitFor(
        window,
        `!document.querySelector('[data-missing-resources]') && ${unregisteredCount} === 0`
      )
      await click(window, '[data-import-files]')
      await waitFor(
        window,
        `document.body.innerText.includes('outside.pdf') && ${unregisteredCount} === 0 && (document.querySelector('[data-registration-notice]')?.innerText ?? '').includes('导入的资料')`
      )
      result.notice = await js(
        window,
        `document.querySelector('[data-registration-notice]').innerText`
      )
      // What became of each chosen file: from outside, in the folder already, of no use, none chosen.
      const { library } = await js(window, 'window.library.current()')
      const inside = path.join(library.root, '第一册', 'b.mp3')
      // Registered elsewhere (by the other computer) while the page still offers the button.
      writeFileSync(path.join(library.root, '第一册', 'late.pdf'), 'late')
      chosen = [inside]
      await click(window, '[data-import-files]')
      await waitFor(
        window,
        `${unregisteredCount} === 1 && !document.querySelector('[data-import-files]').disabled`
      )
      const elsewhere = await js(
        window,
        `(async () => {
          const button = document.querySelector('[data-register-all]')
          document.querySelector('[data-registration-notice]')?.setAttribute('data-old', '')
          const result = await window.resources.register(['第一册/late.pdf'])
          button.click()
          return result
        })()`
      )
      await waitFor(
        window,
        `!!document.querySelector('[data-registration-notice]:not([data-old])') && ${unregisteredCount} === 0`
      )
      result.already = {
        elsewhere,
        notice: await js(window, `document.querySelector('[data-registration-notice]').innerText`)
      }
      // Two names that differ only in their Unicode form: the program can register one of them.
      const twins = ['\u304c.pdf', '\u304b\u3099.pdf'].map((name) =>
        path.join(library.root, '第二册', name)
      )
      mkdirSync(path.dirname(twins[0]))
      for (const twin of twins) writeFileSync(twin, 'one of two')
      const notices: Record<string, string | null> = {}
      for (const [what, files] of Object.entries({
        inside: [inside],
        mixed: [importFile, inside, `${importFile}.txt`],
        unsupported: [`${importFile}.txt`],
        unregistered: [twins[1]],
        partly: twins,
        none: []
      })) {
        chosen = files
        await js(
          window,
          `document.querySelector('[data-registration-notice]')?.setAttribute('data-old', '')`
        )
        await click(window, '[data-import-files]')
        await waitFor(window, `!document.querySelector('[data-old]')`)
        await waitFor(window, `!document.querySelector('[data-import-files]').disabled`)
        await new Promise((resolve) => setTimeout(resolve, 500))
        notices[what] = await js(
          window,
          `document.querySelector('[data-registration-notice]')?.innerText ?? null`
        )
      }
      // By the button too: the row of the other file stays, and the page says so.
      await js(
        window,
        `document.querySelector('[data-registration-notice]')?.setAttribute('data-old', '')`
      )
      await click(window, '[data-register-all]')
      await waitFor(
        window,
        `!!document.querySelector('[data-registration-notice]:not([data-old])')`
      )
      notices.all = await js(
        window,
        `document.querySelector('[data-registration-notice]').innerText`
      )
      result.left = await js(window, unregisteredCount)
      result.notices = notices
    }
    writeFileSync(path.join(target, `resources-${phase}.json`), JSON.stringify(result, null, 2))
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
