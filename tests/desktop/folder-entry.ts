import '../image-drive'
import { picturePhases } from './folder-pictures'
import { app, dialog, net, safeStorage, type BrowserWindow, type MessageBoxOptions } from 'electron'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { claimSingleInstance, startDesktop } from '../../src/main/bootstrap'
import { createFakeOpenAi } from './fake-openai'
import type { FakeToolStep } from './fake-ai-stream'
import { pagePhases } from './folder-pages'
import { libraryFolderPhases } from './folder-library'
import { windowsEndPhases, WINDOWS_END_PREFIX } from './folder-windows-end'
import { drivePhases } from './folder-drive'
import { closingQuestion } from './patterns'
import { click, hearPages, menu, ready, writeFileSync } from './ui'

// One folder (0136), F8: the pages of the folder in the built program. scripts/smoke.ts
// (verifyFolder) starts one phase after another, for two profiles and one folder, and two
// programs at once where one changes what the other shows. Every case of a phase is told by
// itself, so that a red one hides no other. Test-only.
const root = process.env.LINGO_CRAFT_TEST_DATA!
const wanted = process.env.LINGO_CRAFT_FOLDER_PHASE!
const signals = process.env.LINGO_CRAFT_FOLDER_SIGNALS!
if (!root || !wanted || !signals) throw new Error('Folder smoke requires isolated userData')
// The program that a choice of another folder started has the environment of the first one.
const again = process.argv.some((arg) => arg.startsWith('--folder-parent='))
const phase = again ? `${wanted}-again` : wanted
let materialPicks: string[] = []
const picks = JSON.parse(process.env.LINGO_CRAFT_FOLDER_PICKS ?? '[]') as (string | null)[]
const pictures = process.env.LINGO_CRAFT_FOLDER_PICTURES || root
const oldServer = process.env.LINGO_CRAFT_FOLDER_SERVER ?? ''
app.setPath('userData', root)
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => ['zh-CN']
app.commandLine.appendSwitch('use-fake-device-for-media-stream')

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until<T>(
  what: string,
  look: () => T | Promise<T>,
  // Long, because the computer may have other work to do; a condition that holds ends it at once.
  ms = 45_000
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms
  for (;;) {
    const found = await look()
    if (found) return found
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await delay(40)
  }
}

// --- between the programs ------------------------------------------------------------

function whole(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value))
  renameSync(`${file}.tmp`, file)
}
const tell = (name: string, value: unknown = true) => whole(path.join(signals, name), value)
const hear = (name: string) =>
  until(
    `signal ${name}`,
    () => {
      const file = path.join(signals, name)
      return existsSync(file) ? { value: JSON.parse(readFileSync(file, 'utf8')) } : null
    },
    60_000
  ).then(({ value }) => value)

// --- what leaves the program ---------------------------------------------------------

// Every way out of the main process. Only this computer is ever reached.
const asked: string[] = []
const local = (url: string) => {
  asked.push(url)
  if (new URL(url).hostname !== '127.0.0.1') throw new TypeError('No network in this test')
}
const netFetch = net.fetch.bind(net)
net.fetch = (input, init) => {
  local(String(input instanceof Request ? input.url : input))
  return netFetch(input, init)
}
const nodeFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  local(String(input instanceof Request ? input.url : input))
  return nodeFetch(input, init)
}
const NodeSocket = globalThis.WebSocket
globalThis.WebSocket = class extends NodeSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    local(String(url))
    super(url, protocols)
  }
} as typeof WebSocket

// --- the window ----------------------------------------------------------------------

let window: BrowserWindow
let started = 0
const consoleErrors: string[] = []
const cases: { name: string; error?: string }[] = []
const facts: Record<string, unknown> = {}
const openai = createFakeOpenAi()
// The paid service that assesses a recording: how often it is asked. It never answers.
let assessed = 0
hearPages((message) => {
  if (message.level === 'error') consoleErrors.push(message.message.slice(0, 300))
})
const js = (code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`${String(error)}: ${code}`)
  })
const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`
const has = (selector: string): Promise<boolean> => js(`!!${q(selector)}`)
const text = (selector: string): Promise<string> => js(`${q(selector)}?.textContent ?? ''`)
const value = (selector: string): Promise<string> => js(`${q(selector)}?.value ?? ''`)
const shown = (selector: string) => ready(window, `!!${q(selector)}`)
const gone = (selector: string) => ready(window, `!${q(selector)}`)
const press = (selector: string) => click(window, selector)
const type = (selector: string, typed: string) =>
  js(
    `(() => { const el=${q(selector)}; const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(typed)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
  )

// The question at closing is a window of the system: the test answers in its place.
const questions: MessageBoxOptions[] = []
let answer = 0
let answerQuestion: ((options: MessageBoxOptions, index: number) => Promise<number>) | undefined
let driveDialogs = 0
function driveDialog(kind: string, options?: MessageBoxOptions) {
  if (phase.startsWith('drive-'))
    tell('drive-dialog-' + ++driveDialogs, {
      kind,
      message: options?.message,
      buttons: options?.buttons
    })
}
dialog.showMessageBox = (async (...args: unknown[]) => {
  const options = args.at(-1) as MessageBoxOptions
  driveDialog('message', options)
  const index = questions.push(options)
  // Also those after the report, for scripts/smoke.ts.
  whole(
    path.join(root, `${phase}-questions.json`),
    questions.map(({ message }) => message)
  )
  const response = answerQuestion ? await answerQuestion(options, index) : answer
  return { response, checkboxChecked: false }
}) as typeof dialog.showMessageBox
if (phase.startsWith('drive-')) {
  dialog.showMessageBoxSync = (...args: unknown[]) => {
    driveDialog('synchronous message', args.at(-1) as MessageBoxOptions)
    return 0
  }
  dialog.showOpenDialog = async () => {
    driveDialog('open')
    return { canceled: true, filePaths: [] }
  }
  dialog.showSaveDialog = async () => {
    driveDialog('save')
    return { canceled: true, filePath: '' }
  }
  dialog.showErrorBox = () => driveDialog('error')
}

async function capture(name: string) {
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await delay(200)
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(pictures, name), image.toPNG())
}
// In both themes, chosen on their page; `back` returns to what is shown.
async function inBothThemes(name: string, back: () => Promise<unknown>) {
  for (const theme of ['dark', 'light']) {
    await press('[data-settings-theme]')
    await press(`[data-theme-option="${theme}"]`)
    await back()
    await capture(`${name}-${theme}.png`)
  }
}

async function test(name: string, run: () => Promise<void>) {
  try {
    await run()
    cases.push({ name })
  } catch (error) {
    cases.push({ name, error: error instanceof Error ? (error.stack ?? '') : String(error) })
    if (window && !window.isDestroyed() && !phase.startsWith(WINDOWS_END_PREFIX)) {
      const file = `failure-${phase}-${cases.length}.png`
      await Promise.race([capture(file).catch(() => undefined), delay(3000)])
      await Promise.race([
        js(
          "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
        ).catch(() => undefined),
        delay(1000)
      ])
    }
  }
}
function report() {
  whole(path.join(root, `${phase}.json`), {
    pid: process.pid,
    at: Date.now(),
    cases,
    facts,
    asked,
    consoleErrors
  })
}
// What a phase found is written first: a program that closes says nothing any more.
function quit() {
  report()
  app.quit()
}

async function open(options: Parameters<typeof startDesktop>[0] = {}) {
  window = await startDesktop({
    show: false,
    pickFiles: async () => materialPicks.splice(0),
    pickDirectory: async () => {
      facts.picks = Number(facts.picks ?? 0) + 1
      return picks.shift() ?? null
    },
    fetchPack: async () => new Response(readFileSync(process.env.LINGO_CRAFT_TEST_PACK!)),
    pickDictionary: async () => process.env.LINGO_CRAFT_FOLDER_MDX!,
    fetchAi: openai.fetch,
    openExternal: openai.openExternal,
    fetchSpeech: () => {
      assessed++
      // Also after the report, for scripts/smoke.ts.
      whole(path.join(root, `${phase}-assessed.json`), assessed)
      return new Promise(() => {})
    },
    ...options
  })
  started = Date.now()
  window.webContents.setBackgroundThrottling(false)
  await window.webContents.insertCSS(
    '*,*::before,*::after { animation-duration:0s!important;transition-duration:0s!important;caret-color:transparent!important }'
  )
  await ready(window, `!!window.folder && !!${q('[data-settings-folder]')}`)
  await js('window.passes = 0; void window.folder.onChanged(() => { window.passes++ })')
}
const focus = () => app.emit('browser-window-focus', {}, window)
// Shorter than the check of every 30 seconds, which would hide that the focus starts none.
const BY_FOCUS = 15_000
// The window gets the focus, twice: the second pass has surely begun after the first focus.
async function pass() {
  for (let turn = 0; turn < 2; turn++) {
    const before = await js('window.passes')
    focus()
    await until('a pass', () => js(`window.passes > ${before}`), BY_FOCUS)
  }
}
const status = () => js('window.folder.status()')
async function folderPage() {
  await press('[data-settings-folder]')
  await shown('[data-folder-page="settings"]')
}
const line = (key: string) => shown(`[data-folder-status="${key}"]`)
// Away from the check of every 30 seconds: what is to happen next meets none by chance.
const quiet = () =>
  until('a quiet moment', () => (Date.now() - started) % 30_000 < 16_000 && Date.now() > started)

// --- notes ---------------------------------------------------------------------------

const TITLE = '[data-note-title]'
const BODY = '[data-note-editor] .ProseMirror'
const plain = (value: string) =>
  JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: randomUUID() },
          content: [{ type: 'text', text: value }]
        }
      ]
    }
  })
async function saveNote(useCase: string, input: Record<string, unknown>) {
  const { libraryId } = await js('window.notes.status()')
  const request = {
    contractVersion: 1,
    libraryId,
    requestId: randomUUID(),
    useCase,
    useCaseVersion: 1,
    input: { contractVersion: 1, libraryId, ...input }
  }
  const saved = await js(`window.notes.save(${JSON.stringify(request)})`)
  assert.equal(saved.kind, 'committed', JSON.stringify(saved))
  return saved.noteId as string
}
const createNote = (title: string) =>
  saveNote('notes.create', { title, bodyJson: plain(`正文：${title}`) })
const notes = async () =>
  (await js('window.notes.list()')).notes as { noteId: string; title: string }[]
const idOf = async (title: string) => {
  const found = (await notes()).find((note) => note.title === title)
  assert.ok(found, `the note ${title}`)
  return found.noteId
}
const read = async (id: string) => (await js(`window.notes.read(${JSON.stringify(id)})`)).note
async function openNote(title: string) {
  const id = await idOf(title)
  await press('[data-notes-navigation]')
  await shown(`[data-note-id="${id}"]`)
  // The list sorts itself anew when a change arrives, also between the look and the click: a
  // user who has hit another row clicks again.
  const isOpen = (): Promise<boolean> =>
    js(
      `!!${q(`[data-note-id="${id}"][aria-current="true"]`)} && ${q(TITLE)}?.value === ${JSON.stringify(title)}`
    )
  for (let turn = 1; !(await isOpen()); turn++) {
    assert.ok(turn <= 5, `the note ${title} opens`)
    await press(`[data-note-id="${id}"]`)
    await until('the note', isOpen, 3000).catch(() => undefined)
  }
  return id
}
// As a user types: into what has the focus.
async function write(selector: string, typed: string) {
  await js(`${q(selector)}.focus()`)
  await window.webContents.insertText(typed)
  await until('the typed text', async () =>
    ((await value(selector)) || (await text(selector))).includes(typed)
  )
}
const saveState = (state: string) => shown(`[data-note-save-state="${state}"]`)
const saved = async () => {
  await saveState('saved')
  await until('nothing waits for the folder', async () => {
    const now = await status()
    return !now.running && !now.waiting
  })
}
const leaveField = () => js('document.activeElement?.blur?.()')
async function forGood(title: string) {
  const id = await idOf(title)
  await press('[data-notes-navigation]')
  await shown(`[data-note-id="${id}"]`)
  await menu(window, `[data-note-id="${id}"]`, '[data-note-menu-trash]')
  await gone(`[data-note-id="${id}"]`)
  await press('[data-notes-trash]')
  await shown(`[data-note-id="${id}"]`)
  await menu(window, `[data-note-id="${id}"]`, '[data-note-menu-purge]')
  await shown('[data-note-purge-confirm]')
  await press('[data-note-purge-confirm]')
  await gone('[data-note-purge-dialog]')
  await gone(`[data-note-id="${id}"]`)
  await press('[data-notes-active]')
  await shown('[data-notes-active][aria-pressed="true"]')
  await pass()
  assert.equal((await status()).waiting, 0)
}

// --- closing -------------------------------------------------------------------------

async function closingAsks(by: 'quit' | 'window' = 'quit') {
  const before = questions.length
  answer = 0
  if (by === 'quit') app.quit()
  else window.close()
  await until('the question at closing', () => questions.length > before, 9000)
  const { message, buttons, cancelId, defaultId } = questions.at(-1)!
  closingQuestion('zh-CN', message, buttons ?? [])
  assert.deepEqual([cancelId, defaultId], [0, 0], 'to stay is what Escape and Enter do')
  await ready(window, 'document.body.inert === false')
  await delay(300)
  assert.equal(window.isDestroyed(), false)
  assert.equal(questions.length, before + 1, 'asked once')
}

// --- files of another computer -------------------------------------------------------

const folder = process.env.LINGO_CRAFT_FOLDER_ROOT!
// The layout-2 marker and the live trees share the program directory.
const marker = path.join(folder, 'Lingo Craft', 'vault.json')
const part = (...names: string[]) => path.join(folder, 'Lingo Craft', ...names)
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
// The file of a note as a newer program writes it: it has seen the text that stands.
function newerNote(id: string, title: string) {
  const directory = part('notes', id)
  const texts = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(path.join(directory, name), 'utf8')))
    .sort((a, b) => (a.savedAt < b.savedAt ? -1 : 1))
  const { sum: _sum, ...now } = texts.at(-1)!
  const revision = randomUUID()
  const counts = Object.fromEntries(
    Object.entries({ ...now.counts, [randomUUID()]: 1 }).sort(([a], [b]) => (a < b ? -1 : 1))
  )
  const next = {
    ...now,
    format: 99,
    counts,
    savedAt: new Date().toISOString(),
    revision,
    titleRevision: revision,
    title
  }
  const bare = JSON.stringify(next)
  writeFileSync(
    path.join(directory, `${sha(JSON.stringify(counts)).slice(0, 20)}.json`),
    `${bare.slice(0, -1)},"sum":"${sha(bare).slice(0, 16)}"}`
  )
}

// --- the assistant -------------------------------------------------------------------

async function signIn() {
  await press('[data-settings-ai]')
  await shown('[data-ai-sign-in], [data-ai-account-row]')
  if (!(await has('[data-ai-account-row="1"][data-signed-in="true"]'))) {
    await press('[data-ai-sign-in="new"]')
    await until('signed in', () => has('[data-ai-account-row="1"][data-signed-in="true"]'))
  }
  await js("window.ai.setMode('chatgpt')")
  await js('window.ai.setAutoApply(false)')
}
async function assistant() {
  if (!(await has('[data-assistant-panel]'))) await press('#assistant-trigger')
  await shown('[data-assistant-new]')
  if (await has('[data-assistant-acknowledge]')) await press('[data-assistant-acknowledge]')
  await ready(window, `${q('[data-assistant-model]')}?.disabled === false`)
}
async function ask(question: string, steps: FakeToolStep[]) {
  openai.chat.toolSteps = steps
  const count = "document.querySelectorAll('[data-assistant-message=assistant]').length"
  const before = await js(count)
  await type('[data-assistant-input]', question)
  await press('[data-assistant-send]')
  await until('the answer of the assistant', () =>
    js(
      `${count} > ${before} && [...document.querySelectorAll('[data-assistant-message=assistant]')].at(-1).dataset.messageState === 'done'`
    )
  )
}
const CARD = '[data-change-card="trash-notes"]'
const cardIs = (state: string) => shown(`${CARD}[data-change-card-phase="${state}"]`)
const entry = (id: string) => text(`[data-change-card-item="${id}"]`)
const NEWER = '这条记录由新版程序写入。请更新程序。'

// --- the phases ----------------------------------------------------------------------

const phases: Record<string, () => Promise<void>> = {
  // What the version before left in the profile: signed in to the old sync, on this computer.
  async old() {
    const session = JSON.stringify({
      access_token: [{ alg: 'none' }, { sub: 'old', exp: 4_000_000_000 }, 'x']
        .map((item) => Buffer.from(JSON.stringify(item)).toString('base64url'))
        .join('.'),
      refresh_token: 'old',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: 4_000_000_000,
      user: { id: 'old', email: 'learner@example.com' }
    })
    const kept = (await safeStorage.encryptStringAsync(session)).toString('base64')
    writeFileSync(
      path.join(root, 'cloud', 'session.json'),
      JSON.stringify({ 'lingo-craft-cloud': kept })
    )
    // The counterpart of "asks no server": a request that is made is seen on both sides.
    await net.fetch(`${oldServer}/control`)
    await fetch(`${oldServer}/control`)
    quit()
  },

  async begin() {
    await open({
      relaunch: () => {
        facts.relaunched = true
        report()
      }
    })
    await test('without a folder the choice stands in place of notes and words', async () => {
      for (const place of [
        '[data-library-navigation-page]',
        '[data-notes-navigation]',
        '[data-study-page="japanese/vocabulary"]'
      ]) {
        await press(place)
        await shown('[data-folder-page="choice"]')
        assert.equal(await has('[data-notes-page]'), false)
      }
      await line('folderNone')
    })
    await test('a choice that is cancelled changes nothing', async () => {
      await press('[data-folder-page="choice"] [data-folder-choose]') // no folder
      await delay(200)
      assert.equal(await has('[data-folder-offer]'), false)
      await press('[data-folder-page="choice"] [data-folder-choose]') // one, then "cancel"
      await shown('[data-folder-offer="start-or-wait"]')
      await press('[data-folder-cancel]')
      await gone('[data-folder-offer]')
      assert.equal(existsSync(path.join(root, 'folder.json')), false)
      assert.equal(existsSync(path.dirname(marker)), false)
    })
    await test('a library is started in the chosen folder', async () => {
      await press('[data-folder-page="choice"] [data-folder-choose]')
      await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
    })
    await test('the two answers say what they do, and none is the main one', async () => {
      // The whole sentence: with data in use another follows, which is not true here.
      assert.match(
        await text('[data-folder-reason="start-or-wait"]'),
        /^\s*这个文件夹里还没有 Lingo Craft 的数据。\s*$/
      )
      assert.match(await text('[data-folder-wait]'), /^使用已有数据\s*等.*同步过来，再打开/)
      assert.match(
        await text('[data-folder-start]'),
        /^设置为新电脑\s*以前没用过 Lingo Craft 时才选：从零开始，没有笔记和单词/
      )
      const look = (button: string) =>
        js(`getComputedStyle(document.querySelector('[data-folder-${button}]')).backgroundColor`)
      assert.equal(await look('start'), await look('wait'))
    })
    report()
    await press('[data-folder-start]')
  },

  async write() {
    await open()
    await test('told once after the first choice: keep the folder on this computer', async () => {
      await shown('[data-folder-notice] [data-folder-message="offline"]')
      assert.match(await text('[data-folder-message]'), /始终可离线使用/)
      await press('[data-folder-dismiss]')
      await gone('[data-folder-notice]')
    })
    await test('notes, a word and a dictionary are saved', async () => {
      for (const title of [
        '两个文本',
        '两个文本，以后再读',
        '空闲时别处删除',
        '光标在里面时删除',
        '空闲时别处改',
        '打开着别处改',
        '正在写时别处改',
        '正在写时别处删',
        '新版写过',
        '提案后新版写过',
        '提案后又改过',
        '可以放回收站',
        '撤销得了',
        '撤销时新版写过'
      ])
        await createNote(title)
      await press('[data-dictionary-navigation]')
      await shown('[data-dictionary-install-button]')
      await press('[data-dictionary-install-button]')
      await until('the dictionary', () => has('[data-dictionary-search]'), 40_000)
      await type('[data-dictionary-search]', 'たべる')
      await until('the word', () => has('[data-save-word="1358280"]'))
      await press('[data-save-word="1358280"]')
      await shown('[data-save-word="1358280"][aria-pressed="true"]')
      await press('[data-dictionary-import]')
      await until('the dictionary to import', () => has('[data-dictionary-proposal]'))
      await press('[data-dictionary-confirm]')
      await until('the import', () => has('[data-dictionary-import-notice]'))
      assert.ok(await has('[data-dictionary-import-notice="done"]'), await text('main'))
      await pass()
      await folderPage()
      await line('folderChecked')
      assert.equal(await text('[data-folder-page] [data-folder-path]'), folder)
    })
    await test('what was typed right before the end is saved by the closing', async () => {
      await press('[data-notes-navigation]')
      await shown('[data-new-note]')
      await press('[data-new-note]')
      await shown(BODY)
      await write(TITLE, '退出前一刻')
      await write(BODY, '还没有停下来')
    })
    quit()
  },

  // The second computer.
  async join() {
    await open({
      relaunch: () => {
        facts.relaunched = true
        report()
      }
    })
    await test('the folder of another computer is offered to be opened', async () => {
      await press('[data-library-navigation-page]')
      await press('[data-folder-page="choice"] [data-folder-choose]')
      await shown('[data-folder-offer="open"]')
      assert.equal(await text('[data-folder-target]'), folder)
    })
    report()
    await press('[data-folder-open]')
  },

  // Two programs at once. A changes; B shows.
  async 'together-a'() {
    await open()
    await test('told once: not again after a restart', async () => {
      await pass()
      assert.equal(await has('[data-folder-notice]'), false)
      assert.ok((await notes()).some((note) => note.title === '退出前一刻'))
      const last = await read(await idOf('退出前一刻'))
      assert.match(last.bodyJson, /还没有停下来/)
    })
    await test('two texts of one note, the side that saved first', async () => {
      for (const title of ['两个文本', '两个文本，以后再读']) {
        await openNote(title)
        await hear(`b-has-${title}`)
        await write(BODY, '甲写的。')
        await saved()
        tell(`a-wrote-${title}`)
        await hear(`b-wrote-${title}`)
        await leaveField()
        await pass()
        // Both are here too. The notice is told where the two met, on the other computer.
        const both = (await notes()).filter((note) => note.title === title)
        assert.equal(both.length, 2)
        const bodies = await Promise.all(
          both.map(async ({ noteId }) => (await read(noteId)).bodyJson)
        )
        assert.equal(bodies.filter((body) => body.includes('甲写的。')).length, 1)
        assert.equal(bodies.filter((body) => body.includes('乙写的。')).length, 1)
      }
    })
    await test('changes for the other computer', async () => {
      await hear('b-idle')
      await forGood('空闲时别处删除')
      tell('a-deleted-1')
      await hear('b-inside')
      await forGood('光标在里面时删除')
      tell('a-deleted-2')
      for (const [title, signal] of [
        ['空闲时别处改', 'change-1'],
        ['打开着别处改', 'change-2'],
        ['正在写时别处改', 'change-3']
      ]) {
        await hear(`b-${signal}`)
        await openNote(title)
        await write(BODY, '甲改过。')
        if (signal === 'change-1') {
          await type(TITLE, '别处改过的标题')
          await createNote('别处新建的')
        }
        await saved()
        tell(`a-${signal}`)
        if (signal !== 'change-1') continue
        await hear('b-in-title')
        await type(TITLE, '别处又改了标题')
        await saved()
        tell('a-title')
      }
      await hear('b-typing')
      await forGood('正在写时别处删')
      tell('a-deleted-3')
      await hear('b-done')
    })
    quit()
  },

  async 'together-b'() {
    await open()
    await test('the other computer is told once as well', async () => {
      await shown('[data-folder-message="offline"]')
      await press('[data-folder-dismiss]')
      await gone('[data-folder-notice]')
      await pass()
      assert.equal((await notes()).length, 15)
    })
    await test('two texts of one note: both are there, the notice opens each', async () => {
      for (const title of ['两个文本', '两个文本，以后再读']) {
        await openNote(title)
        await quiet()
        tell(`b-has-${title}`)
        await hear(`a-wrote-${title}`)
        await write(BODY, '乙写的。')
        await saved()
        await pass()
        tell(`b-wrote-${title}`)
        await shown('[data-note-pair]')
        const told = await text('[data-note-pair]')
        assert.match(told, /同一条笔记有两个版本/)
        assert.equal(told.split(title).length, 3, 'both titles')
        // The second pair stays unread: the next start tells it.
        if (title !== '两个文本') break
        const versions: string[] = await js(
          "[...document.querySelectorAll('[data-note-version]')].map((item) => item.dataset.noteVersion)"
        )
        assert.equal(new Set(versions).size, 2)
        const found: string[] = []
        for (const id of versions) {
          await press(`[data-note-version="${id}"]`)
          await shown(`[data-note-id="${id}"][aria-current="true"]`)
          await until('the text of this version', async () => /[甲乙]写的。/.test(await text(BODY)))
          found.push((await text(BODY)).includes('甲写的。') ? '甲' : '乙')
        }
        assert.deepEqual(found.sort(), ['乙', '甲'].sort())
        // Told once: read here, it does not come back with the next passes.
        await press('[data-note-seen]')
        await gone('[data-note-pair]')
        await pass()
        await delay(300)
        assert.equal(await has('[data-note-pair]'), false)
      }
    })
    await test('deleted for good elsewhere: an open note without typing closes', async () => {
      const id = await openNote('空闲时别处删除')
      await leaveField()
      tell('b-idle')
      await hear('a-deleted-1')
      await pass()
      await gone('[data-note-editor]')
      await gone(`[data-note-id="${id}"]`)
      assert.equal(await has('[role="alert"][data-note-error]'), false)
    })
    await test('deleted for good elsewhere, the cursor in it: told, and closed by the user', async () => {
      const id = await openNote('光标在里面时删除')
      await js(`${q(TITLE)}.focus()`)
      tell('b-inside')
      await hear('a-deleted-2')
      await pass()
      await shown('[data-note-changed-elsewhere]')
      assert.equal(await value(TITLE), '光标在里面时删除')
      assert.equal(await js(`document.activeElement === ${q(TITLE)}`), true)
      await press('[data-note-reopen]')
      await gone('[data-note-editor]')
      await gone(`[data-note-id="${id}"]`)
    })
    // As the group of the old sync showed it (0114): the window is not opened anew for it.
    const row = (id: string) => text(`[data-note-id="${id}"]`)
    let changed = ''
    await test('changed elsewhere: an open note without typing shows the new text and title, the list too', async () => {
      changed = await openNote('空闲时别处改')
      await leaveField()
      tell('b-change-1')
      await hear('a-change-1')
      await pass()
      await until('the new text', async () => (await text(BODY)).includes('甲改过。'))
      await until('the new title', async () => (await value(TITLE)) === '别处改过的标题')
      await until('its row', async () => (await row(changed)).includes('别处改过的标题'))
      assert.ok(!(await row(changed)).includes('空闲时别处改'), await row(changed))
      assert.equal(await has('[data-note-changed-elsewhere]'), false)
    })
    await test('made elsewhere: a new note stands in the list of the open window', async () => {
      await shown(`[data-note-id="${await idOf('别处新建的')}"]`)
      assert.match(await row(await idOf('别处新建的')), /别处新建的/)
      assert.equal(await value(TITLE), '别处改过的标题', 'the open note stays open')
    })
    await test('its title changed elsewhere, the cursor in it: not replaced, the list has it, opened again', async () => {
      await js(`${q(TITLE)}.focus()`)
      tell('b-in-title')
      await hear('a-title')
      await pass()
      await shown('[data-note-changed-elsewhere]')
      assert.equal(await value(TITLE), '别处改过的标题', 'not replaced under the cursor')
      assert.equal(await js(`document.activeElement === ${q(TITLE)}`), true)
      await until('its row', async () => (await row(changed)).includes('别处又改了标题'))
      await press('[data-note-reopen]')
      await until('the new title', async () => (await value(TITLE)) === '别处又改了标题')
      await gone('[data-note-changed-elsewhere]')
    })
    await test('changed elsewhere, the cursor in it: offered to open again', async () => {
      await openNote('打开着别处改')
      await js(`${q(BODY)}.focus()`)
      tell('b-change-2')
      await hear('a-change-2')
      await pass()
      await shown('[data-note-changed-elsewhere]')
      assert.ok(!(await text(BODY)).includes('甲改过。'), 'not replaced under the cursor')
      await press('[data-note-reopen]')
      await until('the new text', async () => (await text(BODY)).includes('甲改过。'))
      await gone('[data-note-changed-elsewhere]')
    })
    await test('changed elsewhere while typing: what is typed stays, and a closing asks', async () => {
      await openNote('正在写时别处改')
      await js(`${q(BODY)}.focus()`)
      tell('b-change-3')
      await hear('a-change-3')
      await pass()
      await shown('[data-note-changed-elsewhere]')
      await write(BODY, '乙正在写。')
      await saveState('conflict')
      await pass()
      assert.match(await text(BODY), /乙正在写。/)
      await closingAsks('window')
      assert.match(await text(BODY), /乙正在写。/)
      // Opening it again does not throw the text away either.
      await press('[data-note-reopen]')
      await shown('[data-note-navigation-blocked]')
      assert.match(await text(BODY), /乙正在写。/)
      // The note's own notice is where the user gives it up for the latest text.
      await press('[data-note-editor] [role="alert"] button')
      await until('the latest text', async () => (await text(BODY)).includes('甲改过。'))
    })
    await test('deleted for good elsewhere while typing: what is typed stays, and a closing asks', async () => {
      await openNote('正在写时别处删')
      await js(`${q(BODY)}.focus()`)
      tell('b-typing')
      await hear('a-deleted-3')
      await pass()
      await shown('[data-note-changed-elsewhere]')
      await write(BODY, '乙还在写。')
      await delay(1500)
      await pass()
      assert.match(await text(BODY), /乙还在写。/)
      assert.equal(await has('[data-note-save-state="saved"]'), false, 'never told as saved')
      await closingAsks()
      assert.match(await text(BODY), /乙还在写。/)
      facts.lost = await text('[data-note-editor] [role="alert"]')
      await capture('note-deleted-while-typing.png')
    })
    answer = 1
    tell('b-done')
    facts.questions = questions.length
    quit()
  },

  // The second computer again: one pair was read, one was not.
  async unread() {
    await open()
    await test('two texts, not read yet: told after a restart', async () => {
      await press('[data-notes-navigation]')
      await shown('[data-note-pair]')
      assert.equal((await text('[data-note-pair]')).split('以后再读').length, 3)
      await press('[data-note-seen]')
      await gone('[data-note-pair]')
    })
    quit()
  },
  async read() {
    await open()
    await test('two texts, read: not told again after a restart', async () => {
      await press('[data-notes-navigation]')
      await shown('[data-new-note]')
      await pass()
      await delay(500)
      assert.equal(await has('[data-note-pair]'), false)
      assert.equal(await has('[data-folder-notice]'), false)
    })
    quit()
  },

  async files() {
    await open()
    const log = part('learning/words', `2026-12.${randomUUID()}.jsonl`)
    const note = part('notes', await idOf('打开着别处改'), 'damaged.json')
    await test('a damaged file is told by its name and kept as it is', async () => {
      mkdirSync(path.dirname(log), { recursive: true })
      writeFileSync(log, '{"v":1,"kind":"review","id":"half a li\n')
      writeFileSync(note, '{"v":1,"id":')
      await pass()
      await folderPage()
      await line('folderIncomplete')
      assert.match(await text('[data-folder-skipped]'), /2/)
      await press('[data-folder-skipped]')
      await ready(
        window,
        'document.querySelectorAll(\'[data-folder-file="damaged"]\').length === 2'
      )
      const names = await js(
        "[...document.querySelectorAll('[data-folder-file]')].map((item) => item.textContent).join('|')"
      )
      assert.ok(names.includes(log) && names.includes(note), names)
      assert.match(names, /已损坏，保留原样/)
      await press('[data-folder-full]')
      await pass()
      assert.equal(readFileSync(log, 'utf8'), '{"v":1,"kind":"review","id":"half a li\n')
      assert.equal(readFileSync(note, 'utf8'), '{"v":1,"id":')
      await capture('folder-settings-damaged.png')
      await createNote('写在坏文件旁边')
      await pass()
      assert.equal((await status()).waiting, 0, 'the rest goes on')
    })
    rmSync(log, { force: true })
    rmSync(note, { force: true })
    await test('a missing marker comes back only by the user', async () => {
      const before = readFileSync(marker, 'utf8')
      rmSync(marker)
      await pass()
      await folderPage()
      await shown('[data-folder-restore]')
      assert.match(await text('[data-folder-restore-hint]'), /只能从原来的磁盘或网盘找回/)
      await press('[data-folder-full]')
      await pass()
      assert.equal(existsSync(marker), false, 'never by itself')
      await createNote('等标记回来')
      await pass()
      assert.ok((await status()).waiting > 0, 'nothing is written without the marker')
      await press('[data-folder-restore]')
      await until('the marker', () => existsSync(marker))
      const back = JSON.parse(readFileSync(marker, 'utf8'))
      assert.equal(back.library, JSON.parse(before).library)
      await line('folderChecked')
      await gone('[data-folder-restore]')
      assert.equal((await status()).waiting, 0)
      const written = readdirSync(part('notes', await idOf('等标记回来')))
      assert.ok(written.some((name) => name.endsWith('.json')))
    })
    await test('the page of the folder in both themes', async () => {
      await inBothThemes('folder-settings', async () => {
        await folderPage()
        await line('folderChecked')
        assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'))
      })
    })
    quit()
  },

  // Records that a newer program wrote.
  async newer() {
    await open()
    const typed = '这句话还没有保存。'
    await test('a note of a newer program: told, no "try again", the text stays', async () => {
      const id = await openNote('新版写过')
      await js(`${q(BODY)}.focus()`)
      newerNote(id, '新版的标题')
      await pass()
      await write(BODY, typed)
      await shown('[data-note-error="record_newer"]')
      const told = await text('[data-note-error]')
      assert.equal(told, '请更新程序。输入的内容仍在这里。')
      assert.equal(await has('[data-note-retry]'), false)
      assert.doesNotMatch(await text('[data-note-editor]'), /重试|再试/)
      assert.match(await text(BODY), new RegExp(typed))
      assert.equal(readdirSync(part('notes', id)).length >= 1, true)
    })
    await test('the text of a refused note can be copied', async () => {
      // The page's own copying, into a clipboard of the test: that of the user stays as it is.
      await js(`${q(BODY)}.focus(); getSelection().selectAllChildren(${q(BODY)})`)
      await delay(100)
      const copied = await js(
        `(() => { const data = new DataTransfer(); ${q(BODY)}.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); return data.getData('text/plain') })()`
      )
      assert.match(copied, new RegExp(typed))
    })
    await test('a refused text stays on another page and back, and a closing asks', async () => {
      await inBothThemes('note-refused', async () => {
        await press('[data-notes-navigation]')
        await shown('[data-note-error="record_newer"]')
        assert.match(await text(BODY), new RegExp(typed))
      })
      await closingAsks()
      assert.match(await text(BODY), new RegExp(typed))
      await write(BODY, '再写一点。')
      assert.match(await text(BODY), /再写一点。/)
    })
    await test('a card of the assistant tells the reason of each entry', async () => {
      await signIn()
      await assistant()
      const [held, changed, fine] = await Promise.all(
        ['提案后新版写过', '提案后又改过', '可以放回收站'].map(idOf)
      )
      await ask('把这三条放进回收站', [
        { calls: [{ name: 'propose_trash_notes', args: { noteIds: [held, changed, fine] } }] }
      ])
      await cardIs('pending')
      newerNote(held, '新版也改了标题')
      const now = await read(changed)
      await saveNote('notes.update', {
        noteId: changed,
        changes: { title: { expectedRevision: now.titleRevision, value: '我又改了标题' } }
      })
      await pass()
      await press('[data-change-card-confirm]')
      await cardIs('failed')
      assert.ok((await entry(held)).includes(NEWER), await entry(held))
      assert.match(await entry(changed), /又被改过/)
      assert.ok(!(await entry(changed)).includes(NEWER))
      assert.doesNotMatch(await entry(fine), /更新程序|改过/)
      assert.doesNotMatch(await text(CARD), /重试|再试/)
      const state = async (id: string) =>
        (await js(`window.notes.details(${JSON.stringify(id)})`)).deleted
      assert.deepEqual(
        [await state(held), await state(changed), await state(fine)],
        [false, false, true]
      )
      await inBothThemes('card-mixed', () => js(`${q(CARD)}.scrollIntoView({ block: 'center' })`))
    })
    await test('the undo of a card tells what a newer program wrote', async () => {
      await press('[data-assistant-new]')
      await gone(CARD)
      const [fine, held] = await Promise.all(['撤销得了', '撤销时新版写过'].map(idOf))
      await ask('把这两条放进回收站', [
        { calls: [{ name: 'propose_trash_notes', args: { noteIds: [fine, held] } }] }
      ])
      await cardIs('pending')
      await press('[data-change-card-confirm]')
      await cardIs('saved')
      await pass()
      newerNote(held, '新版在回收站里改了标题')
      await pass()
      await press('[data-change-card-undo]')
      await until('the reason', async () => (await entry(held)).includes(NEWER))
      assert.ok(!(await entry(fine)).includes(NEWER))
      await gone('[data-change-card-undo]')
      assert.doesNotMatch(await text(CARD), /重试|再试/)
      const deleted = async (id: string) =>
        (await js(`window.notes.details(${JSON.stringify(id)})`)).deleted
      assert.deepEqual([await deleted(fine), await deleted(held)], [false, true])
      await capture('card-undo-refused.png')
    })
    answer = 1 // the refused text is left behind knowingly
    facts.questions = questions.length
    quit()
  },

  // Text in a form that is saved only by its button.
  async forms() {
    await open()
    await signIn()
    const typed = '这是用户自己写的内容。'
    const stays = async (field: string, by?: 'quit' | 'window') => {
      await closingAsks(by)
      assert.ok(await has(field), 'the form is still there')
      assert.ok((await value(field)).includes(typed), await value(field))
      await type(field, `${typed}又写了一点。`)
      assert.equal(await value(field), `${typed}又写了一点。`, 'it takes typing again')
    }
    await test('the look of a dictionary holds the closing', async () => {
      await press('[data-dictionary-navigation]')
      await until('the dictionary', () => has('[data-dictionary-style]'))
      await press('[data-dictionary-style]')
      await shown('[data-dictionary-style-editor]')
      await until('the look', () => has('[data-style-mode="custom"]:not(:disabled)'))
      await press('[data-style-mode="custom"]')
      await delay(400)
      await type('[data-style-css]', `/* ${typed} */`)
      await stays('[data-style-css]')
      await type('[data-style-css]', '')
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
      await gone('[data-dictionary-style-editor]')
    })
    await test('an example of the assistant holds the closing', async () => {
      await assistant()
      const word = (await js('window.words.list()')).words[0]
      await ask('把这个例句存起来', [
        {
          calls: [
            {
              name: 'propose_save_examples',
              args: {
                entryId: word.entryId,
                examples: [{ ja: '毎朝食べる。', reading: 'まいあさたべる。', zh: '每天早上吃。' }],
                note: ''
              }
            }
          ]
        },
        { text: '等你确认。' }
      ])
      await shown('[data-example-item-ja="0"]')
      await type('[data-example-item-ja="0"]', typed)
      await stays('[data-example-item-ja="0"]', 'window')
      assert.equal(
        (await js(`window.words.detail(${JSON.stringify(word.entryId)})`)).word.examples.length,
        0,
        'nothing was saved by the closing'
      )
      await press('[data-example-discard]')
      await gone('[data-example-item-ja="0"]')
    })
    await test('a note of the assistant holds the closing', async () => {
      const count = (await notes()).length
      await ask('存成笔记', [
        {
          calls: [
            { name: 'propose_note', args: { title: '提案', text: '助手写的。', noteId: null } }
          ]
        },
        { text: '等你确认。' }
      ])
      const field = '[data-note-card-section] textarea'
      await shown(field)
      await type(field, typed)
      await stays(field)
      assert.equal((await notes()).length, count, 'nothing was saved by the closing')
      await press('[data-note-card-discard]')
      await gone('[data-note-card]')
    })
    await test('a question to the assistant holds the closing', async () => {
      await type('[data-assistant-input]', typed)
      await stays('[data-assistant-input]', 'window')
    })
    await test('it holds another folder too, until the user gives the text up', async () => {
      const before = readFileSync(path.join(root, 'folder.json'), 'utf8')
      await folderPage()
      await press('[data-folder-choose]')
      await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
      await press('[data-folder-start]')
      await until('the warning', () => has('[data-folder-warning="start"] ~ * [data-folder-lose]'))
      assert.match(await text('[data-folder-unsaved="true"]'), /丢失/)
      await press('[data-folder-cancel]')
      await gone('[data-folder-offer]')
      assert.ok((await value('[data-assistant-input]')).includes(typed))
      assert.equal(await js('document.body.inert'), false)
      assert.equal(readFileSync(path.join(root, 'folder.json'), 'utf8'), before)
    })
    await test('the user can close it all the same', async () => {
      answer = 1
      facts.questions = questions.length + 1
    })
    quit()
  },

  // A call to the disk that never comes back: in the thread, and the program is closed.
  async 'thread-close'() {
    await open()
    await stuck()
    await typeAndLeave('盘不回答时写的')
  },
  // The same, and another folder is chosen: the program really starts again.
  async 'thread-folder'() {
    await open()
    await stuck()
    await test('another folder is chosen while the disk does not answer', async () => {
      await typeNote('换文件夹前写的')
      await folderPage()
      await press('[data-folder-choose]')
      await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
    })
    report()
    await press('[data-folder-start]')
  },
  async 'thread-folder-again'() {
    await restarted()
  },
  // In the look at a chosen folder, that is a call of the main thread.
  async 'look-close'() {
    await open()
    await stuckLook()
    await typeAndLeave('看文件夹时写的')
  },
  async 'look-folder'() {
    await open()
    await stuckLook()
    await test('another folder can be chosen after a look that never comes back', async () => {
      await ready(window, `${q('[data-folder-choose]')}?.disabled === false`)
      await press('[data-folder-choose]')
      await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
    })
    if (cases.at(-1)?.error) return quit()
    report()
    await press('[data-folder-start]')
  },
  async 'look-folder-again'() {
    await restarted()
  },

  // What was typed then is in the folder after the next start.
  async after() {
    await open()
    await test('what was typed while the disk did not answer is there and goes out', async () => {
      await pass()
      for (const title of ['盘不回答时写的', '换文件夹前写的', '看文件夹时写的']) {
        const id = await idOf(title)
        assert.match((await read(id)).bodyJson, /最后一句/)
        assert.ok(readdirSync(part('notes', id)).some((name) => name.endsWith('.json')))
      }
      assert.equal((await status()).waiting, 0)
      assert.equal(await has('[data-folder-notice]'), false)
    })
    quit()
  }
}

// The phases of what the review of step 1 found stand in a file of their own.
const tools = () => ({
  ...{ app, root, folder, part, sha, plain, facts, questions, cases, NEWER, TITLE, BODY },
  ...{ until, delay, tell, hear, js, q, has, text, value, shown, gone, press, type, write },
  ...{
    test,
    report,
    quit,
    open,
    pass,
    status,
    folderPage,
    saveNote,
    createNote,
    idOf,
    read,
    capture
  },
  ...{ openNote, forGood, signIn, assistant, ask, openai },
  pickMaterial(files: string[]) {
    materialPicks = [...files]
  },
  assessed: () => assessed,
  window: () => window,
  answer(next: number) {
    answer = next
  }
})
export type Tools = ReturnType<typeof tools>
Object.assign(
  phases,
  pagePhases(tools()),
  libraryFolderPhases(tools()),
  picturePhases(tools()),
  drivePhases(tools()),
  windowsEndPhases(tools(), (choose) => {
    answerQuestion = choose
  })
)

async function stuck() {
  await test('the disk stops answering in the thread', async () => {
    await pass()
    tell('ready')
    await hear('held')
    focus()
    await until('a pass that hangs', async () => (await status()).running, BY_FOCUS)
    await delay(1500)
    assert.equal((await status()).running, true)
  })
}
async function stuckLook() {
  await test('the disk stops answering in the look at a chosen folder', async () => {
    await folderPage()
    tell('ready')
    await hear('held')
    await press('[data-folder-choose]')
    await delay(1500)
    assert.equal(await has('[data-folder-offer]'), false)
    assert.equal(facts.picks, 1)
  })
}
async function typeNote(title: string) {
  await press('[data-notes-navigation]')
  await shown('[data-new-note]')
  await press('[data-new-note]')
  await shown(BODY)
  await write(TITLE, title)
  await write(BODY, '最后一句')
}
async function typeAndLeave(title: string) {
  await test('text is typed meanwhile', () => typeNote(title))
  quit()
}
async function restarted() {
  await open()
  await test('the program has started again with the other folder', async () => {
    const now = await status()
    facts.root = now.root
    facts.library = now.library
    await pass()
    assert.deepEqual(await notes(), [])
  })
  quit()
}

function fail(error: unknown) {
  console.error(error)
  cases.push({ name: `phase ${phase}`, error: String((error as Error)?.stack ?? error) })
  report()
  // Not app.exit: it would wait for a call to the disk that a phase has made hang.
  process.kill(process.pid, 'SIGKILL')
}
whole(path.join(root, `${phase}-started.json`), { pid: process.pid })
if (!claimSingleInstance()) fail(new Error('Another program has this profile'))
else
  app
    .whenReady()
    .then(async () => {
      assert.ok(phases[phase], `phase ${phase}`)
      await phases[phase]()
    })
    .catch(fail)
