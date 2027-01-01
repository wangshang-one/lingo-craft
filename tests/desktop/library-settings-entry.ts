import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, ipcMain, net, type BrowserWindow } from 'electron'
import { startDesktop } from '../../src/main/bootstrap'
import {
  settingsChannels,
  type LibrarySettings,
  type SettingKey
} from '../../src/shared/contracts/settings'
import { speechChannels, type SpeakRequest } from '../../src/shared/contracts/speech'
import { journal, lineText, put, printOf, readPart, treeOf } from '../folder-support'
import { folderPath, marker } from '../library-support'
import { GOOGLE, mp3 } from '../read-aloud-fixture'
import { keyboard, mediaOpener } from './material-page-contract'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'

const profile = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_SETTINGS_PHASE
if (!profile || !phase || !process.argv.includes('--user-data-dir=' + profile))
  throw new Error('Library settings tests require their isolated profile')
app.setPath('userData', profile)
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => ['en-US']
recordClosingQuestions(profile)
const forbidden = async () => {
  throw new Error('An unexpected external request escaped the settings fixture')
}
net.fetch = forbidden
globalThis.fetch = forbidden

const voiceKey = 'speech.voice.google.ja-JP'
const voice = '[data-speech-provider=google] [data-speech-voice=ja-JP]'
const voiceError =
  '[data-speech-provider=google] [data-speech-message=error], [data-speech-provider=google] [role=alert]'
const review = (kind: string) => `[data-review-kind="${kind}"]`
const reading = (language: string) => `[data-reading-language="${language}"]`
const oldKeys = { 'review-kind': 'listening', 'lingo-craft.reading-speech-language': 'en-US' }
const cases: { name: string; error?: string }[] = []
const requests: string[] = []
const spokenLanguages: SpeakRequest['language'][] = []
let window: BrowserWindow
let failure: { key: SettingKey; seen: boolean; reply: Promise<void> } | undefined
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  handle(channel, async (event, ...args) => {
    if (channel === speechChannels.speak) spokenLanguages.push((args[0] as SpeakRequest).language)
    const planned = failure
    if (channel === settingsChannels.set && planned && args[0] === planned.key) {
      planned.seen = true
      await planned.reply
      return { ok: false, code: 'failed' }
    }
    return listener(event, ...args)
  })

const js = (code: string) => window.webContents.executeJavaScript(code)
const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`
const shown = (selector: string) => ready(window, `!!${query(selector)}`)
const press = (selector: string) => click(window, selector)
const pressed = (selector: string) => shown(selector + '[aria-pressed=true]')
const textIncludes = (selector: string, text: string) =>
  ready(window, `${query(selector)}?.textContent.includes(${JSON.stringify(text)})`)
const snapshot = (): Promise<LibrarySettings> => js('window.settings.all()')
const saved = (key: SettingKey, value: string) =>
  ready(
    window,
    `window.settings.all().then(all => all[${JSON.stringify(key)}] === ${JSON.stringify(value)})`
  )

async function test(name: string, run: () => Promise<void>) {
  try {
    assert.equal(await js('typeof window.settings?.all'), 'function', 'missing window.settings')
    await run()
    cases.push({ name })
  } catch (error) {
    cases.push({ name, error: String(error instanceof Error ? error.stack : error) })
  }
}

async function openVoices() {
  await press('[data-settings-speech]')
  await shown(voice)
}

async function openReview() {
  await press('[data-study-page="japanese/vocabulary"]')
  await press('[data-words-tab=review]')
  await shown('[data-review-home]')
}

async function mouse(expression: string) {
  const point = await js(`(() => {
    const node = ${expression}
    if (!node) throw new Error('Missing click target')
    const bounds = node.getBoundingClientRect()
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  })()`)
  const zoom = window.webContents.getZoomFactor()
  const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) }
  window.webContents.sendInputEvent({
    type: 'mouseDown',
    button: 'left',
    clickCount: 1,
    ...position
  })
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
}

async function openReading() {
  await press('[data-library-navigation-page]')
  await press(await mediaOpener(window, 'reader.pdf'))
  const span =
    "[...document.querySelectorAll('.page .textLayer span')].find(node => node.textContent === 'reader page 1')"
  await ready(window, `!!${span}`)
  await js(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
  await js(`(() => {
    const node = (${span}).firstChild
    const range = document.createRange()
    range.selectNodeContents(node)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    ${query('[data-pdf-container]')}.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })()`)
  await shown('[data-reading-speech]')
}

async function chooseVoice(name: string) {
  await shown(voice + ':not(:disabled)')
  await press(voice)
  const option = `[...document.querySelectorAll('[role=option]')].find(node => node.textContent.startsWith(${JSON.stringify(name)}))`
  await ready(window, `!!${option}`)
  await mouse(option)
}

async function failSave(
  key: SettingKey,
  choose: () => Promise<void>,
  shownWhilePending: () => Promise<void>,
  rolledBack: () => Promise<void>,
  error: string,
  whilePending?: () => Promise<LibrarySettings>
) {
  let expected = await snapshot()
  let reply!: () => void
  const planned = { key, seen: false, reply: new Promise<void>((resolve) => (reply = resolve)) }
  failure = planned
  try {
    await choose()
    await shownWhilePending()
    await snapshot()
    assert.equal(planned.seen, true, 'the choice requested a save')
    if (whilePending) expected = await whilePending()
  } finally {
    reply()
    failure = undefined
  }
  await rolledBack()
  await ready(
    window,
    `[...document.querySelectorAll(${JSON.stringify(error)})].some(
    node => node.getClientRects().length > 0 && node.textContent.trim()
  )`
  )
  assert.deepEqual(await snapshot(), expected)
}

async function persisted(values: LibrarySettings) {
  for (const [key, value] of Object.entries(values)) await saved(key as SettingKey, value)
  await openVoices()
  await textIncludes(voice, values[voiceKey]!.split('-').at(-1)!)
  await openReview()
  await pressed(review(values['review.kind']!))
  await openReading()
  await pressed(reading(values['reading.language']!))
}

const outside = {
  [voiceKey]: 'ja-JP-Chirp3-HD-Charon',
  'review.kind': 'recall',
  'reading.language': 'ja-JP'
} as const
const chosen = {
  [voiceKey]: 'ja-JP-Chirp3-HD-Leda',
  'review.kind': 'recall',
  'reading.language': 'en-US'
} as const

async function useLibrary(target: string) {
  await closeFolderTip(window)
  const { root, library } = JSON.parse(
    await readFile(path.join(target, 'folder.json'), 'utf8')
  ) as { root: string; library: string }
  if (phase === 'restart') {
    await test('new desktop process restores all three choices', () => persisted(chosen))
    await peerChanges(root, library)
    return
  }
  const legacy = path.join(target, 'speech', 'settings.json')
  const legacyBytes = await readFile(legacy)
  const legacyTime = (await stat(legacy)).mtimeMs

  // Seed stale preferences and audit reads/writes in the real renderer from the next document on.
  await js(
    `Object.entries(${JSON.stringify(oldKeys)}).forEach(([key, value]) => localStorage.setItem(key, value))`
  )
  const debuggerSession = window.webContents.debugger
  debuggerSession.attach('1.3')
  await debuggerSession.sendCommand('Page.enable')
  await debuggerSession.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const keys = ${JSON.stringify(Object.keys(oldKeys))}
      const get = Storage.prototype.getItem
      window.readOldTestValues = () => Object.fromEntries(keys.map(key => [key, get.call(localStorage, key)]))
      window.oldTestAccess = []
      for (const method of ['getItem', 'setItem', 'removeItem']) {
        const original = Storage.prototype[method]
        Storage.prototype[method] = function(key, ...args) {
          if (this === localStorage && keys.includes(key)) window.oldTestAccess.push([method, key])
          return original.call(this, key, ...args)
        }
      }
    })()`
  })
  const reload = async () => {
    const loaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await loaded
    await shown('[data-settings-speech]')
  }
  await reload()

  await test('opening all three pages shows defaults and leaves the settings files alone', async () => {
    const folder = folderPath(root, 'settings')
    const before = printOf(await treeOf(folder), true)
    assert.deepEqual(await snapshot(), {})
    await openVoices()
    await textIncludes(voice, 'Aoede')
    await openReview()
    await pressed(review('recognition'))
    await openReading()
    await pressed(reading('ja-JP'))
    await js('window.folder.request("full")')
    await ready(window, 'window.folder.status().then(s => !s.waiting && !s.running)')
    assert.deepEqual(printOf(await treeOf(folder), true), before)
    assert.deepEqual(await snapshot(), {})
    assert.deepEqual(await js('window.oldTestAccess'), [])
  })
  await test('mouse and keyboard select a voice', async () => {
    await openVoices()
    await js(`window.testLocalChoices = [];
      window.testUnsubscribe = window.settings.onChanged(async () => {
        window.testLocalChoices.push((await window.settings.all())[${JSON.stringify(voiceKey)}])
      })
      void 0
    `)
    try {
      await chooseVoice('Kore')
      await saved(voiceKey, 'ja-JP-Chirp3-HD-Kore')
      await textIncludes(voice, 'Kore')
      await ready(window, "window.testLocalChoices.includes('ja-JP-Chirp3-HD-Kore')")
    } finally {
      await js('window.testUnsubscribe()')
    }
    await shown(voice + ':not(:disabled)')
    await keyboard(window, voice)
    await ready(
      window,
      "document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent.startsWith('Kore')"
    )
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' })
    await ready(
      window,
      "document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent.startsWith('Leda')"
    )
    // The option is the active element; a hidden window matches no `:focus`.
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await textIncludes(voice, 'Leda')
    await saved(voiceKey, chosen[voiceKey])
  })
  await test('mouse and keyboard select the exercise kind', async () => {
    await openReview()
    await press(review('listening'))
    await pressed(review('listening'))
    await saved('review.kind', 'listening')
    await keyboard(window, review(chosen['review.kind']))
    await pressed(review(chosen['review.kind']))
    await saved('review.kind', chosen['review.kind'])
  })
  await test('mouse and keyboard select the reading language', async () => {
    await openReading()
    await mouse(query(reading('en-US')))
    await pressed(reading('en-US'))
    await saved('reading.language', 'en-US')
    await keyboard(window, reading('ja-JP'))
    await pressed(reading('ja-JP'))
    await saved('reading.language', 'ja-JP')
    await keyboard(window, reading(chosen['reading.language']))
    await pressed(reading(chosen['reading.language']))
    await saved('reading.language', chosen['reading.language'])
  })
  await test('renderer reload restores all three choices', async () => {
    assert.deepEqual(await snapshot(), chosen)
    // A reload begins a new audit, so look before it.
    assert.deepEqual(await js('window.oldTestAccess'), [])
    await reload()
    await persisted(chosen)
  })
  await test('a failed voice save restores the previous voice and reports the failure', async () => {
    await openVoices()
    await failSave(
      voiceKey,
      () => chooseVoice('Kore'),
      () => textIncludes(voice, 'Kore'),
      () => textIncludes(voice, 'Leda'),
      voiceError
    )
  })
  await test('a failed exercise-kind save restores the previous kind and reports the failure', async () => {
    await openReview()
    await failSave(
      'review.kind',
      () => press(review('listening')),
      () => pressed(review('listening')),
      () => pressed(review(chosen['review.kind'])),
      '[data-review] [role=alert]'
    )
  })
  await test('a failed reading-language save restores the previous language and reports the failure', async () => {
    await openReading()
    await failSave(
      'reading.language',
      () => mouse(query(reading('ja-JP'))),
      () => pressed(reading('ja-JP')),
      () => pressed(reading(chosen['reading.language'])),
      '[data-reading-speech] [role=alert]'
    )
  })
  await test('old speech and browser preferences remain untouched', async () => {
    assert.deepEqual(await readFile(legacy), legacyBytes)
    assert.equal((await stat(legacy)).mtimeMs, legacyTime)
    assert.deepEqual(await js('window.readOldTestValues()'), oldKeys)
    assert.deepEqual(await js('window.oldTestAccess'), [])
  })
  debuggerSession.detach()
}

async function peerChanges(root: string, library: string) {
  const peer = randomUUID()
  const time = new Date()
  const peerLog = folderPath(root, journal('setting', time.toISOString().slice(0, 7), peer))
  let hasLog = false
  async function arrive(key: keyof typeof outside, value: string = outside[key]) {
    const raw =
      lineText({
        library,
        kind: 'setting',
        id: key,
        device: peer,
        change: randomUUID(),
        time: new Date().toISOString(),
        data: { value }
      }) + '\n'
    if (hasLog) await appendFile(peerLog, raw)
    else await put(peerLog, raw)
    hasLog = true
    await js('window.folder.request("full")')
    await saved(key, value)
  }

  await test('a peer voice change appears on the open page', async () => {
    await openVoices()
    await textIncludes(voice, 'Leda')
    await js(
      'window.testSettingsChanges = 0; window.testUnsubscribe = window.settings.onChanged(() => window.testSettingsChanges++); void 0'
    )
    try {
      await arrive(voiceKey)
      await textIncludes(voice, 'Charon')
      assert.ok(await js('window.testSettingsChanges > 0'))
    } finally {
      await js('window.testUnsubscribe()')
    }
  })
  await test('peer exercise-kind changes preserve the active card and undo restores its kind', async () => {
    await openReview()
    await pressed(review(chosen['review.kind']))
    await press(review('recognition'))
    await pressed(review('recognition'))
    await saved('review.kind', 'recognition')
    await shown('[data-review-start]:not(:disabled)')
    await press('[data-review-start]:not(:disabled)')
    await shown('[data-review-card] [data-review-headword]')
    const card = query('[data-review-card]')
    const heading = query('[data-review-card] [data-review-headword]')
    const current = `[${card}?.dataset.reviewCard, ${heading}?.textContent]`
    const reviews = 'window.review.stats().then(r => r.ok && r.stats.days.at(-1).reviews)'
    const before = await js(current)
    await arrive('review.kind')
    assert.deepEqual(await js(current), before)
    await press('[data-review-reveal]')
    await shown('[data-review-rate="3"]:not(:disabled)')
    await press('[data-review-rate="3"]')
    await ready(window, `${reviews}.then(count => count === 1)`)
    await shown('[data-review-exit]:not(:disabled)')
    await press('[data-review-exit]')
    await pressed(review('recall'))

    await arrive('review.kind', 'listening')
    await pressed(review('listening'))
    const settingsFolder = folderPath(root, 'settings')
    const flush = async () => {
      await js('window.folder.request("full")')
      await ready(window, 'window.folder.status().then(s => !s.running && s.waiting === 0)')
    }
    await flush()
    const settingsBeforeUndo = printOf(await treeOf(settingsFolder), true)
    await shown('[data-review-undo]:not(:disabled)')
    await press('[data-review-undo]')
    await ready(window, `${reviews}.then(count => count === 0)`)
    await shown('[data-review-card] [data-review-headword]')
    await shown('[data-review-reveal]')
    assert.deepEqual(await js(current), before)
    assert.equal((await snapshot())['review.kind'], 'listening')
    await flush()
    assert.deepEqual(printOf(await treeOf(settingsFolder), true), settingsBeforeUndo)
    await press('[data-review-exit]')
    await pressed(review('listening'))
  })
  await test('a peer reading-language change shows without interrupting audio already playing', async () => {
    const credentials = await js(
      `window.speech.saveCredentials('google', {key:${JSON.stringify(GOOGLE)}})`
    )
    assert.deepEqual(credentials, { ok: true })
    await openReading()
    await pressed(reading(chosen['reading.language']))
    // Hold an actual playback request open at the audio element until the peer arrives.
    await js(`(() => {
      const proto = HTMLMediaElement.prototype
      const originalPause = proto.pause
      const originalPlay = proto.play
      window.playback = null
      window.playbackPauses = 0
      proto.play = function() {
        if (!this.src.startsWith('lingo-asset://speech/')) return originalPlay.call(this)
        window.playback = this
        return Promise.resolve()
      }
      proto.pause = function() {
        if (this === window.playback) window.playbackPauses++
        return originalPause.call(this)
      }
    })()`)
    const speak = '[data-reading-speech] [data-speak-button]'
    await mouse(query(speak))
    await shown('[data-reading-speech] [data-speak=playing]')
    assert.deepEqual(requests, ['en-US'])
    const pauses = await js('window.playbackPauses')
    await arrive('reading.language')
    await pressed(reading(outside['reading.language']))
    assert.equal(await js('window.playbackPauses'), pauses)
    await js("window.playback.dispatchEvent(new Event('ended'))")
    await ready(window, `!${query('[data-reading-speech] [data-speak=playing]')}`)
    await mouse(query(speak))
    await shown('[data-reading-speech] [data-speak=playing]')
    assert.deepEqual(requests, ['en-US', 'ja-JP'])
  })
  await test('speaking practice keeps its opening language when a peer changes the reading language', async () => {
    await openReading()
    await pressed(reading(outside['reading.language']))
    const panel = '[data-speaking-panel]'
    await mouse(query('[data-reading-speech] [data-speaking-open]'))
    await shown(panel)
    try {
      const prompt = panel + ' [data-speaking] p[lang=ja]'
      await textIncludes(prompt, 'reader page 1')
      await arrive('reading.language', chosen['reading.language'])
      await pressed(reading(chosen['reading.language']))
      await textIncludes(prompt, 'reader page 1')
      const prior = spokenLanguages.length
      await press(panel + ' [data-speak-button]')
      await shown(panel + ' [data-speak=playing]')
      assert.deepEqual(spokenLanguages.slice(prior), ['ja-JP'])
    } finally {
      if (await js(`!!${query(panel)}`)) {
        await press(panel + ' > button[aria-label]')
        await ready(window, `!${query(panel)}`)
      }
    }
  })
  await test('a failed voice save reports the failure and shows the peer choice that arrived meanwhile', async () => {
    await openVoices()
    await textIncludes(voice, 'Charon')
    const before = await snapshot()
    const peerVoice = 'ja-JP-Chirp3-HD-Puck'
    await failSave(
      voiceKey,
      () => chooseVoice('Kore'),
      () => textIncludes(voice, 'Kore'),
      () => textIncludes(voice, 'Puck'),
      voiceError,
      async () => {
        await arrive(voiceKey, peerVoice)
        return { ...before, [voiceKey]: peerVoice }
      }
    )
  })
}

async function noLibrary() {
  await test(`${phase}: defaults hold with no library open and choices cannot be saved`, async () => {
    await shown('[data-folder-page=choice]')
    await ready(
      window,
      `window.folder.status().then(s => s.library === null && Boolean(s.root) === ${phase === 'missing'})`
    )
    await openVoices()
    await textIncludes(voice, 'Aoede')
    await shown(voice + ':is(:disabled,[aria-disabled=true])')
    await press('[data-study-page="japanese/vocabulary"]')
    await shown('[data-folder-page=choice]')
    assert.equal(await js(`!!${query('[data-review-kind], [data-reading-language]')}`), false)
    assert.deepEqual(await snapshot(), {})
    for (const [key, value] of Object.entries(outside))
      assert.deepEqual(
        await js(`window.settings.set(${JSON.stringify(key)}, ${JSON.stringify(value)})`),
        { ok: false, code: 'no_library' }
      )
    assert.deepEqual(await snapshot(), {})
  })
}

async function offlineLibrary(target: string) {
  await closeFolderTip(window)
  await test('an open library saves a choice locally while its folder is away and publishes it on return', async () => {
    const { root, library } = JSON.parse(
      await readFile(path.join(target, 'folder.json'), 'utf8')
    ) as { root: string; library: string }
    await ready(
      window,
      `window.folder.status().then(s => s.library === ${JSON.stringify(library)} && s.state === "missing" && !s.running)`
    )
    await openVoices()
    await textIncludes(voice, 'Aoede')
    await chooseVoice('Kore')
    const value = 'ja-JP-Chirp3-HD-Kore'
    await saved(voiceKey, value)
    await textIncludes(voice, 'Kore')
    assert.deepEqual(await treeOf(root), new Map(), 'no record on disk while the folder is away')

    await marker(root, library, 2)
    await js('window.folder.request("full")')
    await ready(
      window,
      'window.folder.status().then(s => s.state === "ours" && s.waiting === 0 && !s.running)'
    )
    const { lines } = await readPart(root, library)
    assert.deepEqual(
      lines.filter(({ kind, id }) => kind === 'setting' && id === voiceKey).map(({ data }) => data),
      [{ value }]
    )
  })
}

void app.whenReady().then(async () => {
  try {
    window = await startDesktop({
      show: false,
      update: null,
      pickDirectory: async () => null,
      fetchAi: forbidden,
      fetchPack: forbidden,
      fetchSpeech: async (request) => {
        const {
          voice: { languageCode }
        } = JSON.parse(String(request.body))
        requests.push(languageCode)
        return Response.json({ audioContent: mp3().toString('base64') })
      }
    })
    ipcMain.handle = handle
    window.webContents.setBackgroundThrottling(false)
    // A hidden window never ends an animation, so a closed list would stay; each load drops this.
    const still = () =>
      window.webContents.insertCSS(
        '*,*::before,*::after { animation: none !important; transition: none !important; }'
      )
    window.webContents.on('did-finish-load', () => void still())
    await still()
    if (phase === 'empty' || phase === 'missing') await noLibrary()
    else if (phase === 'offline') await offlineLibrary(profile)
    else await useLibrary(profile)
  } catch (error) {
    cases.push({ name: phase, error: String(error instanceof Error ? error.stack : error) })
  }
  await writeFile(path.join(profile, `${phase}.json`), JSON.stringify(cases))
  app.quit()
})
