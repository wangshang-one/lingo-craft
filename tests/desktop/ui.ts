import assert from 'node:assert/strict'
import { appendFileSync, existsSync, writeFileSync as writeOnce } from 'node:fs'
import { writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import {
  app,
  dialog,
  type BrowserWindow,
  type Event,
  type MessageBoxOptions,
  type WebContentsConsoleMessageEventParams
} from 'electron'

const delay = (ms = 80): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function ready(window: BrowserWindow, condition: string): Promise<void> {
  // Ends as soon as the condition holds; the length is for a computer with other work to do.
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(condition)) return
    await delay(25)
  }
  throw new Error(`UI condition timed out: ${condition}`)
}

// Suspend the real page's JavaScript. Main can still receive Windows messages and the IPC
// handler for saving cannot receive a reply until the debugger resumes the page.
export async function pausePage(
  window: BrowserWindow,
  beforePause = ''
): Promise<() => Promise<void>> {
  const debuggerSession = window.webContents.debugger
  debuggerSession.attach()
  await debuggerSession.sendCommand('Debugger.enable')
  await new Promise<void>((resolve, reject) => {
    const onMessage = (_event: unknown, method: string) => {
      if (method !== 'Debugger.paused') return
      debuggerSession.off('message', onMessage)
      resolve()
    }
    debuggerSession.on('message', onMessage)
    void window.webContents.executeJavaScript(`${beforePause}\ndebugger; true`).catch(reject)
  })
  return async () => {
    await debuggerSession.sendCommand('Debugger.resume')
    debuggerSession.detach()
  }
}

// Windows refuses a file for a moment after something else had it open or deleted it. That is no
// result of a test.
export const writeFileSync: typeof writeOnce = (...input) => {
  for (let attempt = 0; ; attempt++)
    try {
      return writeOnce(...input)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt === 40 || (code !== 'EPERM' && code !== 'EBUSY')) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
}

export async function click(window: BrowserWindow, selector: string): Promise<void> {
  const point = await window.webContents.executeJavaScript(
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if(!element)throw new Error('Missing click target: '+${JSON.stringify(selector)}); element.scrollIntoView({block:'center'}); const r = element.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`
  )
  const zoom = window.webContents.getZoomFactor()
  const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) }
  window.webContents.sendInputEvent({
    type: 'mouseDown',
    button: 'left',
    clickCount: 1,
    ...position
  })
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
  await delay()
}

// What the pages report, from their first moment on: called before `startDesktop`, which comes
// back only when the page is loaded and may have failed already.
export type PageMessage = Pick<
  Event<WebContentsConsoleMessageEventParams>,
  'level' | 'message' | 'sourceId' | 'lineNumber'
>
export function hearPages(hear: (message: PageMessage) => void): void {
  app.on('browser-window-created', (_event, { webContents }) => {
    if (webContents.getURL())
      hear({ level: 'error', message: 'The page was heard too late', sourceId: '', lineNumber: 0 })
    webContents.on('console-message', hear)
  })
}

// The question at closing (0136, decision 8.1) is a window of the system: nobody would answer it
// here, and the user of this computer would see it. The test leaves the program, and
// scripts/smoke.ts tells the question: these runs save everything before they close.
export function recordClosingQuestions(target: string): void {
  dialog.showMessageBox = (async (...args: unknown[]) => {
    const { message } = args.at(-1) as MessageBoxOptions
    appendFileSync(path.join(target, 'closing-questions.txt'), `${message}\n`)
    return { response: 1, checkboxChecked: false }
  }) as typeof dialog.showMessageBox
}

// One folder (0136): the first start with a chosen folder says once that the folder is to stay
// on this computer. Nothing else can be pressed before it is closed.
export async function closeFolderTip(window: BrowserWindow): Promise<void> {
  await ready(window, "localStorage.getItem('folder-offline-tip') === 'shown'")
  await delay()
  if (
    await window.webContents.executeJavaScript("!!document.querySelector('[data-folder-notice]')")
  )
    await click(window, '[data-folder-dismiss]')
  await ready(window, "!document.querySelector('[data-folder-notice]')")
}

// A real right-click (0115: the notes list's menu), then the menu item.
export async function menu(window: BrowserWindow, target: string, item: string): Promise<void> {
  const point = await window.webContents.executeJavaScript(
    `(() => { const element = document.querySelector(${JSON.stringify(target)}); if(!element)throw new Error('Missing menu target: '+${JSON.stringify(target)}); element.scrollIntoView({block:'center'}); const r = element.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`
  )
  const zoom = window.webContents.getZoomFactor()
  const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) }
  window.webContents.sendInputEvent({
    type: 'mouseDown',
    button: 'right',
    clickCount: 1,
    ...position
  })
  window.webContents.sendInputEvent({
    type: 'mouseUp',
    button: 'right',
    clickCount: 1,
    ...position
  })
  await ready(window, `!!document.querySelector(${JSON.stringify(item)})`)
  await click(window, item)
}

// A real mouse drag (0116: the floating assistant's header and edges).
export async function drag(
  window: BrowserWindow,
  selector: string,
  dx: number,
  dy: number
): Promise<void> {
  const point = await window.webContents.executeJavaScript(
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if(!element)throw new Error('Missing drag target: '+${JSON.stringify(selector)}); const r = element.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`
  )
  const zoom = window.webContents.getZoomFactor()
  const at = (step: number) => ({
    x: Math.round((point.x + (dx * step) / 4) * zoom),
    y: Math.round((point.y + (dy * step) / 4) * zoom)
  })
  window.webContents.sendInputEvent({ type: 'mouseMove', ...at(0) })
  await delay(30)
  window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at(0) })
  for (let step = 1; step <= 4; step++) {
    await delay(30)
    window.webContents.sendInputEvent({
      type: 'mouseMove',
      button: 'left',
      modifiers: ['leftbuttondown'],
      ...at(step)
    })
  }
  await delay(30)
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at(4) })
  await delay()
}

async function button(window: BrowserWindow, label: string): Promise<void> {
  await window.webContents.executeJavaScript(
    `Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`
  )
  await ready(
    window,
    `document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false'`
  )
}

// One folder (0136), decisions 4 and 5: without a library the choice stands in place of notes and
// words, choosing only looks at the folder, and nothing changes before the user has answered. What
// follows an answer (a restart) is shown by the group folder.
export async function verifyLibrarySelection(
  window: BrowserWindow,
  fixture: string
): Promise<void> {
  // The test host injects a deterministic folder picker; no real native dialog opens.
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  const nothing = async () => {
    assert.equal((await js('window.library.current()')).library, null)
    const { root, library } = await js('window.folder.status()')
    assert.deepEqual({ root, library }, { root: null, library: null })
    assert.equal(existsSync(path.join(fixture, 'Lingo Craft')), false)
  }
  assert.equal(await js("!!document.querySelector('[data-library-choose]')"), false)
  assert.equal(await js("!!document.querySelector('.library-stats')"), false)
  assert.equal(await js("!!document.querySelector('[data-slot=sidebar-footer]')"), false)
  assert.equal(
    await js("document.querySelector('[data-library-choose-first]').checkVisibility()"),
    true
  )
  await click(window, '[data-notes-navigation]')
  await ready(window, "!!document.querySelector('[data-folder-page=choice]')")
  assert.equal(await js("!!document.querySelector('[data-notes-page]')"), false)
  await click(window, '[data-files-navigation]')
  assert.equal(await js("document.querySelector('[data-files-navigation]').ariaExpanded"), 'true')
  await click(window, '[data-files-choose]') // cancel while browsing Notes
  await delay(300)
  assert.equal(await js("!!document.querySelector('[data-folder-offer]')"), false)
  assert.equal(await js("document.querySelector('[data-notes-navigation]').ariaCurrent"), 'page')
  await nothing()
  await click(window, '[data-files-choose]') // the populated fixture, looked at and left
  await ready(window, "!!document.querySelector('[data-folder-offer=start-or-wait]')")
  assert.equal(await js("document.querySelector('[data-folder-target]').textContent"), fixture)
  await click(window, '[data-folder-cancel]')
  await ready(window, "!document.querySelector('[data-folder-offer]')")
  await nothing()
  await click(window, '[data-library-choose-first]') // a folder that is not there
  await ready(window, "!!document.querySelector('[data-folder-reason=missing]')")
  await click(window, '[data-folder-cancel]')
  await ready(window, "!document.querySelector('[data-folder-offer]')")
  await nothing()
}

// The same with a library in use: a folder that cannot be opened leaves the list as it is.
export async function verifyRefusedFolder(window: BrowserWindow): Promise<void> {
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  await click(window, '[data-library-choose]')
  await ready(window, "!!document.querySelector('[data-folder-reason=missing]')")
  await click(window, '[data-folder-cancel]')
  await ready(window, "!document.querySelector('[data-folder-offer]')")
  assert.equal((await js('window.library.current()')).library.files.length, 2)
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 2)
}

export async function verifyLayout(
  window: BrowserWindow,
  target: string,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  await js("document.querySelector('[data-settings-theme]').click()")
  await delay()
  await js("document.querySelector('[data-theme-option=light]').click()")
  await delay()
  await js("document.querySelector('[data-library-navigation-page]').click()")
  await delay()
  assert.equal(
    await js("document.querySelector('#assistant-trigger').getAttribute('aria-expanded')"),
    'false'
  )
  assert.equal(await js("document.querySelector('[data-slot=sidebar]').dataset.variant"), 'sidebar')
  const standardGroups = [
    '[data-language=japanese]',
    '[data-language=english]',
    '[data-settings-navigation]'
  ]
  for (const selector of standardGroups) {
    assert.equal(await js(`document.querySelector('${selector}').ariaExpanded`), 'true')
    await click(window, selector)
  }
  const primaryRows = () =>
    js(`(() => {
    const menu = document.querySelector('[data-sidebar=content] nav > [data-sidebar=menu]')
    const origin = document.querySelector('[data-sidebar=header]').getBoundingClientRect().top
    return [...menu.querySelectorAll(':scope > li > [data-sidebar=menu-button]')]
      .map(row => {
        const box = row.getBoundingClientRect()
        return [box.top - origin, box.height]
      })
  })()`)
  assert.deepEqual(
    await primaryRows(),
    Array.from({ length: 7 }, (_, index) => [72 + 36 * index, 32])
  )
  for (const selector of standardGroups) {
    await click(window, selector)
  }
  const childRows = await js(`(() => {
    const rows = document.querySelectorAll('[data-study-page], [data-settings-navigation] ~ div [data-sidebar=menu-sub-button]')
    return [...rows].map(row => ({
      height: row.getBoundingClientRect().height,
      labelLeft: row.firstElementChild.getBoundingClientRect().left,
      fontSize: getComputedStyle(row).fontSize,
      hasIcon: Boolean(row.querySelector('svg'))
    }))
  })()`)
  assert.deepEqual(
    childRows,
    // Six study pages and six settings pages (0132 removed Usage, 0137 added About).
    Array.from({ length: 12 }, () => ({
      height: 28,
      labelLeft: 41,
      fontSize: '14px',
      hasIcon: false
    }))
  )
  // 2026-11-16: the breadcrumb is the only place showing where the user is. A
  // top-level page has no group before it, and the page title is not shown again.
  assert.equal(
    await js('document.querySelector(\'[aria-label="当前位置"]\').textContent.trim()'),
    '资料库'
  )
  assert.equal(
    await js(
      "Array.from(document.querySelectorAll('[data-page-header] h1')).every(h => { const r = h.getBoundingClientRect(); return r.width <= 1 && r.height <= 1 })"
    ),
    true
  )
  // sidebar-11 Files uses the same live library snapshot as the central page.
  await click(window, '[data-files-navigation]')
  await click(window, '[data-folder-path="入门"]')
  assert.equal(
    await js("document.querySelector('[data-folder-path=\"入门\"]').getAttribute('aria-pressed')"),
    'true'
  )
  await ready(window, '!!document.querySelector(\'[data-file-path="入门/第 1 课.pdf"]\')')
  assert.equal(
    await js(
      'Array.from(document.querySelectorAll("[data-file-path] span")).every(name => name.scrollWidth <= name.clientWidth + 1)'
    ),
    true,
    'short fixture filenames fit in the expanded sidebar'
  )
  await click(window, '[data-file-path="入门/第 1 课.pdf"]')
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 1)
  assert.equal(await js("document.querySelector('tbody tr').dataset.selected"), 'true')
  assert.match(await js("document.querySelector('tbody').textContent"), /第 1 课.pdf/)
  await capture('files-navigation.png')
  await click(window, '[data-files-navigation]')
  assert.equal(await js("document.querySelector('[data-files-navigation]').ariaExpanded"), 'false')
  assert.equal(await js("document.querySelector('[data-file-path]').checkVisibility()"), false)
  assert.equal(await js("document.querySelector('tbody tr').dataset.selected"), 'true')
  await click(window, '[data-files-navigation]')
  assert.equal(await js("document.querySelector('[data-files-navigation]').ariaExpanded"), 'true')
  // Current-page styling must not leak from a retained file selection into settings.
  await click(window, '[data-settings-language]')
  assert.equal(
    await js("document.querySelectorAll('[data-library-navigation] [data-active=true]').length"),
    0
  )
  assert.match(
    await js("document.querySelector('[data-slot=breadcrumb-page]').textContent"),
    /界面语言/
  )
  assert.equal(
    await js(
      "document.querySelector('[data-library-navigation-page]').getAttribute('aria-current')"
    ),
    null
  )
  // The library has its own entry in the navigation, beside Dictionary and Notes.
  await click(window, '[data-library-navigation-page]')
  assert.equal(await js("document.querySelector('.library-page').parentElement.hidden"), false)
  assert.equal(
    await js(
      "document.querySelector('[data-library-navigation-page]').getAttribute('aria-current')"
    ),
    'page'
  )
  assert.equal(await js("document.querySelector('tbody tr').dataset.selected"), 'true')
  assert.equal(
    await js(
      "document.querySelector('[data-file-path=\"入门/第 1 课.pdf\"]').getAttribute('aria-current')"
    ),
    'page'
  )
  await click(window, '#assistant-trigger')
  await click(window, '[data-assistant-close]')
  assert.equal(
    await js(
      "document.querySelector('[data-file-path=\"入门/第 1 课.pdf\"]').getAttribute('aria-pressed')"
    ),
    'true'
  )
  await click(window, '[data-library-root]')
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 2)
  await click(window, '[aria-label="收起文件夹 入门"]')
  assert.equal(
    await js('document.querySelector(\'[data-file-path="入门/第 1 课.pdf"]\') === null'),
    true
  )
  // Exercise category filters and Unicode input through the actual React input handler.
  await button(window, '音频')
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 1)
  assert.match(await js("document.querySelector('tbody').textContent"), /mp3/)
  await button(window, 'PDF')
  await js('document.querySelector(\'input[aria-label="搜索资料"]\').focus()')
  await window.webContents.insertText('第 1 课')
  await ready(
    window,
    "document.querySelector('input').value === '第 1 课' && document.querySelectorAll('tbody tr').length === 1"
  )
  await js("window.__libraryNode = document.querySelector('.library-page'); true")
  for (const language of ['japanese', 'english']) {
    for (const section of ['courses', 'vocabulary', 'grammar']) {
      const page = `${language}/${section}`
      await click(window, `[data-study-page="${page}"]`)
      await ready(window, `!!document.querySelector('[data-study-content="${page}"]')`)
      assert.equal(
        await js(
          "document.querySelectorAll('[data-library-navigation] [data-active=true]').length"
        ),
        0
      )
      assert.equal(
        await js(
          `document.querySelector('[data-study-page="${page}"]').getAttribute('aria-current')`
        ),
        'page'
      )
      // 0086: Japanese words is a real page now; the other sections are placeholders.
      assert.match(
        await js("document.querySelector('[data-study-content]').textContent"),
        page === 'japanese/vocabulary' ? /生词与摘录/ : /内容与学习功能尚未接入/
      )
      assert.match(
        await js('document.querySelector(\'[aria-label="当前位置"]\').textContent'),
        language === 'japanese' ? /日语/ : /英语/
      )
      assert.equal(await js("document.querySelector('.library-page').parentElement.hidden"), true)
      if (page === 'japanese/courses' || page === 'english/grammar')
        await capture(`language-${language}.png`)
    }
  }
  await click(window, '[data-library-navigation-page]')
  assert.equal(await js("document.querySelector('.library-page').parentElement.hidden"), false)
  assert.equal(await js("window.__libraryNode === document.querySelector('.library-page')"), true)
  assert.equal(await js("document.querySelector('input').value"), '第 1 课')
  assert.equal(
    await js("document.querySelector('[data-filter][aria-checked=true]').textContent"),
    'PDF'
  )
  // 0116: closed, the top-right button reads "AI" beside its icon.
  assert.equal(await js("document.querySelector('#assistant-trigger').textContent.trim()"), 'AI')
  // The open/close icon stays in the same place when the panel opens.
  const iconAt = (selector: string) =>
    js(
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { right: innerWidth - r.right, middle: r.top + r.height / 2 } })()`
    )
  const closedIcon = await iconAt('#assistant-trigger svg')
  // The right panel holds the assistant; the round button hides while it is open.
  await click(window, '#assistant-trigger')
  await ready(window, '!!document.querySelector(\'[aria-label="调整助手宽度"]\')')
  await ready(
    window,
    "!!document.querySelector('#assistant-panel[data-assistant-mode=side]') && !document.querySelector('#assistant-trigger')"
  )
  const openIcon = await iconAt('[data-assistant-close] svg')
  assert.ok(
    Math.abs(openIcon.right - closedIcon.right) <= 1 &&
      Math.abs(openIcon.middle - closedIcon.middle) <= 1,
    `the button jumps: ${JSON.stringify({ closedIcon, openIcon })}`
  )
  // There is no round button at the bottom right any more.
  assert.equal(await js("!!document.querySelector('[data-assistant-open]')"), false)
  // The panel runs the full height of the window; its own button closes it,
  // and the top-right button is not shown meanwhile.
  assert.equal(await js("!!document.querySelector('#assistant-trigger')"), false)
  const column = await js(
    "(() => { const r = document.querySelector('#assistant-panel').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: innerHeight } })()"
  )
  assert.ok(column.top <= 1 && column.bottom >= column.height - 1, JSON.stringify(column))
  assert.equal(
    await js("document.querySelector('[data-assistant-close]').getAttribute('aria-expanded')"),
    'true'
  )
  await capture('wide-light-tools.png')
  // Pop out to a floating window and dock again.
  await click(window, '[data-assistant-mode-toggle=float]')
  await ready(
    window,
    "!!document.querySelector('[data-assistant-panel][data-assistant-mode=float]') && !document.querySelector('#assistant-panel') && !document.querySelector('[aria-label=\"调整助手宽度\"]')"
  )
  // Open as a floating window: the top-right button shows its icon only.
  assert.equal(await js("document.querySelector('#assistant-trigger').textContent.trim()"), '')
  // Moved by its header, resized from its left edge; remembered when let go.
  const box = (): Promise<{ x: number; y: number; width: number; height: number }> =>
    js(
      "(() => { const r = document.querySelector('[data-assistant-float]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()"
    )
  const first = await box()
  await drag(window, '[data-assistant-header]', -120, -40)
  const moved = await box()
  assert.ok(Math.abs(moved.x - (first.x - 120)) <= 1, `moved ${first.x} -> ${moved.x}`)
  assert.ok(Math.abs(moved.y - Math.max(8, first.y - 40)) <= 1, `moved ${first.y} -> ${moved.y}`)
  assert.deepEqual([moved.width, moved.height], [first.width, first.height])
  await drag(window, '[data-assistant-resize=w]', -80, 0)
  const widened = await box()
  assert.ok(Math.abs(widened.width - (moved.width + 80)) <= 1, `widened ${widened.width}`)
  assert.ok(Math.abs(widened.x + widened.width - (moved.x + moved.width)) <= 1, 'right edge kept')
  const stored = JSON.parse(await js("localStorage.getItem('lingo-craft.assistant-layout-v1')"))
  assert.equal(stored.mode, 'float')
  assert.ok(
    Math.abs(stored.float.x - widened.x) <= 1 && Math.abs(stored.float.width - widened.width) <= 1
  )
  await capture('wide-light-float.png')
  // Closed and opened again, it comes back where it was.
  await click(window, '[data-assistant-close]')
  assert.equal(await js('document.activeElement.id'), 'assistant-trigger')
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-float]')")
  const reopened = await box()
  assert.ok(Math.abs(reopened.x - widened.x) <= 1 && Math.abs(reopened.width - widened.width) <= 1)
  await click(window, '[data-assistant-mode-toggle=side]')
  await ready(window, "!!document.querySelector('#assistant-panel[data-assistant-mode=side]')")
  assert.equal(
    JSON.parse(await js("localStorage.getItem('lingo-craft.assistant-layout-v1')")).mode,
    'side'
  )
  const widthBefore = await js(
    "document.querySelector('#assistant-panel').getBoundingClientRect().width"
  )
  await js('document.querySelector(\'[aria-label="调整助手宽度"]\').focus()')
  for (let i = 0; i < 4; i++) {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Left' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Left' })
  }
  await delay()
  const resized = await js(
    "document.querySelector('#assistant-panel').getBoundingClientRect().width"
  )
  assert.ok(resized > widthBefore, `splitter did not resize: ${widthBefore} -> ${resized}`)
  const handle = await js(
    `(() => { const r = document.querySelector('[aria-label="调整助手宽度"]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`
  )
  window.webContents.sendInputEvent({ type: 'mouseMove', ...handle })
  await delay(30)
  window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...handle })
  await delay(30)
  window.webContents.sendInputEvent({
    type: 'mouseMove',
    button: 'left',
    modifiers: ['leftbuttondown'],
    x: handle.x + 30,
    y: handle.y,
    movementX: 30,
    movementY: 0
  })
  await delay(30)
  window.webContents.sendInputEvent({
    type: 'mouseUp',
    button: 'left',
    clickCount: 1,
    x: handle.x + 30,
    y: handle.y
  })
  await delay()
  assert.ok(
    (await js("document.querySelector('#assistant-panel').getBoundingClientRect().width")) < resized
  )
  const dragged = await js(
    "document.querySelector('#assistant-panel').getBoundingClientRect().width"
  )
  // The width is remembered once let go; opening and closing alone writes nothing.
  const storedLayout = await js("localStorage.getItem('lingo-craft.assistant-layout-v1')")
  assert.ok(Math.abs(JSON.parse(storedLayout).sideWidth - dragged) <= 2, storedLayout)
  // Escape in a page field is the field's own: the docked assistant stays.
  await js('document.querySelector(\'input[aria-label="搜索资料"]\').focus()')
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await delay()
  assert.equal(await js("!!document.querySelector('#assistant-panel')"), true)
  // Escape inside the assistant closes it and returns the focus to the button.
  await js("document.querySelector('[data-assistant-input]').focus()")
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await ready(window, "!document.querySelector('#assistant-panel')")
  assert.equal(await js('document.activeElement.id'), 'assistant-trigger')
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('#assistant-panel')")
  assert.equal(await js("localStorage.getItem('lingo-craft.assistant-layout-v1')"), storedLayout)
  await click(window, '[data-assistant-close]')
  assert.equal(await js('document.activeElement.id'), 'assistant-trigger')
  await click(window, '#assistant-trigger')
  assert.ok(
    Math.abs(
      (await js("document.querySelector('#assistant-panel').getBoundingClientRect().width")) -
        dragged
    ) < 3
  )
  // Toggle navigation with keyboard; center page must keep the same DOM and state.
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'b', modifiers: ['control'] })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'b', modifiers: ['control'] })
  await delay(250)
  assert.equal(await js("document.querySelector('[data-slot=sidebar]').dataset.state"), 'collapsed')
  assert.deepEqual(
    await primaryRows(),
    Array.from({ length: 7 }, (_, index) => [56 + 36 * index, 32])
  )
  await capture('wide-collapsed.png')
  await click(window, '[data-sidebar=trigger]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option=dark]')
  await click(window, '[data-library-navigation-page]')
  await delay()
  assert.equal(await js("document.documentElement.classList.contains('dark')"), true)
  await capture('wide-dark-tools.png')
  await click(window, '[data-assistant-close]')
  // Refresh sees a new file and keeps the active filter/query.
  const snapshot = await js('window.library.current()')
  const extraFile = path.join(snapshot.library.root, 'refresh.pdf')
  await writeFile(extraFile, 'test fixture only')
  await button(window, '刷新')
  assert.equal((await js('window.library.current()')).library.files.length, 3)
  await unlink(extraFile)
  await button(window, '刷新')
  // Min window and zoom: tools become a modal sheet with Escape/focus return.
  window.setSize(860, 600)
  await delay(250)
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[role=dialog][data-assistant-mode=sheet]')")
  const minimumTools = await js(
    `(() => { const d = document.querySelector('[role=dialog]'); const r = d.getBoundingClientRect(); return {state:d.dataset.state, x:r.x, width:r.width, viewport:innerWidth} })()`
  )
  assert.equal(minimumTools.state, 'open')
  assert.ok(minimumTools.width > 200 && minimumTools.x < minimumTools.viewport)
  const closeSize = await js(`(() => {
    const r = document.querySelector('[role=dialog] [data-assistant-close]').getBoundingClientRect();
    return {width:r.width,height:r.height};
  })()`)
  assert.ok(closeSize.width >= 32 && closeSize.height >= 32)
  await capture('minimum-dark-tools.png')
  assert.equal(
    await js(
      "document.querySelector('#library').scrollWidth <= document.querySelector('#library').clientWidth + 1"
    ),
    true
  )
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await ready(
    window,
    "document.querySelector('#assistant-trigger').getAttribute('aria-expanded') === 'false'"
  )
  await capture('minimum-after-close.png')
  await delay(350)
  assert.equal(await js('document.activeElement.id'), 'assistant-trigger')
  assert.equal(await js("window.__libraryNode === document.querySelector('.library-page')"), true)
  assert.equal(await js("document.querySelector('input').value"), '第 1 课')
  assert.equal(
    await js("document.querySelector('[data-filter][aria-checked=true]').textContent"),
    'PDF'
  )
  await js("document.querySelector('[data-settings-theme]').click()")
  await delay()
  await js("document.querySelector('[data-theme-option=light]').click()")
  await delay()
  await js("document.querySelector('[data-library-navigation-page]').click()")
  await capture('minimum-light.png')
  window.webContents.setZoomFactor(1.25)
  await delay(250)
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth + 1'), true)
  await click(window, '[data-sidebar=trigger]')
  await ready(window, "!!document.querySelector('[role=dialog]')")
  await capture('zoom-navigation.png')
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await delay(350)
  await ready(window, "!document.querySelector('[role=dialog]')")
  assert.equal(await js("document.activeElement.getAttribute('data-sidebar')"), 'trigger')
  await capture('minimum-zoom.png')
  window.webContents.setZoomFactor(1)
  await js("document.querySelector('input').focus(); document.querySelector('input').select()")
  await window.webContents.insertText('不存在的资料')
  await ready(window, "document.querySelector('.empty')?.textContent.includes('没有匹配的资料')")
  // Reload tests recent directory + saved theme (UI query is intentionally session-only).
  await js("localStorage.setItem('lingo-craft.theme', 'dark')")
  await new Promise<void>((resolve) => {
    window.webContents.once('did-finish-load', () => resolve())
    window.webContents.reload()
  })
  await ready(
    window,
    "document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false'"
  )
  assert.equal((await js('window.library.current()')).library.files.length, 2)
  assert.equal(await js("document.documentElement.classList.contains('dark')"), true)
  await writeFile(
    path.join(target, 'ui-checks.json'),
    JSON.stringify(
      {
        passed: true,
        widthBefore,
        resized,
        minimumTools,
        checks: [
          'japanese-english/course-vocabulary-grammar/navigation-and-library-state',
          'sidebar-07/files-tree/folder-scope/file-selection',
          'current-page-highlight/file-selection-retained',
          'selection/cancel/empty/error',
          'filters/Unicode-search',
          'tabs/keyboard',
          'splitter/width-restore',
          'sidebar-shortcut',
          'theme/reload',
          'refresh',
          'min-window/sheet/Escape/focus',
          'sheet-close-hit-area',
          'zoom/mobile-navigation',
          'library-state-preserved'
        ]
      },
      null,
      2
    )
  )
}
