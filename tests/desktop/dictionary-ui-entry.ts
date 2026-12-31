import { app, session, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import assert from 'node:assert/strict'
import { click, closeFolderTip, hearPages, recordClosingQuestions } from './ui'

// Dictionary smoke (0084): install the base pack from the dictionary page (the
// download is replaced by a generated JMdict file; conversion runs in the real
// worker thread), look words up, quit, and look up again after reopening.
const target = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_TEST_PHASE
const source = process.env.LINGO_CRAFT_TEST_PACK
// 'real' (run by hand, not in test:desktop) installs the full official file.
// 'mdx' (0085) imports a generated MDX dictionary into a profile that has the pack.
// 'manage' (0108) imports a second one and organizes both from the page.
// 'style' (0108) edits the remaining dictionary's display style.
if (
  !target ||
  !['install', 'reopen', 'real', 'mdx', 'manage', 'style'].includes(phase ?? '') ||
  !source
)
  throw new Error('Dictionary smoke requires isolated userData, a phase and a pack source')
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

const search = (window: BrowserWindow, text: string) =>
  js(
    window,
    `(() => { const input = document.querySelector('[data-dictionary-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
  )
const headwords = `Array.from(document.querySelectorAll('[data-entry-headword]')).map((h) => h.textContent)`

const frame = `document.querySelector('[data-dictionary-frame]')`
const inFrame = (code: string) =>
  `(() => { const doc = ${frame}?.contentDocument; return ${code} })()`

// 0085: import the generated dictionary with its MDD and CSS, then read an entry.
async function importAndRead(window: BrowserWindow, result: Record<string, unknown>) {
  await waitFor(window, `!!document.querySelector('[data-dictionary-import]')`)
  await click(window, '[data-dictionary-import]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-proposal]')`)
  result.proposal = await js(
    window,
    `document.querySelector('[data-dictionary-proposal]').innerText`
  )
  result.companions = await js(
    window,
    `Array.from(document.querySelectorAll('[data-dictionary-companion]')).map((box) => [box.dataset.dictionaryCompanion, box.getAttribute('aria-checked') === 'true', box.disabled])`
  )
  await click(window, '[data-dictionary-confirm]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-import-notice]')`)
  result.notice = await js(
    window,
    `document.querySelector('[data-dictionary-import-notice]').innerText`
  )
  // The list is read anew after the notice.
  await waitFor(
    window,
    `!!document.querySelector('[data-imported-dictionaries] ul')?.innerText.trim()`
  )
  result.list = await js(
    window,
    `document.querySelector('[data-imported-dictionaries] ul')?.innerText ?? ''`
  )
  await search(window, 'たべる')
  await waitFor(
    window,
    `!!document.querySelector('[data-dictionary-hits]') && ${headwords}[0] === '食べる'`
  )
  // The frame has loaded its CSS (from the package) and image (from the MDD).
  await waitFor(
    window,
    inFrame(
      `!!doc?.querySelector('.jc') && getComputedStyle(doc.querySelector('.jc')).color === 'rgb(1, 2, 3)' && doc.querySelector('img')?.naturalWidth === 1`
    )
  )
  result.frameText = await js(window, inFrame('doc.body.innerText'))
  result.sandbox = await js(window, `${frame}.getAttribute('sandbox')`)
  result.scriptRan = await js(window, `document.title.includes('hacked') || !!window.__hacked`)
  // The frame grows to fit its content.
  await waitFor(window, `${frame}.getBoundingClientRect().height > 40`, 5_000)
  result.frameHeight = await js(window, `${frame}.getBoundingClientRect().height`)
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, 'dictionary-mdx.png'), image.toPNG())
  // A cross-reference inside the entry looks the word up in the app.
  await js(window, inFrame(`doc.querySelector('a[href^="entry://"]').click()`))
  await waitFor(window, `document.querySelector('[data-dictionary-search]').value === '食べ物'`)
  await waitFor(window, inFrame(`(doc?.body?.innerText ?? '').includes('食物')`))
  // The new entry's frame takes clicks once it has loaded.
  await waitFor(window, `${frame}?.dataset.ready === 'true'`)
  // Other links do nothing (the page stays where it is).
  await js(window, inFrame(`doc.querySelector('a[href^="https://"]').click()`))
  await new Promise((resolve) => setTimeout(resolve, 300))
  result.afterExternal = await js(
    window,
    `location.href.startsWith('file:') && !!document.querySelector('[data-dictionary-page]')`
  )
  // A1: imported entries can be attached even when AI is not connected; no
  // provider request is made and the user gets the settings entry.
  await click(window, '[data-mdx-ai=explain]')
  await waitFor(
    window,
    `!!document.querySelector('[data-assistant-disconnected]') && !!document.querySelector('[data-assistant-context]')`
  )
  result.assistantContext = await js(
    window,
    `document.querySelector('[data-assistant-context]').textContent`
  )
  if (!String(result.assistantContext).includes('食べ物'))
    throw new Error('Wrong imported dictionary context')
  await js(
    window,
    `document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))`
  )
  await waitFor(window, `!document.querySelector('[data-assistant-panel]')`)
}

// Sets an input's value the way typing does (React sees the change).
const type = (window: BrowserWindow, selector: string, text: string) =>
  js(
    window,
    `(() => { const input = document.querySelector(${JSON.stringify(selector)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
  )
const hitOrder = `JSON.stringify(Array.from(document.querySelectorAll('[data-dictionary-hits]')).map((h) => h.dataset.dictionaryHits))`
const hitsAre = (titles: string[]) => `${hitOrder} === ${JSON.stringify(JSON.stringify(titles))}`
const row = (n: number) => `[data-dictionary-shelf] > li:nth-child(${n})`

// Screenshot of the "my dictionaries" card; checks that the card really paints
// in this theme (its background pixel matches its computed colour).
async function captureCard(window: BrowserWindow, name: string): Promise<void> {
  await js(
    window,
    `document.querySelector('[data-imported-dictionaries]').scrollIntoView({ block: 'center' })`
  )
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, name), image.toPNG())
  const sample = await js(
    window,
    `(()=>{const el=document.querySelector('[data-imported-dictionaries]'),r=el.getBoundingClientRect(),c=document.createElement('canvas').getContext('2d');c.fillStyle=getComputedStyle(el).backgroundColor;c.fillRect(0,0,1,1);return {x:r.right-8,y:r.top+8,viewport:innerWidth,rgb:[...c.getImageData(0,0,1,1).data].slice(0,3)}})()`
  )
  const scale = image.getSize().width / sample.viewport
  const pixel = image
    .crop({ x: Math.round(sample.x * scale), y: Math.round(sample.y * scale), width: 1, height: 1 })
    .toBitmap()
  const actual = [pixel[2], pixel[1], pixel[0]]
  assert.ok(
    actual.every((value, i) => Math.abs(value - sample.rgb[i]) <= 3),
    `card must paint: ${name} ${actual} vs ${sample.rgb}`
  )
}

async function openSettings(window: BrowserWindow, locale: string, theme: string) {
  await click(window, '[data-settings-language]')
  await click(window, `[data-language-option="${locale}"]`)
  await click(window, '[data-settings-theme]')
  await click(window, `[data-theme-option="${theme}"]`)
  await click(window, '[data-dictionary-navigation]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-bin-toggle]')`)
  await click(window, '[data-dictionary-bin-toggle]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-restore]')`)
}

// 0108: a second dictionary (same CSS as the first) is imported, then both are
// organized with the page's own controls; lookups follow at once.
async function manage(window: BrowserWindow, result: Record<string, unknown>) {
  const first = 'Lingo Craft synthetic fixture'
  const second = '第二词典'
  const notice = `document.querySelector('[data-dictionary-import-notice]')?.dataset.dictionaryImportNotice`
  // Screenshots show finished states, not fades.
  await window.webContents.insertCSS(
    '*,*::before,*::after { animation-duration:0s!important;transition-duration:0s!important;caret-color:transparent!important }'
  )
  await waitFor(window, `!!document.querySelector('[data-dictionary-import]')`)
  await click(window, '[data-dictionary-import]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-proposal]')`)
  await click(window, '[data-dictionary-confirm]')
  await waitFor(window, `${notice} === 'done'`)
  await waitFor(window, `document.querySelectorAll('[data-dictionary-shelf] > li').length === 2`)

  // Rename the new one (both start with the fixture's title).
  await click(window, `${row(2)} [data-dictionary-rename]`)
  await waitFor(window, `!!document.querySelector('[data-dictionary-name-input]')`)
  await type(window, '[data-dictionary-name-input]', ` ${second} `)
  await click(window, '[data-dictionary-name-save]')
  await waitFor(
    window,
    `document.querySelector('${row(2)}')?.dataset.importedDictionary === '${second}'`
  )

  await search(window, 'たべる')
  await waitFor(window, hitsAre([first, second]))
  result.orderBefore = JSON.parse(await js(window, hitOrder))
  // Move the second up: the results follow without searching again.
  await click(window, `${row(2)} [data-dictionary-move="up"]`)
  await waitFor(window, hitsAre([second, first]))
  result.orderAfterMove = JSON.parse(await js(window, hitOrder))
  // Stop using the first: only the second answers.
  await click(window, `${row(2)} [data-dictionary-use]`)
  await waitFor(window, hitsAre([second]))
  result.orderAfterDisable = JSON.parse(await js(window, hitOrder))
  result.disabledRow = await js(window, `document.querySelector('${row(2)}').innerText`)

  // Recycle bin: nothing is looked up in it; it can be restored.
  await click(window, `${row(1)} [data-dictionary-trash]`)
  await waitFor(window, `!!document.querySelector('[data-dictionary-bin]')`)
  await waitFor(window, hitsAre([]))
  for (const locale of ['zh-CN', 'en', 'ja'])
    for (const theme of ['light', 'dark']) {
      await openSettings(window, locale, theme)
      await captureCard(window, `dictionary-manage-${locale}-${theme}.png`)
    }
  await openSettings(window, 'zh-CN', 'light')
  result.binText = await js(window, `document.querySelector('[data-dictionary-bin]').innerText`)
  await click(window, '[data-dictionary-restore]')
  await waitFor(window, `document.querySelectorAll('[data-dictionary-shelf] > li').length === 2`)
  await search(window, 'たべる')
  await waitFor(window, hitsAre([second]))

  // Permanent deletion asks first; the shared CSS stays for the first dictionary.
  await click(window, `[data-imported-dictionary="${second}"] [data-dictionary-trash]`)
  await waitFor(window, `!!document.querySelector('[data-dictionary-bin-toggle]')`)
  await click(window, '[data-dictionary-bin-toggle]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-purge]')`)
  await click(window, '[data-dictionary-purge]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-purge-dialog]')`)
  result.purgeDialog = await js(
    window,
    `document.querySelector('[data-dictionary-purge-dialog]').innerText`
  )
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const dialog = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, 'dictionary-purge-dialog.png'), dialog.toPNG())
  await click(window, '[data-dictionary-purge-confirm]')
  await waitFor(window, `${notice} === 'done'`)
  result.purgeNotice = await js(
    window,
    `document.querySelector('[data-dictionary-import-notice]').innerText`
  )
  await waitFor(window, `!document.querySelector('[data-dictionary-bin]')`)
  result.shelfAfterPurge = await js(
    window,
    `Array.from(document.querySelectorAll('[data-dictionary-shelf] > li')).map((li) => [li.dataset.importedDictionary, li.dataset.dictionaryEnabled])`
  )
}

// Page errors and warnings; printed too when the scenario fails.
const consoleErrors: string[] = []

// Sets a textarea's value the way typing does.
const typeText = (window: BrowserWindow, selector: string, text: string) =>
  js(
    window,
    `(() => { const area = document.querySelector(${JSON.stringify(selector)}); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(area, ${JSON.stringify(text)}); area.dispatchEvent(new Event('input', { bubbles: true })) })()`
  )
// Picks a value in a shadcn/ui Select by its trigger and the option's data attribute.
async function choose(window: BrowserWindow, field: string, option: string) {
  await click(window, `[data-style-field="${field}"]`)
  await waitFor(window, `!!document.querySelector('[data-style-option="${option}"]')`)
  await click(window, `[data-style-option="${option}"]`)
  await waitFor(window, `!document.querySelector('[data-style-option="${option}"]')`)
}
const previewFrame = `document.querySelector('[data-style-preview] [data-dictionary-frame]')`
const inPreview = (code: string) =>
  `(() => { const doc = ${previewFrame}?.contentDocument; return ${code} })()`
const resultFrame = `document.querySelector('[data-dictionary-hits] [data-dictionary-frame]')`
const inResult = (code: string) =>
  `(() => { const doc = ${resultFrame}?.contentDocument; return ${code} })()`

async function openEditor(window: BrowserWindow) {
  await click(window, '[data-dictionary-style]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-style-editor]')`)
  await waitFor(window, `${previewFrame}?.dataset.ready === 'true'`)
  // It may take nothing while it reads what is stored.
  await waitFor(window, `!!document.querySelector('[data-style-mode="custom"]:not(:disabled)')`)
}
// One folder (0136), W1: typed CSS that is not saved goes only when the user throws it away.
async function closeEditor(window: BrowserWindow, unsaved?: 'thrown away') {
  await js(
    window,
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
  )
  if (unsaved) {
    const question = '[role="alertdialog"][data-state="open"]'
    await waitFor(window, `!!document.querySelector('${question}')`)
    await waitFor(window, `!!document.querySelector('[data-dictionary-style-editor]')`)
    await click(window, `${question} button:last-of-type`)
  }
  await waitFor(window, `!document.querySelector('[data-dictionary-style-editor]')`)
}

// 0108: the display style of the dictionary left from 'manage', edited in the
// panel, seen in the preview and in lookup results; user CSS reaches no network.
async function styleEditor(window: BrowserWindow, result: Record<string, unknown>) {
  const requests: string[] = []
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      requests.push(details.url)
      callback({ cancel: true })
    }
  )
  await window.webContents.insertCSS(
    '*,*::before,*::after { animation-duration:0s!important;transition-duration:0s!important;caret-color:transparent!important }'
  )
  // Use it again in lookups (it was turned off in 'manage').
  await waitFor(window, `!!document.querySelector('[data-dictionary-use]')`)
  await click(window, '[data-dictionary-use]')
  await waitFor(
    window,
    `document.querySelector('[data-dictionary-shelf] > li')?.dataset.dictionaryEnabled === 'true'`
  )
  await search(window, 'たべる')
  await waitFor(window, `${resultFrame}?.dataset.ready === 'true'`)

  await openEditor(window)
  await js(
    window,
    `(() => { const input = document.querySelector('[data-style-preview-word]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, '食べる'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
  )
  await waitFor(window, inPreview(`(doc?.body?.innerText ?? '').includes('吃')`))
  // Adjusted: bigger, colours follow the theme.
  await click(window, '[data-style-mode="adjusted"]')
  await choose(window, 'fontScale', '150')
  await waitFor(window, inPreview(`getComputedStyle(doc.body).zoom === '1.5'`))
  await choose(window, 'colors', 'theme')
  // Custom: a CSS file is read in, then edited; it tries to load an outside
  // image and to escape its style element.
  await click(window, '[data-style-mode="custom"]')
  await waitFor(window, `!!document.querySelector('[data-style-import-css]')`)
  await click(window, '[data-style-import-css]')
  await waitFor(window, `document.querySelector('[data-style-css]')?.value.includes('from-file')`)
  result.importedCss = await js(window, `document.querySelector('[data-style-css]').value`)
  await typeText(
    window,
    '[data-style-css]',
    `.jc { color: rgb(7, 8, 9) !important } .jc b { background-image: url(https://example.invalid/x.png) } </style><script>parent.__styleHacked = 1</script>`
  )
  await waitFor(
    window,
    inPreview(
      `!!doc?.querySelector('.jc') && getComputedStyle(doc.querySelector('.jc')).color === 'rgb(7, 8, 9)'`
    )
  )
  // The entry has a script of its own (blocked by the sandbox); the user's
  // never becomes an element: its text stays inside the user style, escaped.
  result.previewEscaped = await js(
    window,
    inPreview(
      `![...doc.querySelectorAll('script')].some((script) => script.textContent.includes('__styleHacked')) && doc.querySelector('style[data-user-style]').textContent.includes('<\\\\/style><script>')`
    )
  )
  result.styleScriptRan = await js(window, `!!window.__styleHacked`)
  // Closing without saving asks, then keeps nothing; each screenshot opens it in custom mode.
  await closeEditor(window, 'thrown away')
  for (const locale of ['zh-CN', 'en', 'ja'])
    for (const theme of ['light', 'dark']) {
      await click(window, '[data-settings-language]')
      await click(window, `[data-language-option="${locale}"]`)
      await click(window, '[data-settings-theme]')
      await click(window, `[data-theme-option="${theme}"]`)
      await click(window, '[data-dictionary-navigation]')
      await waitFor(window, `!!document.querySelector('[data-dictionary-style]')`)
      await openEditor(window)
      await click(window, '[data-style-mode="custom"]')
      await waitFor(window, `!!document.querySelector('[data-style-css]')`)
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      await new Promise((resolve) => setTimeout(resolve, 200))
      const image = await window.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true
      })
      writeFileSync(path.join(target!, `dictionary-style-${locale}-${theme}.png`), image.toPNG())
      await closeEditor(window)
    }
  // Back to Chinese and light; the editor reopens on the saved style (none yet),
  // so the draft is set again and saved.
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')
  await click(window, '[data-dictionary-navigation]')
  await waitFor(window, `!!document.querySelector('[data-dictionary-style]')`)
  await openEditor(window)
  await click(window, '[data-style-mode="custom"]')
  await waitFor(window, `!!document.querySelector('[data-style-css]')`)
  await choose(window, 'fontScale', '150')
  await choose(window, 'colors', 'theme')
  await typeText(
    window,
    '[data-style-css]',
    `.jc { color: rgb(7, 8, 9) !important } .jc b { background-image: url(https://example.invalid/x.png) }`
  )
  await click(window, '[data-style-save]')
  await waitFor(
    window,
    `document.querySelector('[data-style-notice]')?.dataset.styleNotice === 'done'`
  )
  result.saveNotice = await js(window, `document.querySelector('[data-style-notice]').innerText`)
  await closeEditor(window)

  // The lookup results use the saved style at once.
  await search(window, 'たべる')
  await waitFor(
    window,
    inResult(
      `!!doc?.querySelector('.jc') && getComputedStyle(doc.querySelector('.jc')).color === 'rgb(7, 8, 9)' && getComputedStyle(doc.body).zoom === '1.5'`
    )
  )
  result.lightFilter = await js(window, inResult(`getComputedStyle(doc.body).filter`))
  // Dark app: the entry follows (inverted), and paints dark.
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="dark"]')
  await click(window, '[data-dictionary-navigation]')
  await search(window, 'たべる')
  await waitFor(
    window,
    inResult(`!!doc?.body && getComputedStyle(doc.body).filter.includes('invert')`)
  )
  await js(window, `${resultFrame}.scrollIntoView({ block: 'center' })`)
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const dark = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, 'dictionary-style-result-dark.png'), dark.toPNG())
  const box = await js(
    window,
    `(() => { const r = ${resultFrame}.getBoundingClientRect(); return { x: r.right - 6, y: r.bottom - 6, viewport: innerWidth } })()`
  )
  const scale = dark.getSize().width / box.viewport
  const pixel = dark
    .crop({ x: Math.round(box.x * scale), y: Math.round(box.y * scale), width: 1, height: 1 })
    .toBitmap()
  result.darkPixel = [pixel[2], pixel[1], pixel[0]]
  // "Reset to default" only fills the editor; nothing changes until saved.
  await openEditor(window)
  await click(window, '[data-style-default]')
  await waitFor(
    window,
    `document.querySelector('[data-style-mode="original"]')?.getAttribute('aria-checked') === 'true'`
  )
  await closeEditor(window, 'thrown away')
  result.requests = requests
}

app
  .whenReady()
  .then(async () => {
    let fetches = 0
    hearPages((event) => {
      if (event.level === 'error' || event.level === 'warning')
        consoleErrors.push(`${event.message.slice(0, 300)} (${event.sourceId}:${event.lineNumber})`)
    })
    const window = await startDesktop({
      show: false,
      fetchPack: async () => {
        fetches++
        const body = readFileSync(source)
        return new Response(body, { headers: { 'content-length': String(body.length) } })
      },
      pickDictionary: async () => process.env.LINGO_CRAFT_TEST_MDX ?? null,
      pickDictionaryCss: async () => process.env.LINGO_CRAFT_TEST_CSS ?? null
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await waitFor(window, `!!document.querySelector('[data-dictionary-navigation]')`)
    await click(window, '[data-dictionary-navigation]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-page]')`)
    const result: Record<string, unknown> = { phase }
    if (phase === 'style') {
      await styleEditor(window, result)
      result.consoleErrors = consoleErrors
      writeFileSync(path.join(target, 'dictionary-style.json'), JSON.stringify(result, null, 2))
      app.quit()
      return
    }
    if (phase === 'manage') {
      await manage(window, result)
      result.consoleErrors = consoleErrors
      writeFileSync(path.join(target, 'dictionary-manage.json'), JSON.stringify(result, null, 2))
      app.quit()
      return
    }
    if (phase === 'mdx') {
      await importAndRead(window, result)
      result.consoleErrors = consoleErrors
      writeFileSync(path.join(target, 'dictionary-mdx.json'), JSON.stringify(result, null, 2))
      app.quit()
      return
    }
    if (phase === 'install' || phase === 'real') {
      await waitFor(window, `!!document.querySelector('[data-dictionary-install-button]')`)
      result.installText = await js(
        window,
        `document.querySelector('[data-dictionary-install]').innerText`
      )
      const started = Date.now()
      await click(window, '[data-dictionary-install-button]')
      // Record the progress lines the page shows while installing.
      const seen = new Set<string>()
      const deadline = Date.now() + 180_000
      while (!(await js(window, `!!document.querySelector('[data-dictionary-search]')`))) {
        if (Date.now() > deadline) throw new Error('Install did not finish')
        const line = await js(
          window,
          `document.querySelector('[data-dictionary-progress]')?.dataset.dictionaryProgress ?? ''`
        )
        if (line) seen.add(line)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      result.installMs = Date.now() - started
      result.stagesSeen = [...seen]
    } else {
      await waitFor(window, `!!document.querySelector('[data-dictionary-search]')`)
    }
    result.packLine = await js(window, `document.querySelector('[data-dictionary-pack]').innerText`)
    await search(window, 'タベル')
    await waitFor(window, `${headwords}[0] === '食べる'`)
    result.eat = await js(window, `document.querySelector('[data-dictionary-entry]').innerText`)
    result.eatHeadwords = await js(window, headwords)
    await search(window, 'てれび')
    await waitFor(window, `${headwords}[0] === 'テレビ'`)
    if (phase === 'real') {
      await search(window, 'にほん')
      await waitFor(window, `${headwords}.includes('日本')`)
      result.nihon = await js(window, `${headwords}.slice(0, 8)`)
    } else {
      await search(window, 'ない')
      await waitFor(window, `!!document.querySelector('[data-dictionary-empty]')`)
    }
    if (phase === 'install') {
      await search(window, 'たべ')
      await waitFor(window, `${headwords}.length === 3`)
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      await new Promise((resolve) => setTimeout(resolve, 200))
      const image = await window.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true
      })
      writeFileSync(path.join(target, 'dictionary.png'), image.toPNG())
      // Checking for updates with the same file changes nothing.
      await click(window, '[data-dictionary-update]')
      await waitFor(window, `!!document.querySelector('[data-dictionary-updated]')`)
      result.updated = await js(
        window,
        `document.querySelector('[data-dictionary-updated]').innerText`
      )
    }
    result.fetches = fetches
    result.consoleErrors = consoleErrors
    writeFileSync(path.join(target, `dictionary-${phase}.json`), JSON.stringify(result, null, 2))
    app.quit()
  })
  .catch((error) => {
    console.error(error, consoleErrors)
    app.exit(1)
  })
