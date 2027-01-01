import { observeDrive } from '../image-drive'
import { app, ipcMain, type BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { startDesktop } from '../../src/main/bootstrap'
import { openEngine } from '../../src/main/database/connection'
import { loadDeviceId } from '../../src/main/database'
import { createSpeakingStore } from '../../src/main/database/speaking'
import { createSpeakingOperations } from '../../src/main/use-cases/speaking'
import type { SpeakingAttempt } from '../../src/shared/contracts/speech'
import { wav } from '../folder-app-wav'
import { lineText } from '../folder-support'
import { mp3 } from '../read-aloud-fixture'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'

const root = process.env.LINGO_CRAFT_TEST_DATA
const library = process.env.LINGO_CRAFT_TEST_LIBRARY
if (!root || !library) throw new Error('Isolated audio profile and library required')
app.setPath('userData', root)
recordClosingQuestions(root)
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => ['en-US']

const completed = randomUUID()
const pending = randomUUID()
const completedText = 'Completed practice.'
const pendingText = 'Pending practice.'
const audio = wav()
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const signature = (bytes: Uint8Array) => bytes.length + ':' + digest(bytes)
const notices = '[data-folder-gone]'
const question = '[role="alertdialog"]'
let window: BrowserWindow
let paid = 0
let passes = 0
let checked = 0
let expired = false
let published: string
let beforeDelete: (() => Promise<void>) | undefined
const deletes: unknown[][] = []
const deleteAnswers: unknown[] = []
const cases: { name: string; error?: string }[] = []
const db = path.join(root, 'data', 'libraries', library, 'library.sqlite')
const payload = path.join(root, 'data', 'speech', library)

const handler = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  handler(channel, async (event, ...args) => {
    if (channel === 'speech-space:remove') {
      deletes.push(args)
      await beforeDelete?.()
    }
    const answer = await listener(event, ...args)
    if (channel === 'speech-space:remove') deleteAnswers.push(answer)
    // The actual folder clock in the built worker is the OS clock. A10 exercises expiry on
    // the real worker with a controllable clock. After the drive removes a real file here,
    // change only the location reason to exercise its renderer presentation as well.
    if (expired && channel === 'speech-space:list' && answer?.ok)
      return {
        ...answer,
        value: {
          ...answer.value,
          files: answer.value.files.map((row: { id: string }) =>
            row.id === completed ? { ...row, recordingState: 'expired' } : row
          )
        }
      }
    return answer
  })

const post = Worker.prototype.postMessage
Worker.prototype.postMessage = function (...args: Parameters<Worker['postMessage']>) {
  if (args[0]?.type === 'call' && args[0].command === 'folder.pass') passes++
  return post.apply(this, args)
}
app.on('browser-window-created', (_event, browser) => {
  const send = browser.webContents.send.bind(browser.webContents)
  browser.webContents.send = (channel, ...args) => {
    if (channel === 'folder:changed') checked++
    return send(channel, ...args)
  }
})

const js = <T>(code: string): Promise<T> => window.webContents.executeJavaScript(code)
const q = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')'
const shown = (selector: string) => ready(window, '!!' + q(selector))
const hidden = (selector: string) => ready(window, '!' + q(selector))
const text = (selector: string) => js<string>(q(selector) + '?.textContent ?? ""')
const press = (selector: string) => click(window, selector)
const asset = (name: string) => path.join(published, name)
const plain = (id: string) => asset('recordings/' + id + '.wav')
const kept = (change: string) => asset('recordings/kept/' + completed + '.' + change + '.wav')

async function put(file: string, bytes: Uint8Array | string) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, bytes)
}

async function until(label: string, condition: () => boolean | Promise<boolean>) {
  const end = Date.now() + 8000
  while (!(await condition())) {
    assert.ok(Date.now() < end, label)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function pass() {
  const before = checked
  await js('window.folder.request("full")')
  await until(
    'a folder pass finished',
    async () => checked > before && (await js('window.folder.status().then(s=>!s.running)'))
  )
}

async function latest(): Promise<SpeakingAttempt> {
  const response = await js<{ ok: boolean; attempts: SpeakingAttempt[] }>(
    'window.speech.attempts(' + JSON.stringify(completedText) + ',"en-US")'
  )
  assert.ok(response.ok)
  assert.equal(response.attempts.length, 1)
  return response.attempts[0]
}

async function openSpace() {
  await press('[data-settings-folder]')
  await hidden('[data-speech-space]')
  await press('[data-settings-speech]')
  await shown('[data-speech-space]')
  assert.equal(
    await js('typeof window.speechSpace.list'),
    'function',
    'the page has the new speech space API'
  )
  await ready(window, 'document.querySelectorAll("[data-audio-file]").length === 2')
}

function row(id: string) {
  // Reuse the existing row hook, accepting the raw attempt id and its former prefixed form.
  return ':is([data-audio-file="' + id + '"],[data-audio-file="recording:' + id + '"])'
}

function action(id: string, control: 'keep' | 'delete') {
  return row(id) + ' [data-audio-' + control + ']'
}

async function step(name: string, test: () => Promise<void>) {
  try {
    await test()
    cases.push({ name })
  } catch (error) {
    cases.push({
      name,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error)
    })
  }
}

async function seed() {
  const binding = JSON.parse(await readFile(path.join(root!, 'folder.json'), 'utf8'))
  assert.equal(binding.library, library)
  published = path.join(binding.root, 'Lingo Craft')
  const device = await loadDeviceId(path.join(root!, 'device.json'))
  const engine = await openEngine({
    file: db,
    libraryId: library,
    deviceId: device,
    backupDirectory: path.join(path.dirname(db), 'backups')
  })
  try {
    const ops = createSpeakingOperations({
      store: createSpeakingStore(engine),
      newId: randomUUID,
      now: () => new Date()
    })
    for (const [id, text] of [
      [completed, completedText],
      [pending, pendingText]
    ]) {
      await put(plain(id), audio)
      assert.equal(
        ops.begin(device, { id, text, language: 'en-US', durationMs: 1000, digest: digest(audio) })
          .kind,
        'created'
      )
    }
    ops.finish(device, completed, {
      kind: 'assessed',
      engine: 'fixture',
      result: {
        pronunciation: 88,
        accuracy: 89,
        fluency: 90,
        completeness: 100,
        recognized: completedText,
        words: []
      }
    })
  } finally {
    engine.close()
  }
}

async function pureOpening() {
  const bytes = mp3(11)
  const file = asset(
    'read-aloud/' + digest('a prior spoken request') + '.' + digest(bytes) + '.mp3'
  )
  await put(file, bytes)
  await pass()
  const before = passes
  const files = [file, plain(pending), plain(completed)]
  const snapshots = await Promise.all(
    files.map(async (name) => [signature(await readFile(name)), (await stat(name)).mtimeMs])
  )
  let opened = 0
  const observation = observeDrive([published, payload], (_call, operation, name) => {
    if (/\.(wav|mp3)$/.test(name) && /open|read|stream/i.test(operation)) opened++
  })
  try {
    for (let n = 0; n < 3; n++) {
      await openSpace()
      const totals = await text('[data-speech-space]')
      assert.match(totals, /read[\s-]*aloud/i)
      assert.match(totals, /kept/i)
      assert.match(totals, /wait/i)
      assert.match(totals, /16\.29\s*KiB/) // the one real 16,680 byte MP3
      assert.equal(await js('document.querySelectorAll("[data-audio-total]").length'), 4)
    }
  } finally {
    observation.restore()
  }
  assert.equal(opened, 0)
  assert.equal(passes, before, 'opening the space page did not start a folder pass')
  assert.equal(paid, 0)
  assert.deepEqual(
    await Promise.all(
      files.map(async (name) => [signature(await readFile(name)), (await stat(name)).mtimeMs])
    ),
    snapshots
  )
}

async function keepsAndGone() {
  await openSpace()
  assert.ok(
    await js(
      '!(' + q(action(pending, 'delete')) + ') || ' + q(action(pending, 'delete')) + '.disabled'
    )
  )
  const keptFolder = asset('recordings/kept')
  // A real non-directory blocks the first copy deterministically.
  await put(keptFolder, 'fixture obstruction')
  try {
    await press(action(completed, 'keep'))
    await until(
      'the wish is saved, but the file cannot be placed',
      async () => (await latest()).keep === 'copying'
    )
    assert.match(await text(row(completed)), /being kept/i)
    assert.equal(signature(await readFile(plain(completed))), signature(audio))
  } finally {
    await rm(keptFolder)
  }
  await pass()
  const yes = await latest()
  assert.ok(yes.keep === 'yes' && yes.keepChange)
  await openSpace()
  assert.match(await text(row(completed)), /kept|unkeep|take back/i)
  assert.equal(signature(await readFile(kept(yes.keepChange))), signature(audio))
  assert.equal(yes.result?.pronunciation, 88)

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64'
  )
  const image = asset('images/' + digest(png) + '.png')
  await put(image, png)
  await pass()
  // Drop the fallback plain file as well. A healthy plain copy would repair the kept one.
  await rm(plain(completed))
  await rm(kept(yes.keepChange))
  await rm(image)
  try {
    await pass()
    await shown(notices)
    assert.equal(await js('document.querySelectorAll(' + JSON.stringify(notices) + ').length'), 1)
    const message = await text(notices)
    assert.match(message, /images?/i)
    assert.match(message, /recordings?/i)
    assert.match(message, /Dropbox/i)
    assert.equal(message.match(/\b1\b/g)?.length, 2)
    await press('[data-folder-noted]')
    await hidden(notices)
    await pass()
    assert.equal(await js('!!' + q(notices)), false)
  } finally {
    await put(plain(completed), audio)
    await put(kept(yes.keepChange), audio)
    await put(image, png)
  }
  await pass()
  await openSpace()
  await press(action(completed, 'keep'))
  await until(
    'the click takes Keep back and removes its old file',
    async () =>
      (await latest()).keep === 'no' &&
      !(await readdir(keptFolder)).includes(path.basename(kept(yes.keepChange!)))
  )
  assert.equal((await latest()).result?.pronunciation, 88)
}

async function dismissDeletion(control: 'cancel' | 'confirm') {
  // The dialog stays mounted during its exit animation. Sample every DOM change
  // from the click to removal so a transient loss of the prompt text is observable.
  await js(`(() => {
    const dialog = ${q(question)};
    const expected = ${JSON.stringify(completedText)};
    if (!dialog?.textContent?.includes(expected)) throw new Error('Missing recording text');
    window.audioDeleteTextWasRetained = new Promise(resolve => {
      let retained = true;
      const observer = new MutationObserver(() => {
        if (!dialog.isConnected) {
          observer.disconnect();
          resolve(retained);
        } else if (!dialog.textContent?.includes(expected)) retained = false;
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
  })()`)
  await press(question + ' [data-audio-' + control + '-delete]')
  await hidden(question)
  return js<boolean>('window.audioDeleteTextWasRetained')
}

async function deletionAndLabels() {
  await openSpace()
  const attempt = await latest()
  assert.equal(attempt.keep, 'no')
  const current = attempt.keepChange
    ? asset('recordings/' + completed + '.' + attempt.keepChange + '.wav')
    : plain(completed)
  await press(action(completed, 'delete'))
  await shown(question)
  assert.match(await text(question), /(?:remove|delete).{0,90}from (?:this|the) folder/i)
  assert.equal(deletes.length, 0)
  assert.equal(signature(await readFile(current)), signature(audio))
  const textOnCancel = await dismissDeletion('cancel')
  assert.equal(deletes.length, 0)

  // Schedule the actual arrival of a future wish after the page's confirmation, before the
  // real remove IPC listener sees it. The simulated drive supplies one checksummed log line.
  await press(action(completed, 'delete'))
  await shown(question)
  beforeDelete = async () => {
    const device = randomUUID()
    const time = new Date().toISOString()
    const raw = lineText({
      library: library!,
      kind: 'recording-keep',
      id: completed,
      device,
      time,
      change: randomUUID(),
      data: { kept: true }
    })
    await put(asset('learning/speaking/' + time.slice(0, 7) + '.' + device + '.jsonl'), raw + '\n')
    await pass()
    assert.equal((await latest()).keep, 'yes')
  }
  try {
    await press(question + ' [data-audio-confirm-delete]')
    await hidden(question)
    await until(
      'stale answer is refused with its original evidence',
      () => deleteAnswers.length === 1
    )
    assert.deepEqual(deletes[0], [completed, { digest: digest(audio), change: attempt.keepChange }])
    assert.equal((deleteAnswers[0] as { ok?: boolean }).ok, false)
    assert.equal(signature(await readFile(current)), signature(audio))
    await shown('[data-audio-space-error]')
  } finally {
    beforeDelete = undefined
  }
  await openSpace()
  await press(action(completed, 'keep'))
  await until('Keep has been taken back', async () => (await latest()).keep === 'no')
  await pass()
  await openSpace()

  const latestPlain = asset('recordings/' + completed + '.' + (await latest()).keepChange + '.wav')
  const originals = [...new Set([plain(completed), current, latestPlain])]
  await Promise.all(originals.map((file) => rm(file, { force: true })))
  let keepDisabled: boolean
  try {
    await pass()
    await openSpace()
    assert.match(await text(row(completed)), /not in the folder/i)
    assert.equal((await latest()).keep, 'no')
    keepDisabled = await js<boolean>(q(action(completed, 'keep')) + '?.disabled === true')
    expired = true
    await openSpace()
    assert.match(await text(row(completed)), /removed after 30 days of use/i)
    assert.equal((await latest()).result?.pronunciation, 88)
  } finally {
    expired = false
    await Promise.all(originals.map((file) => put(file, audio)))
  }
  await pass()
  await openSpace()
  const changedBack = await latest()
  await press(action(completed, 'delete'))
  await shown(question)
  const textOnConfirm = await dismissDeletion('confirm')
  await until(
    'confirmed deletion retained the score',
    async () => (await latest()).recordingState === 'deleted'
  )
  assert.deepEqual(deletes[1], [
    completed,
    { digest: digest(audio), change: changedBack.keepChange }
  ])
  assert.equal((await latest()).result?.pronunciation, 88)
  for (const file of originals) await assert.rejects(stat(file), { code: 'ENOENT' })
  assert.equal(signature(await readFile(plain(pending))), signature(audio))
  assert.deepEqual(
    { keepDisabled, textOnCancel, textOnConfirm },
    { keepDisabled: true, textOnCancel: true, textOnConfirm: true }
  )
}

app.whenReady().then(async () => {
  try {
    await seed()
    window = await startDesktop({
      show: false,
      fetchSpeech: async () => {
        paid++
        throw new Error('read-only speech space must never buy audio')
      }
    })
    assert.equal(window.isVisible(), false)
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await press('[data-settings-language]')
    await press('[data-language-option="en"]')
    await pass()
    await step('B17 opening the space page is pure', pureOpening)
    await step('A6–A9 A13 Keep states, scores, combined notice and acknowledgement', keepsAndGone)
    await step('A10–A12 recording states and confirmed deletion', deletionAndLabels)
    assert.equal(paid, 0)
    const passed = cases.every((entry) => !entry.error)
    await writeFile(
      path.join(root, 'audio-space.json'),
      JSON.stringify({ passed, completed, pending, cases }, null, 2)
    )
    if (!passed) throw new Error(JSON.stringify(cases))
    for (const locale of ['zh-CN', 'en', 'ja']) {
      for (const theme of ['light', 'dark']) {
        await press('[data-settings-language]')
        await press('[data-language-option="' + locale + '"]')
        await press('[data-settings-theme]')
        await press('[data-theme-option="' + theme + '"]')
        await openSpace()
        // The hidden window hands out the frame before the last change at first.
        await js('document.querySelector("[data-speech-space]").scrollIntoView()')
        await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
        await new Promise((resolve) => setTimeout(resolve, 200))
        const screenshot = await window.webContents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true
        })
        await writeFile(
          path.join(root, 'audio-space-' + locale + '-' + theme + '.png'),
          screenshot.toPNG()
        )
      }
    }
    app.quit()
  } catch (error) {
    console.error(error)
    await writeFile(path.join(root, 'audio-space-failure.txt'), String(error))
    app.exit(1)
  }
})
