import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserWindow, IpcMain } from 'electron'
import { updatesChannels } from '../../src/shared/contracts/updates'
import {
  githubRelease,
  installedIn,
  inTemp,
  newest,
  partsFor,
  putFiles,
  running,
  serve,
  until,
  updatedFiles,
  zipIn,
  type Route
} from '../update-fixture'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'
import { launchDesktop, project, stageDesktop, trialApp } from './update-desktop-fixture'

// The pages of the updates (docs/architecture/release.md): the real program and its updater
// against a server on 127.0.0.1 whose answer the test changes, with a window that is not shown.

const REPOSITORY = 'https://github.com/wangshang-one/lingo-craft'
const LOCALES = ['zh-CN', 'en', 'ja'] as const
type Locale = (typeof LOCALES)[number]
const MODES = ['preview', 'asked', 'by-itself', 'ready-before'] as const
interface Settings {
  mode: (typeof MODES)[number]
  profile: string
  roaming: string
  home: string
  program: string
  feed: string
  project: string
  pictures: string
  completed: string
}

const FOOT = '[data-slot=sidebar-footer]'
const LINE = FOOT + ' [data-update-ready][role=status]'
const LOOK = '[data-update-look]'
const ANSWER = '[data-update-answer][role=status]'
const UNUSED = ['not-installed', 'no-answer', 'not-ours', 'damaged', 'disk']

const LICENCE: Record<Locale, { name: string; source: string; notices: string }> = {
  'zh-CN': {
    name: '许可证：GNU AGPL 3.0 或更高版本',
    source: '源代码',
    notices: '第三方组件许可证'
  },
  en: {
    name: 'Licence: GNU AGPL 3.0 or later',
    source: 'Source',
    notices: 'Third-party licences'
  },
  ja: {
    name: 'ライセンス：GNU AGPL 3.0 以降',
    source: 'ソースコード',
    notices: 'サードパーティのライセンス'
  }
}

const WORDS: Record<Locale, Record<string, RegExp>> = {
  'zh-CN': {
    looking: /正在检查更新/,
    current: /最新版本/,
    ready: /1\.10\.0.*下次启动/,
    'not-installed': /此处无法使用更新/,
    'no-answer': /未从 GitHub 收到有效响应.*稍后再试/,
    'not-ours': /无法确认.*正确的更新.*没有使用/,
    damaged: /无法确认.*正确的更新.*没有使用/,
    disk: /剩余空间/,
    stays: /当前版本保持不变/,
    preview: /开发预览.*更新/,
    close: /请先关闭 Lingo Craft/
  },
  en: {
    looking: /Looking for updates/,
    current: /newest version/,
    ready: /Version 1\.10\.0 is ready\. It is used at the next start\./,
    'not-installed': /Updates are not available here/,
    'no-answer': /No usable answer came from GitHub.*later/,
    'not-ours': /could not be confirmed.*right update.*not used/,
    damaged: /could not be confirmed.*right update.*not used/,
    disk: /free space/,
    stays: /present version stays/,
    preview: /preview.*no updates/,
    close: /Close Lingo Craft before/
  },
  ja: {
    looking: /更新を確認しています/,
    current: /最新のバージョン/,
    ready: /1\.10\.0.*次に起動/,
    'not-installed': /ここでは更新機能を利用できません/,
    'no-answer': /GitHub から有効な応答がありません.*しばらくして/,
    'not-ours': /正しい更新.*確認できなかった.*使用しませんでした/,
    damaged: /正しい更新.*確認できなかった.*使用しませんでした/,
    disk: /空き容量/,
    stays: /今のバージョンはそのまま/,
    preview: /開発プレビュー.*更新/,
    close: /Lingo Craft を閉じて/
  }
}

const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`

function pageOf(window: BrowserWindow) {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const press = (selector: string) => click(window, selector)
  const holds = (condition: string) => ready(window, condition)
  return {
    js,
    press,
    holds,
    text: (selector: string): Promise<string> => js(`${q(selector)}.textContent`),
    has: (selector: string): Promise<boolean> => js(`!!${q(selector)}`),
    async language(locale: Locale) {
      await press('[data-settings-language]')
      await press(`[data-language-option="${locale}"]`)
      await holds(`document.documentElement.lang === ${JSON.stringify(locale)}`)
    },
    async theme(theme: 'light' | 'dark') {
      await press('[data-settings-theme]')
      await press(`[data-theme-option="${theme}"]`)
      await holds(
        `document.documentElement.classList.contains('dark') === ${String(theme === 'dark')}`
      )
    },
    async about() {
      await press('[data-settings-about]')
      await holds(`!!${q('[data-about-page] [data-about-version]')}`)
    },
    async sidebar(state: 'expanded' | 'collapsed') {
      await press('[data-sidebar=trigger]')
      await holds(`${q('[data-slot=sidebar]')}.dataset.state === ${JSON.stringify(state)}`)
      await delay(300) // its width moves for 200 ms
    },
    async picture(file: string) {
      const options = { stayHidden: true, stayAwake: true }
      // A hidden window hands out the frame before the last change at first.
      await window.webContents.capturePage(undefined, options)
      await delay(250)
      const image = await window.webContents.capturePage(undefined, options)
      writeFileSync(file, image.toPNG())
    }
  }
}
type PageUnderTest = ReturnType<typeof pageOf>

async function answerWith(settings: Settings, scenario: string) {
  const { origin } = new URL(settings.feed)
  assert.ok((await fetch(origin + '/scenario/' + scenario)).ok)
}

async function samePage(page: PageUnderTest, locale: Locale) {
  const text = await page.text('[data-about-page]')
  assert.match(text, /Lingo Craft/)
  assert.ok(text.includes(LICENCE[locale].name), text)
  assert.equal(await page.text('[data-about-open=source]'), LICENCE[locale].source)
  assert.equal(await page.text('[data-about-open=notices]'), LICENCE[locale].notices)
  assert.match(text, WORDS[locale].close)
  assert.ok((await page.text('[data-about-version]')).includes(running))
  assert.equal(await page.js(`${q('[data-settings-about]')}.getAttribute('aria-current')`), 'page')
  assert.equal(
    await page.js(
      `${q('[data-settings-folder]')}.closest('li').nextElementSibling.contains(${q('[data-settings-about]')})`
    ),
    true,
    'About stands after Folder'
  )
}

// The two places, with what opens them written down.
async function openPlaces(page: PageUnderTest, opened: string[], places: string[]) {
  for (const [index, what] of ['source', 'notices'].entries()) {
    await page.press(`[data-about-open=${what}]`)
    await until(what + ' was not opened', () => opened.length > index)
  }
  assert.deepEqual(opened, places)
}

async function preview(page: PageUnderTest, settings: Settings, opened: string[]) {
  assert.deepEqual(await page.js('window.updates.state()'), {
    version: running,
    installed: false,
    ready: null
  })
  assert.deepEqual(await page.js('window.updates.look()'), {
    kind: 'failed',
    reason: 'not-installed'
  })
  for (const locale of LOCALES) {
    await page.language(locale)
    await page.about()
    await samePage(page, locale)
    assert.match(await page.text('[data-about-page]'), WORDS[locale].preview)
    assert.equal(await page.has(LOOK), false, 'the preview has no button')
    assert.equal(await page.has(ANSWER), false)
    assert.equal(await page.has(FOOT), false)
    await page.picture(path.join(settings.pictures, `preview-${locale}.png`))
  }
  await openPlaces(page, opened, [REPOSITORY, path.join(settings.project, 'docs', 'licenses')])
}

async function tells(page: PageUnderTest, locale: Locale, code: string) {
  await page.holds(`${q(ANSWER)}?.dataset.updateAnswer === ${JSON.stringify(code)}`)
  assert.equal(await page.js(`${q(LOOK)}.disabled`), code === 'looking', 'the button: ' + code)
  const said = await page.text(ANSWER)
  assert.match(said, WORDS[locale][code], locale + ' ' + code)
  assert.doesNotMatch(said, WORDS[locale].preview)
  assert.equal(
    WORDS[locale].stays.test(said),
    UNUSED.includes(code),
    locale + ' ' + code + ': whether the present version stays'
  )
}

async function beginLook(page: PageUnderTest, settings: Settings, locale: Locale) {
  await answerWith(settings, 'held')
  await page.press(LOOK)
  await tells(page, locale, 'looking')
}

async function look(page: PageUnderTest, settings: Settings, locale: Locale, scenario: string) {
  await beginLook(page, settings, locale)
  await answerWith(settings, scenario)
  await tells(page, locale, scenario)
}

async function leftDuringLook(page: PageUnderTest, settings: Settings, locale: Locale) {
  const leave = async () => {
    await page.press('[data-settings-folder]')
    await page.holds(`!${q('[data-about-page]')}`)
  }
  for (const scenario of ['current', 'no-answer']) {
    await beginLook(page, settings, locale)
    await leave()
    await page.about()
    await tells(page, locale, 'looking')
    await answerWith(settings, scenario)
    await tells(page, locale, scenario)

    await beginLook(page, settings, locale)
    await leave()
    await answerWith(settings, scenario)
    // Joins the look that runs, or comes after it: the answer of the user is there by then.
    await page.js('window.updates.look()')
    await page.about()
    await tells(page, locale, scenario)
  }
}

// The program is no longer an installed one: the updater itself says so, at once.
async function notInstalled(page: PageUnderTest, settings: Settings, locale: Locale) {
  const marker = path.join(settings.program, 'Update.exe')
  await rename(marker, marker + '.away')
  try {
    await page.press(LOOK)
    await tells(page, locale, 'not-installed')
  } finally {
    await rename(marker + '.away', marker)
  }
}

async function callFails(page: PageUnderTest, ipcMain: IpcMain, locale: Locale) {
  ipcMain.removeHandler(updatesChannels.look)
  ipcMain.handle(updatesChannels.look, () => {
    throw new Error('The test lets the call of a look fail')
  })
  await page.press(LOOK)
  await tells(page, locale, 'no-answer')
}

// Something else has the name of the folder in which a look writes.
async function withoutPlace(program: string, run: () => Promise<void>) {
  const place = path.join(program, 'update')
  await rm(place, { recursive: true, force: true })
  await writeFile(place, 'no folder')
  try {
    await run()
  } finally {
    await unlink(place)
  }
}

async function asked(page: PageUnderTest, settings: Settings, opened: string[]) {
  // The look of the start fails too. It is over with this one, or is this one.
  assert.deepEqual(await page.js('window.updates.look()'), { kind: 'failed', reason: 'no-answer' })
  for (const locale of LOCALES) {
    await page.language(locale)
    await page.about()
    await samePage(page, locale)
    if (locale === LOCALES[0])
      assert.equal(await page.text(ANSWER), '', 'nothing is said of a look that began by itself')
    else await tells(page, locale, 'disk') // the last answer, in the language of now
    for (const scenario of ['current', 'no-answer', 'not-ours', 'damaged'])
      await look(page, settings, locale, scenario)
    await notInstalled(page, settings, locale)
    await withoutPlace(settings.program, () => look(page, settings, locale, 'disk'))
    assert.equal(await page.has(FOOT), false, 'no line while no version is ready')
  }
  await leftDuringLook(page, settings, 'ja')
  for (const locale of LOCALES) {
    await page.language(locale)
    await page.about()
    await look(page, settings, locale, 'ready')
    await page.holds(`!!${q(LINE)}`)
    assert.equal(await page.text(LINE), await page.text(ANSWER))
  }
  assert.deepEqual(await page.js('window.updates.state()'), {
    version: running,
    installed: true,
    ready: newest
  })
  await openPlaces(page, opened, [
    REPOSITORY + '/tree/v' + running,
    path.join(settings.project, 'docs', 'licenses')
  ])
}

const PAGES = [
  '[data-library-navigation-page]',
  '[data-dictionary-navigation]',
  '[data-notes-navigation]',
  '[data-study-page="japanese/vocabulary"]',
  '[data-study-page="english/grammar"]',
  '[data-settings-language]',
  '[data-settings-theme]',
  '[data-settings-speech]',
  '[data-settings-ai]',
  '[data-settings-folder]',
  '[data-settings-about]'
]

async function narrowSidebar(page: PageUnderTest, window: BrowserWindow, locale: Locale) {
  await page.sidebar('collapsed')
  const words = await page.text(LINE)
  assert.match(words, WORDS[locale].ready)
  const seen = await page.js(`(() => {
    const line = ${q(LINE)}
    const box = line.getBoundingClientRect()
    return {
      icon: line.querySelector('svg').getBoundingClientRect().width,
      words: line.querySelector('span').getBoundingClientRect().width,
      right: box.right,
      sidebar: ${q('[data-slot=sidebar-container]')}.getBoundingClientRect().right,
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2)
    }
  })()`)
  assert.equal(seen.icon, 16)
  assert.ok(seen.words <= 1 && seen.right <= seen.sidebar, JSON.stringify(seen))
  for (const x of [seen.x - 1, seen.x])
    window.webContents.sendInputEvent({ type: 'mouseMove', x, y: seen.y })
  await page.holds(
    `document.getElementById(${q(LINE)}.getAttribute('aria-describedby'))?.textContent === ${JSON.stringify(words)}`
  )
}

async function byItself(page: PageUnderTest, settings: Settings, window: BrowserWindow) {
  assert.equal(await page.has(FOOT), false, 'no line while the look of the start goes on')
  await answerWith(settings, 'ready')
  await page.holds(`!!${q(LINE)}`)
  for (const selector of PAGES) {
    await page.press(selector)
    assert.equal(await page.js(`${q(LINE)}?.checkVisibility()`), true, selector)
    assert.ok((await page.text(LINE)).includes(newest), selector)
  }
  assert.equal(await page.has(FOOT + ' button'), false)
  assert.equal(await page.text(ANSWER), '', 'the page answers only who has asked')
  for (const locale of LOCALES)
    for (const theme of ['light', 'dark'] as const) {
      await page.language(locale)
      await page.theme(theme)
      await page.about()
      assert.match(await page.text(LINE), WORDS[locale].ready)
      await page.picture(path.join(settings.pictures, `about-${locale}-${theme}.png`))
      await narrowSidebar(page, window, locale)
      await page.picture(path.join(settings.pictures, `narrow-${locale}-${theme}.png`))
      window.webContents.sendInputEvent({ type: 'mouseMove', x: 600, y: 400 })
      await page.sidebar('expanded')
    }
}

// Unpacked before this start, and the look of the start finds nothing.
async function readyBefore(page: PageUnderTest) {
  await page.holds(`!!${q(LINE)}`)
  assert.ok((await page.text(LINE)).includes(newest))
  await page.about()
  assert.equal(await page.text(ANSWER), '')
}

async function inElectron() {
  const settings: Settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { ipcMain, shell } = await import('electron')
  const { claimSingleInstance, startDesktop } = await import('../../src/main/bootstrap')
  recordClosingQuestions(settings.profile)
  // The program is not packed here: its version and its place are those of the trial.
  app.getVersion = () => running
  app.getAppPath = () => settings.project
  const opened: string[] = []
  shell.openPath = async (folder) => {
    opened.push(folder)
    return ''
  }
  assert.ok(claimSingleInstance())
  await app.whenReady()
  const window = await startDesktop({
    show: false,
    programFolders: [settings.program],
    update: settings.mode === 'preview' ? null : partsFor(settings.program, settings.feed),
    openExternal: async (address) => void opened.push(address)
  })
  assert.equal(window.isVisible(), false)
  window.webContents.setBackgroundThrottling(false)
  await closeFolderTip(window)
  const page = pageOf(window)
  await page.holds(`!!${q('[data-settings-about]')}`)
  if (settings.mode === 'preview') await preview(page, settings, opened)
  else if (settings.mode === 'asked') {
    await asked(page, settings, opened)
    await callFails(page, ipcMain, 'ja')
  } else if (settings.mode === 'by-itself') await byItself(page, settings, window)
  else await readyBefore(page)
  writeFileSync(settings.completed, settings.mode, { flag: 'wx' })
  window.close()
}

function routesFor(bytes: Buffer): Record<string, Route> {
  const wrongDigest = { version: newest, size: bytes.length, sha512: '0'.repeat(128) }
  return {
    current: githubRelease(bytes, { version: running }),
    ready: githubRelease(bytes),
    'no-answer': (_url, response) => void response.writeHead(404).end(),
    'not-ours': githubRelease(bytes, { list: '{}' }),
    damaged: githubRelease(bytes, { list: JSON.stringify(wrongDigest) }),
    disk: githubRelease(bytes)
  }
}

// /scenario/<name> changes what the server answers from now on. While it is `held`, requests wait.
function switchable(routes: Record<string, Route>, first: string): Route {
  let now = first
  const waiting: (() => void)[] = []
  const answer: Route = (url, response, origin) => {
    if (now === 'held') waiting.push(() => answer(url, response, origin))
    else routes[now](url, response, origin)
  }
  return (url, response, origin) => {
    const name = /^\/scenario\/(.+)$/.exec(url)?.[1]
    if (!name) return answer(url, response, origin)
    now = name
    response.end()
    for (const go of waiting.splice(0)) go()
  }
}

async function trial(root: string, entry: string, mode: Settings['mode'], bytes: Buffer) {
  const own = path.join(root, mode)
  const home = path.join(own, 'electron')
  const program = await installedIn(own)
  if (mode === 'ready-before') await putFiles(path.join(program, 'app-' + newest), updatedFiles)
  const libraryRoot = path.join(own, 'trial library')
  const library = randomUUID()
  await putFiles(libraryRoot, {
    'Lingo Craft/vault.json': JSON.stringify({ layout: 2, library })
  })
  await putFiles(path.join(home, 'profile'), {
    'folder.json': JSON.stringify({ format: 2, root: libraryRoot, library, former: [] })
  })
  const completed = path.join(own, 'completed.txt')
  const pictures = path.join(project, '.test-output', 'about')
  await mkdir(pictures, { recursive: true })
  const first = mode === 'by-itself' ? 'held' : 'no-answer'
  await serve(switchable(routesFor(bytes), first), async (feed) => {
    const child = await launchDesktop(home, entry, {
      mode,
      program,
      feed,
      project,
      pictures,
      completed
    })
    try {
      await child.finish('the pages of the updates did not end: ' + mode, 180_000)
      assert.ok(existsSync(completed), 'Electron ended before the checks: ' + child.output())
      console.log('The pages of the updates, ' + mode + ': ok')
    } finally {
      await child.dispose()
    }
  })
}

// Build first, then npm exec -- tsx tests/desktop/update-about.ts [preview|asked|by-itself|ready-before]
async function runner() {
  const requested = process.argv[2]
  const modes = MODES.filter((mode) => !requested || mode === requested)
  assert.ok(modes.length, 'unknown case')
  await inTemp(async (root) => {
    const entry = await stageDesktop(root, 'update-about.ts', true)
    const bytes = await zipIn(root)
    for (const mode of modes) await trial(root, entry, mode, bytes)
  })
}

void (process.versions.electron ? inElectron() : runner()).catch(async (error: unknown) => {
  console.error(error)
  if (process.versions.electron) (await import('electron')).app.exit(1)
  else process.exitCode = 1
})
