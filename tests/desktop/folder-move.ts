import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, net, session } from 'electron'
import { claimSingleInstance, startDesktop } from '../../src/main/bootstrap'
import type {
  FolderApi,
  FolderMessage,
  FolderStatus,
  MoveAnswer,
  MoveEnd,
  MoveOffer
} from '../../src/shared/contracts/folder'
import { preferencesChannel } from '../../src/shared/contracts/preferences'
import { keyboard, selector } from './material-page-contract'
import { click, closeFolderTip, hearPages, ready, recordClosingQuestions } from './ui'

const profile = process.env.LINGO_CRAFT_TEST_DATA!
const phase = process.env.LINGO_CRAFT_FOLDER_MOVE_PHASE!
const from = process.env.LINGO_CRAFT_FOLDER_MOVE_FROM!
const to = process.env.LINGO_CRAFT_FOLDER_MOVE_TO!
const pictures = process.env.LINGO_CRAFT_FOLDER_MOVE_PICTURES
const fixture = !/^(1-|3-4-)/.test(phase)
assert.ok(profile && phase && from && to && process.argv.includes('--user-data-dir=' + profile))
app.setPath('userData', profile)
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => ['zh-CN']
recordClosingQuestions(profile)

const destinations: string[] = []
function offline(input: string | URL | Request): Promise<Response> {
  destinations.push(String(input instanceof Request ? input.url : input))
  return Promise.reject(new Error('No network in the folder move test'))
}
net.fetch = offline
globalThis.fetch = offline

const consoleErrors: string[] = []
hearPages(({ level, message }) => {
  if (level === 'error') consoleErrors.push(message)
})

let window: BrowserWindow
let windows = 0
let statusReply: FolderStatus | undefined
let refuseFirstStatus = false
const inject = new WeakMap<BrowserWindow, (message: FolderMessage) => void>()
let loaded!: (window: BrowserWindow) => void
const firstWindow = new Promise<BrowserWindow>((resolve) => {
  loaded = resolve
})
app.on('browser-window-created', (_event, created) => {
  writeFileSync(path.join(profile, phase + '-windows'), String(++windows))
  created.webContents.setBackgroundThrottling(false)
  if (fixture) {
    const send = created.webContents.send.bind(created.webContents)
    inject.set(created, (message) => send('folder:changed', message))
    // Once the fixture supplies status, timer and focus passes must not replace it.
    created.webContents.send = (channel, ...args) => {
      if (channel !== 'folder:changed' || !statusReply) send(channel, ...args)
    }
  }
  if (windows === 1) created.webContents.once('did-finish-load', () => loaded(created))
})

const calls: { channel: string; args: unknown[] }[] = []
const requests = (channel: string) =>
  calls.filter((call) => call.channel === channel).map(({ args }) => args)
const lookReplies: (MoveOffer | null)[] = []
const answerReplies: (() => void | Promise<void>)[] = []
let realOffer: MoveOffer | null = null
let moveReply: Awaited<ReturnType<FolderApi['move']>> = 'done'

// Made-up offers, refusals, save failures, answers and release replies terminate here.
// Real moves use the original handlers, including offer validation and the save handshake.
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  handle(channel, async (event, ...args) => {
    calls.push({ channel, args })
    if (fixture) {
      if (channel === 'folder:look-move') {
        assert.ok(lookReplies.length, 'unexpected picker call')
        return lookReplies.shift()
      }
      if (channel === 'folder:move') return moveReply
      if (channel === 'folder:move-answer') return answerReplies.shift()?.()
      if (channel === 'folder:release' && statusReply) return 'done'
      if (channel === 'folder:status') {
        if (refuseFirstStatus) {
          refuseFirstStatus = false
          throw new Error('Status not available yet (test)')
        }
        if (statusReply) return statusReply
      }
    }
    const result = await listener(event, ...args)
    if (channel === 'folder:look-move') realOffer = result
    return result
  })

// Keep the genuine move at its first target check until the page can be examined.
// This only delays realpath and forwards it intact on the resume run.
function holdTarget() {
  let release!: () => void
  let called = false
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const realpath = fs.realpath
  fs.realpath = new Proxy(realpath, {
    async apply(original, receiver, args) {
      if (args[0] === to) {
        called = true
        await wait
      }
      return Reflect.apply(original, receiver, args)
    }
  })
  syncBuiltinESMExports()
  return {
    called: () => called,
    release() {
      fs.realpath = realpath
      syncBuiltinESMExports()
      release()
    }
  }
}

const move = '[data-folder-move]'
const offer = '[data-folder-move-offer]'
const go = '[data-folder-move-go]'
const page = '[data-folder-move-page]'
const progress = '[data-folder-move-progress]'
const cancel = '[data-folder-move-cancel]'
const notice = '[data-folder-move-notice]'
const moveError = '[data-folder-move-error]'
const again = '[data-folder-move-again]'
const release = '[data-folder-release]'
const releaseGo = '[data-folder-release-go]'
const releaseCancel = '[data-folder-release-cancel]'
const dismiss = '[data-folder-dismiss]'
const folder = '[data-folder-page="settings"]'
const switchLibrary = '[data-folder-choose]'
const full = '[data-folder-full]'
const answer = (value: string) => selector('data-folder-move-answer', value)
const question = (value: string) => selector('data-folder-move-ask', value)
const picked = (root: string) => selector('data-folder-move-pick', root)
const synced = (value: string) => selector('data-folder-move-synced', value)
const managed = (root: string) => path.join(root, 'Lingo Craft')
const title = '搬家前写下的笔记'
const body = '这句话跟着资料库移动。'
const kept = '没有移动，资料库还在 ' + from + '。'
const moved = '资料库已移到 ' + to + '。'
const js = (expression: string) => window.webContents.executeJavaScript(expression)
const query = (css: string) => 'document.querySelector(' + JSON.stringify(css) + ')'
const present = (css: string) => js('!!' + query(css)) as Promise<boolean>
const visible = (css: string) => query(css) + '?.checkVisibility()'
const shown = (css: string) => ready(window, visible(css))
const gone = (css: string) => ready(window, '!' + query(css))
const text = (css: string) => js(query(css) + '?.innerText ?? ""') as Promise<string>
const disabled = (css: string) =>
  js(query(css) + '?.matches(\':disabled, [aria-disabled="true"]\')') as Promise<boolean>
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function awaited(label: string, check: () => boolean) {
  const deadline = Date.now() + 15_000
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Timed out: ' + label)
    await delay(25)
  }
}
const holds = (actual: string, expected: string | RegExp) =>
  typeof expected === 'string' ? actual.includes(expected) : expected.test(actual)
async function words(css: string, expected: string | RegExp) {
  await shown(css)
  const read = async () => (await text(css)).replace(/\s+/g, ' ').trim()
  let actual = await read()
  // A message from the main process is drawn a moment later.
  for (let n = 0; n < 40 && !holds(actual, expected); n++) {
    await delay(50)
    actual = await read()
  }
  if (typeof expected === 'string')
    assert.ok(actual.includes(expected), JSON.stringify({ css, expected, actual }))
  else assert.match(actual, expected, css)
}
async function press(css: string, byKey = false) {
  await ready(
    window,
    visible(css) + ' && !' + query(css) + '.matches(\':disabled, [aria-disabled="true"]\')'
  )
  if (byKey) return keyboard(window, css)
  // A question takes the mouse only a moment after it has come.
  await ready(
    window,
    `(() => { const el = ${query(css)}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })()`
  )
  await click(window, css)
}
async function closeOffer() {
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await gone(offer)
}
async function before(first: string, second: string) {
  assert.ok(
    await js(
      '(' +
        query(first) +
        '.compareDocumentPosition(' +
        query(second) +
        ') & Node.DOCUMENT_POSITION_FOLLOWING) !== 0'
    ),
    first + ' comes first'
  )
}

const status = (): Promise<FolderStatus> => js('window.folder.status()')
function changed(next: FolderStatus) {
  const send = inject.get(window)
  assert.ok(send)
  statusReply = next
  send({ status: next, notes: [], copies: [], other: false })
}
const moving = (
  way: 'copy' | 'rename',
  extra: Partial<NonNullable<FolderStatus['move']>> = {}
) => ({
  to,
  way,
  done: 2,
  of: 7,
  ...extra
})
// Main does not expose the library or its database until the recorded move is resolved.
const noLibrary: FolderStatus = {
  drive: { state: 'unknown' },
  root: null,
  library: null,
  state: null,
  running: false,
  failed: false,
  checkedAt: null,
  waiting: null,
  gone: null,
  held: 0,
  skipped: []
}
const offered = (extra: Partial<Extract<MoveOffer, { kind: 'move' }>> = {}): MoveOffer => ({
  kind: 'move',
  path: to,
  way: 'copy',
  files: 7,
  bytes: 8192,
  leaves: null,
  enters: null,
  online: 0,
  ...extra
})

function report(extra: { note?: string } = {}) {
  assert.deepEqual(destinations, [], 'requests to external services')
  writeFileSync(path.join(profile, phase + '.json'), JSON.stringify({ consoleErrors, ...extra }))
}

const desktop = () =>
  startDesktop({
    show: false,
    pickDirectory: async () => to,
    update: null,
    relaunch: () => writeFileSync(path.join(profile, phase + '-relaunch'), 'requested')
  })

async function settings() {
  await press('[data-settings-folder]')
  await shown(folder)
}
async function loadAgain(next: FolderStatus) {
  statusReply = next
  const loaded = new Promise<void>((resolve) => window.webContents.once('did-finish-load', resolve))
  window.reload()
  await loaded
}
async function opened() {
  window = await desktop()
  await closeFolderTip(window)
  await settings()
  await ready(
    window,
    "window.folder.status().then(s => s.state === 'ours' && s.waiting === 0 && !s.running)"
  )
  return status()
}
async function offerWords(files: number, root = to) {
  await words(offer, '把资料库移到这里？')
  await words(offer, managed(root))
  await words(
    offer,
    new RegExp(
      '共 ' + files + ' 个文件，[^。]+。程序会重新启动。中途关掉也没关系，下次打开会接着移动。'
    )
  )
}

async function realOfferPhase() {
  await opened()
  await words(move, '移到别处')
  await words(switchLibrary, '改用别的资料库')
  await words(full, '重新读取全部内容')
  await before(move, switchLibrary)
  await before(move, full)

  // Persist Chinese even on the early startup page, before preferences IPC is registered.
  await press('[data-settings-language]')
  await press('[data-language-option="zh-CN"]')
  await settings()
  const { library } = await status()
  const note = await js(
    'window.notes.save(' +
      JSON.stringify({
        contractVersion: 1,
        libraryId: library,
        requestId: randomUUID(),
        useCase: 'notes.create',
        useCaseVersion: 1,
        input: {
          contractVersion: 1,
          libraryId: library,
          title,
          bodyJson: JSON.stringify({
            schemaVersion: 1,
            document: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  attrs: { blockId: randomUUID() },
                  content: [{ type: 'text', text: body }]
                }
              ]
            }
          })
        }
      }) +
      ')'
  )
  assert.equal(note.kind, 'committed')
  const expected = path.join(managed(from), 'notes', note.noteId)
  await awaited('the note was published before the move', () => existsSync(expected))
  await ready(window, 'window.folder.status().then(s => !s.waiting && !s.running)')
  await press(move)
  assert.ok(realOffer?.kind === 'move' && realOffer.way === 'rename')
  await offerWords(realOffer.files)
  assert.equal(await present(synced('yes') + ', ' + synced('no')), false)
  report({ note: note.noteId })
  await press(go)
  // Production requests a restart and exits. The runner performs that start with the same profile.
}

async function actualProgress(close: boolean) {
  const gate = holdTarget()
  const starting = desktop()
  // Keep early bootstrap failures visible while waiting for the progress window.
  window = await Promise.race([firstWindow, starting])
  await shown(selector('data-folder-move-page', 'rename'))
  assert.equal(new URL(window.webContents.getURL()).search, '?move')
  await words(page, to)
  await words(progress, '正在准备…')
  assert.equal(gate.called(), true)
  assert.equal((await status()).root, null)
  assert.equal((await status()).library, null)
  await assertOnlyMove(0)
  if (close) {
    report()
    window.close()
    // No app.quit() from the test. A process that stays open or relaunches fails in the runner.
    return
  }
  gate.release()
  window = await starting
  await checkAfterMove()
}

async function quickMove() {
  const files = session.defaultSession
  const moveUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html'))
  moveUrl.search = '?move'
  const startupScript = new URL('startup-theme.js', moveUrl)
  let scriptHeld = false
  let releasePage!: () => void
  const heldPage = new Promise<void>((resolve) => {
    releasePage = resolve
  })
  files.protocol.handle('file', async (request) => {
    // Hold the parser-blocking script once, so the normal page can fetch it too.
    if (!scriptHeld && request.url === startupScript.href) {
      scriptHeld = true
      await heldPage
    }
    return files.fetch(request, { bypassCustomProtocolHandlers: true })
  })

  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  try {
    const target = holdTarget()
    const readyToRename = () =>
      target.called() &&
      scriptHeld &&
      BrowserWindow.getAllWindows().some((created) => created.webContents.getURL() === moveUrl.href)
    const starting = desktop()
    try {
      await Promise.race([
        starting,
        awaited('the committed move page with its startup script held', readyToRename)
      ])
      assert.ok(readyToRename(), 'the move page committed and was still loading before the rename')
    } finally {
      target.release()
    }

    await awaited(
      'the real rename while the move page startup script is held',
      () => !existsSync(managed(from)) && existsSync(path.join(managed(to), 'vault.json'))
    )
    console.log('The library was renamed while the committed move page was still loading')
    // Allow the normal navigation to overtake the held request. A startup that waits for
    // the move page first can still proceed, since release only depends on the disk move.
    releaseTimer = setTimeout(releasePage, 5_000)
    window = await starting
  } finally {
    clearTimeout(releaseTimer)
    releasePage()
    files.protocol.unhandle('file')
  }

  assert.equal(windows, 1, 'the move and normal pages use the same window')
  assert.equal(new URL(window.webContents.getURL()).search, '')
  await checkAfterMove()
}

async function checkAfterMove() {
  await gone(page)
  await words(selector('data-folder-move-notice', 'moved'), moved)
  await press(notice + ' ' + dismiss)
  await gone(notice)
  await settings()
  assert.equal((await text('[data-folder-path]')).trim(), to)
  assert.equal(await present(notice), false)
  const { notes } = await js('window.notes.list()')
  const note = notes.find((entry: { title: string }) => entry.title === title)
  assert.ok(note, 'the old note is listed after the move')
  assert.ok(
    (await js('window.notes.read(' + JSON.stringify(note.noteId) + ')')).note.bodyJson.includes(
      body
    )
  )
  report()
  app.quit()
}

async function assertOnlyMove(since: number) {
  await delay(200)
  // Check absence from the DOM, including hidden UI, and calls from startup onward.
  assert.equal(
    await present(
      '[data-settings-navigation], [data-library-navigation-page], [data-notes-navigation], [data-dictionary-navigation], [data-assistant-trigger], [data-assistant-panel], [role="dialog"], [role="alertdialog"], dialog'
    ),
    false
  )
  assert.deepEqual(
    calls
      .slice(since)
      .filter(
        ({ channel }) => ![preferencesChannel, 'folder:status', 'folder:language'].includes(channel)
      ),
    [],
    'the progress window mounts only the move UI and calls no library service'
  )
}

async function isolation() {
  const current = await opened()
  // Start the real renderer on a made-up move snapshot while all other IPC handlers are
  // registered. This also catches mistaken service calls before the renderer sees move.
  // The program opens the progress window with `?move`, before the page knows any status.
  const since = calls.length
  const address = window.webContents.getURL()
  const moveAddress = new URL(address)
  moveAddress.search = '?move'
  const pending = { ...noLibrary, move: moving('copy') }
  // The first status rejects. With no move snapshot, there should be only a preparation spinner.
  statusReply = pending
  refuseFirstStatus = true
  await window.loadURL(moveAddress.href)
  await awaited('the failed initial status request', () => !refuseFirstStatus)
  await shown('[aria-label="正在准备…"]')
  await assertOnlyMove(since)
  assert.equal(await present(page), false)
  changed(pending)
  await shown(page)
  await assertOnlyMove(since)
  statusReply = current
  await window.loadURL(address)
  await shown('[data-settings-folder]')

  // In an already open window, a move snapshot must also replace a pre-move dialog.
  await settings()
  lookReplies.push(offered())
  await press(move)
  await shown(offer)
  changed(pending)
  await shown(page)
  await gone(offer)
  // Made up: the program starts anew for a move, so an open window never gets one. Its parts ask
  // once for what belongs to the changed library before they go; after that nothing is asked.
  await delay(200)
  await assertOnlyMove(calls.length)
  await loadAgain(current)
  await shown('[data-settings-folder]')
}

async function offers() {
  const current = await opened()
  // Made-up providers, copy plans, picker cancellation and move result replies.
  lookReplies.push(null)
  await press(move, true)
  await awaited('picker cancellation', () => requests('folder:look-move').length === 1)
  assert.equal(await present(offer), false)
  const copyText = '文件会先复制过去并逐个核对，之后才清理旧位置。'
  const asksSync = '这个位置会被别的软件同步吗？'
  for (const [index, choice] of ['yes', 'no'].entries()) {
    const plan = offered()
    lookReplies.push(plan)
    await press(move, index === 0)
    await offerWords(7)
    await words(offer, /(?:8(?:[.,][02])?\s*(?:Ki?B|千字节)|8[\s,]?192\s*(?:B|字节))/i)
    await words(offer, copyText)
    await words(offer, asksSync)
    await words('label:has(' + synced('yes') + ')', '会')
    await words('label:has(' + synced('no') + ')', '不会')
    await words(offer, '旧文件等你确认后再删')
    await words(offer, '核对后自动删除旧文件')
    for (const value of ['yes', 'no'])
      assert.equal(
        await js(
          `${query(synced(value))}.matches(':checked, [aria-checked="true"], [aria-pressed="true"], [data-state="checked"]')`
        ),
        false,
        'no syncing answer is selected initially'
      )
    assert.equal(await disabled(go), true)
    const count = requests('folder:move').length
    await click(window, go)
    assert.equal(requests('folder:move').length, count)
    // A radio button is chosen with the space bar; Enter belongs to the dialog.
    if (index === 0) await press(synced(choice))
    else await keyboard(window, synced(choice), 'Space')
    await words(go, '移动')
    await press(go, index === 0)
    await awaited('move submission', () => requests('folder:move').length > count)
    assert.deepEqual(requests('folder:move').slice(count), [[plan, choice === 'yes']])
    await loadAgain(current)
    await settings()
  }
  const cloudCopy = offered({ enters: '接收云盘', leaves: '试验云盘', online: 3 })
  const cloudRename = offered({ way: 'rename', leaves: '试验云盘' })
  const localRename = offered({ way: 'rename' })
  for (const [index, plan] of [cloudCopy, cloudRename, localRename].entries()) {
    lookReplies.push(plan)
    await press(move, index === 1)
    await offerWords(7)
    if (index < 2)
      await words(
        offer,
        '资料库会离开 试验云盘：别的电脑不再收到新内容，试验云盘 里的那一份会被删除，过一段时间就找不回来了。'
      )
    if (index === 0) {
      await words(offer, copyText)
      await words(offer, '其中 3 个文件还不在这台电脑上，会先下载。')
    } else {
      assert.ok(!(await text(offer)).includes(copyText))
      if (index === 1) await words(offer, '试验云盘 会问是否移出，请选移出。')
      if (index === 1) await capture('leaves')
    }
    assert.equal(await present(synced('yes') + ', ' + synced('no')), false)
    const count = requests('folder:move').length
    await press(go, index !== 1)
    await awaited('move submission', () => requests('folder:move').length > count)
    assert.deepEqual(requests('folder:move').slice(count), [[plan, true]])
    await loadAgain(current)
    await settings()
  }

  const reasons = {
    same: /同一|现在|相同|原来/,
    taken: /已有|已经|占用|存在/,
    inside: /里面|内|子文件夹/,
    program: /程序|安装/,
    older: /旧版|旧版本/,
    'no-room': /空间|容量/,
    'read-only': /只读|写入|写/,
    unreadable: /读不到|读取|读|访问/,
    'not-here': /找不到|资料库|原位置/
  } satisfies Record<Extract<MoveOffer, { kind: 'refused' }>['state'], RegExp>
  const count = requests('folder:move').length
  for (const [state, reason] of Object.entries(reasons)) {
    lookReplies.push({ kind: 'refused', path: to, state: state as keyof typeof reasons })
    await press(move)
    await shown(selector('data-folder-move-offer', 'refused'))
    await words(selector('data-folder-move-reason', state), reason)
    assert.equal(await present(go), false)
    await closeOffer()
  }
  assert.equal(requests('folder:move').length, count)
  const errors = {
    'not-saved': '有内容没能保存，所以没有移动。',
    refused: '文件夹已改变，请重新选择。',
    failed: '操作失败，请重试。'
  } as const
  for (const [reply, sentence] of Object.entries(errors)) {
    const plan = offered({ way: 'rename' })
    lookReplies.push(plan)
    moveReply = reply as keyof typeof errors
    await press(move)
    await press(go, true)
    await words(moveError, sentence)
    assert.equal(await present('[data-folder-lose]'), false)
    assert.deepEqual(requests('folder:move').at(-1), [plan, true])
    await closeOffer()
  }

  changed({ ...current, state: 'missing' })
  await shown('[data-folder-status="folderMissing"]')
  await gone(move)
  await words('[data-folder-switch]', '改用别的资料库')
}

const bothText = '两个位置都有这个资料库。请选要用的那一个，另一个位置里的内容会并进来。'
const neitherText = '找不到资料库，或者有一个位置读不到。请接好硬盘，或等同步软件准备好，再看一次。'
async function questions() {
  const normal = await opened()
  // Made-up progress and questions sent through the same event as a real move.
  const showMove = (state: NonNullable<FolderStatus['move']>) =>
    changed({ ...noLibrary, move: state })
  const expected: MoveAnswer[][] = []
  async function submit(css: string, value: MoveAnswer, byKey: boolean) {
    expected.push([value])
    await press(css, byKey)
    await awaited(
      'move answer ' + JSON.stringify(value),
      () => requests('folder:move-answer').length >= expected.length
    )
    assert.deepEqual(requests('folder:move-answer'), expected)
  }

  showMove(moving('rename'))
  await words(progress, '已下载 2 / 7 个文件')
  showMove(moving('rename', { ask: { what: 'answer', places: [], drive: '试验云盘' } }))
  await words(question('answer'), '试验云盘 会问是否移出。在那里选好以后，点“移出了”或“取消了”。')
  await words(answer('out'), '移出了')
  await words(answer('back'), '取消了')
  await capture('answer')
  await submit(answer('out'), 'out', false)
  await words(question('answer'), '正在等 试验云盘 完成。')
  // The reply above has not fixed reality. Even the same question from main must keep both choices.
  showMove(moving('rename', { ask: { what: 'answer', places: [], drive: '试验云盘' } }))
  await shown(answer('out'))
  await submit(answer('back'), 'back', true)
  await words(question('answer'), '正在等 试验云盘 完成。')
  await shown(answer('out'))
  await shown(answer('back'))

  // The API returns void on success. A refusal is an IPC rejection, not a reply value.
  answerReplies.push(() => Promise.reject(new Error('Invalid folder request')))
  await submit(answer('out'), 'out', true)
  await words(moveError, /^操作失败，请重试。$/)
  assert.equal(await disabled(answer('out')), false)
  assert.equal(await disabled(answer('back')), false)
  await submit(answer('back'), 'back', false)
  await gone(moveError)

  const places = [
    { root: from, changed: '2026-12-30T04:05:06.000Z' },
    { root: to, changed: null }
  ]
  showMove(moving('rename', { ask: { what: 'both', places, drive: null } }))
  await words(question('both'), bothText)
  for (const place of places) {
    await words(question('both'), place.root)
    await words(picked(place.root), '用这个')
  }
  assert.equal(
    (await text(question('both'))).split('最后改动').length - 1,
    1,
    'only the known time is shown'
  )
  await words(question('both'), /最后改动\s+\d/)
  assert.ok(
    await js(
      '(() => { const options = [' +
        query(picked(from)) +
        ', ' +
        query(picked(to)) +
        ']; const styles = options.map(el => getComputedStyle(el)); return ["backgroundColor", "color", "fontWeight"].every(k => styles[0][k] === styles[1][k]); })()'
    ),
    'both choices have equal emphasis'
  )
  await submit(picked(from), { root: from }, true)
  await loadAgain({
    ...noLibrary,
    move: moving('rename', { ask: { what: 'both', places, drive: null } })
  })
  await submit(picked(to), { root: to }, false)
  // The place that was picked has changed by then: one is left, or none.
  showMove(moving('rename', { ask: { what: 'both', places: places.slice(0, 1), drive: null } }))
  await words(question('both'), '资料库现在只在这个位置。请点“用这个”。')
  assert.ok(!(await text(question('both'))).includes('两个位置'))
  await submit(picked(from), { root: from }, false)
  showMove(moving('rename', { ask: { what: 'both', places: [], drive: null } }))
  await shown(question('neither'))
  await shown(answer('again'))

  const neither = { what: 'neither', places: [], drive: null } as const
  await loadAgain({ ...noLibrary, move: moving('rename', { ask: neither }) })
  await words(question('neither'), neitherText)
  await words(answer('again'), '再看一次')
  await words(answer('without'), '不打开文件夹，先进入程序')
  await words(question('neither'), '这次不更新文件夹，新内容先存在这台电脑上')
  await before(answer('again'), answer('without'))
  assert.equal(await present(cancel), false)
  await submit(answer('again'), 'again', true)
  await loadAgain({ ...noLibrary, move: moving('copy', { ask: neither }) })
  await words(cancel, '取消移动')
  await capture('neither')
  await submit(answer('without'), 'without', false)

  await loadAgain({ ...noLibrary, move: moving('copy') })
  await words(progress, '已复制并核对 2 / 7 个文件')
  await words(cancel, '取消移动')
  answerReplies.push(() => {
    throw new Error('The answer could not reach the mover (test)')
  })
  await submit(cancel, 'cancel', false)
  await words(moveError, /^操作失败，请重试。$/)
  await words(cancel, '取消移动')
  assert.equal(await disabled(cancel), false)
  await submit(cancel, 'cancel', true)
  await gone(moveError)
  await words(cancel, '正在取消…')
  assert.equal(await disabled(cancel), true)

  // Without reloading, an unreadable place can bring the question back after cancellation.
  showMove(moving('copy', { ask: neither }))
  await words(question('neither'), neitherText)
  await words(cancel, '取消移动')
  await submit(cancel, 'cancel', false)
  showMove(moving('copy', { done: 0, of: 0 }))
  await gone(question('neither'))
  await words(cancel, '正在取消…')
  assert.equal(await disabled(cancel), true)
  await shown(page)
  await loadAgain(normal)
  await shown('[data-settings-folder]')
}

async function notices() {
  const current = await opened()
  const reasons = [
    'cancelled',
    'back',
    'no-room',
    'unreadable',
    'busy',
    'changing',
    'failed'
  ] as const
  const failedFile = path.join(from, 'Lingo Craft', 'notes', '无法读取.json')
  for (const why of reasons) {
    const end: MoveEnd = {
      kind: 'kept',
      why,
      ...(why === 'unreadable' || why === 'cancelled' ? { file: failedFile } : {})
    }
    // Main emits at most one result per start.
    await loadAgain({ ...current, moved: end })
    await words(selector('data-folder-move-notice', 'kept'), kept)
    if (why === 'unreadable') {
      await words(notice, failedFile)
      await capture('notice')
    }
    if (why === 'cancelled')
      assert.ok(!(await text(notice)).includes(failedFile), 'a cancellation hides the named file')
    const copy = await js(String.raw`(() => {
      const copy = ${query(notice)}.cloneNode(true)
      for (const button of copy.querySelectorAll('button, [role="button"]')) button.remove()
      return copy.textContent.replace(/\s+/g, ' ').trim()
    })()`)
    const explanation = String(copy).replace(kept, '').trim()
    if (why !== 'cancelled' && why !== 'back') {
      const reason = selector('data-folder-move-reason', why)
      await shown(notice + reason + ', ' + notice + ' ' + reason)
      assert.ok(explanation, 'the failure has an explanation')
    } else assert.equal(explanation, '', 'there is no extra reason')
    if (why === 'cancelled') assert.equal(await present(again), false)
    else await words(again, '再试一次')
    if (why === 'no-room') {
      lookReplies.push(offered({ way: 'rename' }))
      const looks = requests('folder:look-move').length
      await press(again, true)
      await offerWords(7)
      assert.equal(requests('folder:look-move').length, looks + 1)
      await closeOffer()
    }
    if (await present(notice)) await press(notice + ' ' + dismiss)
    await gone(notice)
    await settings()
    changed({ ...current, moved: end })
    // Wait for the next UI event as proof the repeated message has been processed.
    changed({ ...current, moved: end, former: [{ place: to, waiting: 1, left: 1 }] })
    await words(folder, '旧位置还有 1 个文件，内容都已在新位置核对过。')
    assert.equal(await present(notice), false, 'a move notice is dismissed once')
  }
}

async function returned() {
  const current = await opened()
  const returnedText = '旧位置有 2 个文件又出现了，可能是同步软件放回来的。'
  const otherText = '旧位置还有 3 个文件，内容都已在新位置核对过。'
  const other = path.join(from, '..', '更早的位置')
  const dialog = '[role="alertdialog"]:has(' + releaseGo + ')'
  for (const mixed of [false, true]) {
    const report = mixed ? 51 : 50
    const count = requests('folder:release').length
    // Made-up pass report, including returned files in waiting. The release handler is a spy.
    changed({
      ...current,
      report,
      former: [
        { place: to, left: 2, waiting: 2, returned: 2 },
        ...(mixed ? [{ place: other, left: 3, waiting: 3 }] : [])
      ]
    })
    await words('[data-folder-returned]', returnedText)
    if (mixed) await words(folder, otherText)
    else {
      await words(release, '再删一次')
      assert.doesNotMatch(await text(folder), /旧位置还有 \d+ 个文件/)
    }
    assert.equal(await js('document.querySelectorAll(' + JSON.stringify(release) + ').length'), 1)
    await press(release, mixed)
    await words(dialog, returnedText)
    if (mixed) await words(dialog, otherText)
    else await words(releaseCancel, '先留着')
    await capture(mixed ? 'returned-and-others' : 'returned')
    await press(releaseCancel, !mixed)
    await gone(dialog)
    assert.equal(requests('folder:release').length, count)
    await press(release)
    await press(releaseGo, mixed)
    await gone(dialog)
    await awaited('release request', () => requests('folder:release').length > count)
    assert.deepEqual(requests('folder:release').slice(count), [[report]])
  }
}

async function fits(css: string, longPath: string) {
  await words(css, longPath)
  await js('document.fonts.ready.then(() => true)')
  // Find the path even when <wbr> or styling splits it across text nodes.
  const layout = await js(`(() => {
    const box = ${query(css)}
    const wanted = ${JSON.stringify(longPath)}
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
    const spans = []
    let all = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      spans.push({ node, start: all.length })
      all += node.data
    }
    const from = all.indexOf(wanted)
    const to = from + wanted.length
    const lines = new Set()
    let inside = true
    for (const { node, start } of spans) {
      const first = Math.max(0, from - start)
      const last = Math.min(node.length, to - start)
      if (from < 0 || first >= last) continue
      const range = document.createRange()
      range.setStart(node, first)
      range.setEnd(node, last)
      for (const rect of range.getClientRects()) {
        if (!rect.width) continue
        lines.add(Math.round(rect.top))
        inside &&= rect.left >= -1 && rect.right <= innerWidth + 1
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (getComputedStyle(parent).overflowX === 'visible') continue
          const edge = parent.getBoundingClientRect()
          inside &&= rect.left >= edge.left - 1 && rect.right <= edge.right + 1
        }
      }
    }
    const clips = (overflow) => ['clip', 'hidden'].includes(overflow)
    const clipped = [box, ...box.querySelectorAll('*')]
      .filter(el => {
        const style = getComputedStyle(el)
        return (el.clientWidth && el.scrollWidth > el.clientWidth + 1 && clips(style.overflowX)) ||
          (el.clientHeight && el.scrollHeight > el.clientHeight + 1 && clips(style.overflowY))
      })
      .map(el => el.textContent.slice(0, 50))
    return { width: innerWidth, horizontal: document.documentElement.scrollWidth <= innerWidth, inside, lines: lines.size, clipped }
  })()`)
  assert.ok(
    layout.width <= 880 && layout.horizontal && layout.inside && layout.lines > 1,
    JSON.stringify(layout)
  )
  assert.deepEqual(layout.clipped, [])
}

async function capture(name: string) {
  if (!pictures) return
  await js('document.fonts.ready.then(() => true)')
  // A window that is not shown draws only when it is asked: what comes in moves on by these.
  for (let n = 0; n < 6; n++) {
    await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
    await delay(80)
  }
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  assert.equal(image.isEmpty(), false)
  writeFileSync(path.join(pictures, name + '.png'), image.toPNG())
}

async function reachable(css: string) {
  await shown(css)
  assert.ok(
    await js(`(() => {
    const target = ${query(css)}
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const box = target.getBoundingClientRect()
    return box.x >= -1 && box.y >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1
  })()`),
    css + ' fits after scrolling'
  )
}

async function layout() {
  const current = await opened()
  const longPath = path.join(to, 'LongFolderName'.repeat(14))
  const relocated = managed(longPath)
  const translations = [
    { locale: 'zh-CN', offerText: /把资料库移到这里/, progressText: /已复制并核对/ },
    { locale: 'en', offerText: /move/i, progressText: /copi|verif/i },
    { locale: 'ja', offerText: /移動|移す/, progressText: /コピー|確認|照合/ }
  ] as const

  for (const { locale, offerText, progressText } of translations)
    for (const theme of ['light', 'dark']) {
      window.setContentSize(1240, 820)
      await press('[data-settings-language]')
      await press(selector('data-language-option', locale))
      await press('[data-settings-theme]')
      await press(selector('data-theme-option', theme))
      await settings()
      window.setContentSize(860, 600)
      await ready(
        window,
        'innerWidth <= 880 && document.documentElement.lang === ' +
          JSON.stringify(locale) +
          ' && document.documentElement.classList.contains("dark") === ' +
          (theme === 'dark')
      )

      lookReplies.push(offered({ path: longPath, way: 'copy' }))
      await press(move)
      await words(offer, offerText)
      await fits(offer, relocated)
      await capture(locale + '-' + theme + '-offer')
      for (const control of [synced('yes'), synced('no'), go]) await reachable(control)
      await closeOffer()

      if (locale === 'ja' && theme === 'light') {
        const drive = '試験ドライブ'
        lookReplies.push(offered({ way: 'rename', leaves: drive }))
        await press(move)
        await words(
          offer,
          drive + ' の外へ移動してよいか確認されたら、移動するほうを選んでください。'
        )
        await closeOffer()
        changed({
          ...noLibrary,
          move: moving('rename', { ask: { what: 'answer', drive, places: [] } })
        })
        await words(
          question('answer'),
          drive +
            ' の外へ移動してよいか確認されます。そこで答えた後、「外へ移動した」か「取り消した」を押してください。'
        )
        await words(answer('out'), /^外へ移動した$/)
      }

      const state = moving('copy', { to: longPath })
      changed({ ...noLibrary, move: state })
      await words(progress, progressText)
      await fits(page, longPath)
      await capture(locale + '-' + theme + '-progress')
      await reachable(cancel)

      changed({
        ...noLibrary,
        move: {
          ...state,
          ask: {
            what: 'both',
            drive: null,
            places: [
              { root: from, changed: null },
              { root: longPath, changed: null }
            ]
          }
        }
      })
      await shown(picked(longPath))
      await fits(question('both'), longPath)
      await capture(locale + '-' + theme + '-both')
      await reachable(picked(from))
      await reachable(picked(longPath))

      // After a real move, bootstrap loads the window again with the finished status.
      await loadAgain(current)
      await gone(page)
      await shown('[data-settings-folder]')
    }
}

const phases: Record<string, () => Promise<void>> = {
  '1-offer': realOfferPhase,
  '3-4-close': () => actualProgress(true),
  '1-4-resume': () => actualProgress(false),
  '1-4-quick': quickMove,
  '2-offers': offers,
  '2-questions': questions,
  '2-notices': notices,
  '3-isolation': isolation,
  '5-returned': returned,
  '6-layout': layout
}
assert.ok(claimSingleInstance(), 'another program has the test profile')
void app
  .whenReady()
  .then(async () => {
    assert.ok(phases[phase], phase)
    await phases[phase]()
    if (fixture) {
      report()
      app.quit()
    }
  })
  .catch((error: unknown) => {
    console.error(phase, error)
    app.exit(1)
  })
