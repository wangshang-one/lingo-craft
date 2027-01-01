import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { ipcMain } from 'electron'
import type { Tools } from './folder-entry'
import type { Watching } from '../../src/main/drive'
import type { Finding } from '../../src/main/drive/look'
import type { FolderMessage, FolderStatus } from '../../src/shared/contracts/folder'
import { TEST_DRIVE_NAME } from '../fixtures/drive-cloud-root'
import { driveWords, LOCALES, type Locale } from './patterns'
import { closeFolderTip, menu, pausePage } from './ui'

const sign = '[data-drive-status]'
const waiting = '[data-drive-waiting]'
const close = '[data-drive-close-now]'
const edit = '最後の入力 — the edit made before closing'
const fixtureNote = 'Cloud drive close fixture'
const toRemove = 'Cloud drive removal fixture'
const place = 'fixture-volume:1'

export function drivePhases(t: Tools): Record<string, () => Promise<void>> {
  let closing = false
  let answer: Finding | null = { name: 'Fixture Drive', files: [], place }
  let onProbe:
    ((only: readonly string[] | undefined) => Promise<Finding | null> | Finding | null) | undefined
  let onFolderChanged: ((message: FolderMessage) => void) | undefined
  let saves = 0
  let closingLooks = 0
  let watch: Watching
  let reason: string | null = null
  const marker = path.join(t.folder, 'Lingo Craft', 'vault.json')
  const pending = { name: 'Fixture Drive', files: ['Lingo Craft/vault.json'], place }
  const namedPending = (name: string | null) => ({ ...pending, name })

  function database<T>(run: (db: DatabaseSync) => T, readOnly = true) {
    const { library } = JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8'))
    const file = path.join(t.root, 'data', 'libraries', library, 'library.sqlite')
    const db = new DatabaseSync(file, { readOnly, timeout: 2000 })
    try {
      return run(db)
    } finally {
      db.close()
    }
  }
  const editPersisted = () =>
    database((db) =>
      db
        .prepare('SELECT body_json FROM notes')
        .all()
        .some(({ body_json }) => String(body_json).includes(edit))
    )
  function publishedEditFile(id: string) {
    const note = t.part('notes', id)
    if (!existsSync(note)) return
    return readdirSync(note)
      .filter((file) => file.endsWith('.json'))
      .map((file) => path.join(note, file))
      .find((file) => readFileSync(file, 'utf8').includes(edit))
  }
  const editPublished = (id: string) => !!publishedEditFile(id)
  function refuseEdit() {
    database(
      (db) =>
        db.exec(
          'CREATE TRIGGER test_drive_refuse BEFORE UPDATE OF body_json ON notes ' +
            "BEGIN SELECT RAISE(ABORT, 'drive test: write refused'); END"
        ),
      false
    )
  }

  async function open(
    locale: Locale = 'en',
    theme: 'dark' | 'light' = 'light',
    realDrive = false,
    deferWatch = false
  ) {
    const endReason = {
      set(text: string) {
        reason = text
        return true
      },
      clear() {
        reason = null
        t.tell('reason-cleared')
      }
    }
    if (realDrive) await t.open({ endReason })
    else
      await t.open({
        drive: {
          watch: (_root: string, told: typeof watch) => {
            watch = told
            if (!deferWatch) told.began(place)
            return () => {}
          },
          probe: {
            async look(
              _root: string,
              _library: string,
              only: readonly string[] | undefined,
              signal: AbortSignal
            ) {
              if (!closing) return onProbe ? onProbe(only) : answer
              const index = ++closingLooks
              if (index === 1) t.tell('first-look-started', Date.now())
              t.tell('look-' + index, { whole: only === undefined, saves })
              signal.addEventListener('abort', () => t.tell('aborted-' + index), { once: true })
              return onProbe ? onProbe(only) : answer
            }
          }
        },
        endReason
      })
    const window = t.window()
    const page = window.webContents
    const send = page.send.bind(page)
    let waitMessages = 0
    page.send = (channel, ...args) => {
      if (channel === 'folder:save') t.tell('save-' + ++saves)
      if (channel === 'folder:drive-waiting' && args[0])
        t.tell('waiting-' + ++waitMessages, args[0])
      if (channel === 'folder:changed') onFolderChanged?.(args[0] as FolderMessage)
      send(channel, ...args)
    }
    window.once('closed', () => t.tell('window-closed', Date.now()))
    window.on('query-session-end', () => t.tell('windows-reason', reason))
    const handle = window.getNativeWindowHandle()
    t.tell(
      'hwnd',
      (handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString()
    )
    await closeFolderTip(window)
    if (locale !== 'zh-CN') {
      await t.press('[data-settings-language]')
      await t.press('[data-language-option="' + locale + '"]')
    }
    await t.until('program locale', () =>
      t.js('document.documentElement.lang === ' + JSON.stringify(locale))
    )
    await t.press('[data-settings-theme]')
    await t.press(`[data-theme-option="${theme}"]`)
    await t.until('chosen theme', () =>
      t.js('document.documentElement.classList.contains("dark") === ' + (theme === 'dark'))
    )
  }

  function start(by: 'menu' | 'window' = 'menu') {
    closing = true
    if (by === 'menu') t.app.quit()
    else t.window().close()
  }

  async function waitingText(locale: Locale, name: string | null, saved: boolean) {
    const words = driveWords(locale, name, 1, saved)
    await t.shown(waiting)
    const message = String(await t.js(t.q(waiting) + '.innerText')).replace(/\s+/g, ' ')
    assert.ok(message.includes(words.waiting), message)
    assert.ok(message.includes(words.pending), message)
    assert.equal(message.includes(words.saved), saved, message)
    assert.equal((await t.text(close)).trim(), words.button)
    const messageFromMain = await t.hear('waiting-1')
    assert.deepEqual(messageFromMain, { status: { state: 'unconfirmed', name, files: 1 }, saved })
  }

  async function readyEdit() {
    const id = await t.createNote(fixtureNote)
    await t.pass()
    await t.openNote(fixtureNote)
    refuseEdit()
    await t.write(t.BODY, edit)
    assert.equal(editPersisted(), false)
    return id
  }

  function dictionaryEvidence() {
    const data = database((db) => {
      const dictionaries = db
        .prepare('SELECT id FROM dictionaries')
        .all()
        .map(({ id }) => String(id))
      const marks = db.prepare("SELECT item FROM folder_rows WHERE kind='dictionary'").all()
      const waiting = Number(
        db.prepare('SELECT count(*) AS count FROM folder_rows WHERE waiting=1').get()!.count
      )
      return { dictionaries, marks, waiting }
    })
    const installed = t.part('dictionaries')
    const finished = existsSync(installed)
      ? readdirSync(installed, { recursive: true })
          .filter((file) => /\.(mdx|css)$/.test(String(file)))
          .map((file) => String(file))
      : []
    const { library } = JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8'))
    const records = t.part('dictionaries/index')
    const lines = new Set(
      existsSync(records)
        ? readdirSync(records, { recursive: true })
            .filter((file) => String(file).endsWith('.jsonl'))
            .flatMap((file) => readFileSync(path.join(records, String(file)), 'utf8').split('\n'))
        : []
    )
    const matching = data.marks.filter(({ item }) => {
      const current = String(item)
      const { v, ...rest } = JSON.parse(current)
      const bare = JSON.stringify({ v, library, ...rest })
      const line = bare.slice(0, -1) + ',"sum":"' + t.sha(bare).slice(0, 16) + '"}'
      return data.dictionaries.includes(JSON.parse(current).id) && lines.has(line)
    })
    return {
      ids: data.dictionaries,
      files: finished.map((file) => path.extname(file)).sort(),
      recorded: matching.length,
      waiting: data.waiting
    }
  }

  async function closeDuringImport(companion: boolean) {
    // Observe the real save acknowledgment so we release the held file after
    // the page has saved and the closing can reach the dictionary.
    let acknowledged = false
    const handle = ipcMain.handle
    ipcMain.handle = (channel, listener) => {
      handle.call(
        ipcMain,
        channel,
        channel === 'folder:saved'
          ? async (event, ...args) => {
              const result = await listener(event, ...args)
              acknowledged = args[1] === true
              return result
            }
          : listener
      )
    }
    try {
      await open()
    } finally {
      ipcMain.handle = handle
    }
    const rename = fs.rename
    const openFile = fs.open
    let copying = 0
    let renamed = false
    fs.open = async (...args) => {
      if (String(args[0]).endsWith('.part') && args[1] === 'wx')
        t.tell('dictionary-copy-' + ++copying)
      return openFile(...args)
    }
    fs.rename = async (from, to) => {
      if (String(from).endsWith('.part') && String(to).endsWith('.mdx')) {
        t.tell('dictionary-rename-entered')
        await t.hear('publish-dictionary')
        await rename(from, to)
        renamed = true
      } else await rename(from, to)
    }
    syncBuiltinESMExports()
    try {
      await t.press('[data-dictionary-navigation]')
      await t.shown('[data-dictionary-import]')
      await t.press('[data-dictionary-import]')
      await t.shown('[data-dictionary-confirm]')
      if (companion) await t.shown('[data-dictionary-companion="fixture.css"][aria-checked="true"]')
      await t.press('[data-dictionary-confirm]')
      await t.hear('dictionary-rename-entered')
      onProbe = () => {
        t.tell('dictionary-at-probe', { renamed, ...dictionaryEvidence() })
        onProbe = undefined
        return answer
      }
      start()
      await t.until('the renderer acknowledged its save', () => acknowledged)
      t.tell('closing-during-import')
      // The instrumentation remains active in this isolated process until it
      // exits, even if a drive question is skipped.
    } catch (error) {
      fs.rename = rename
      fs.open = openFile
      syncBuiltinESMExports()
      throw error
    }
  }

  function waitingNote(id: string) {
    return database(
      (db) =>
        db.prepare("SELECT waiting FROM folder_rows WHERE kind='note-file' AND id=?").get(id)
          ?.waiting
    )
  }

  async function closeWithRefusedPass(reply: Finding) {
    answer = null
    await open()
    const id = await readyEdit()
    const directory = t.part('notes', id)
    const backup = path.join(t.folder, 'previous-note-directory')
    // mkdir at the note's path fails immediately on a real file, on both Windows
    // and POSIX. The old published text is kept for the restart.
    renameSync(directory, backup)
    writeFileSync(directory, 'file blocking the note directory', { flag: 'wx' })
    onFolderChanged = ({ status }) => {
      if (!closing) return
      if (status.drive.state !== 'unknown') t.tell('drive-result-during-refusal', status.drive)
      if (
        status.skipped.some(
          ({ file }) => file === directory || file.startsWith(directory + path.sep)
        )
      ) {
        t.tell('refused-pass', { saved: editPersisted(), waiting: waitingNote(id) })
      }
    }
    const resume = await pausePage(t.window())
    try {
      start()
      await t.hear('save-1')
      database((db) => db.exec('DROP TRIGGER test_drive_refuse'), false)
      onProbe = () => reply
      t.tell('refused-note', id)
    } finally {
      await resume()
    }
  }

  async function closeWithPassUnderWay(released: boolean, reply = pending) {
    answer = null
    let startFirstPass: (() => void) | undefined
    if (released) {
      // Let the runner acquire its real marker oplock before the first pass
      // reaches the database thread. Later passes and all replies run normally.
      const send = Worker.prototype.postMessage
      Worker.prototype.postMessage = function (message, transferList) {
        if (!startFirstPass && message?.command === 'folder.pass') {
          startFirstPass = () => send.call(this, message, transferList)
          return
        }
        send.call(this, message, transferList)
      }
      try {
        await open()
        await t.until('the first pass has been requested', () => startFirstPass)
      } finally {
        Worker.prototype.postMessage = send
      }
    } else {
      await open()
      await t.pass()
    }
    const before = (await t.status()).checkedAt
    if (released) assert.equal(before, null, 'no pass has read the folder before closing')
    let passEnded = false
    onFolderChanged = ({ status }) => {
      if (!closing) return
      if (!status.running && status.checkedAt && status.checkedAt !== before) passEnded = true
      if (status.drive.state === 'confirmed') t.tell('pass-drive-confirmed')
    }
    t.tell('ready')
    await t.hear('start-pass')
    if (startFirstPass) startFirstPass()
    else void t.js('window.folder.request("full")').catch(() => undefined)
    await t.hear('close')
    if (released) {
      let pendingLook = false
      let subsetCleared = false
      onProbe = (only) => {
        // An opening look can start synchronously before the completed pass
        // reaches the page. Its answer cannot supply the waiting notice.
        if (!passEnded) return null
        if (only !== undefined) {
          assert.ok(pendingLook, 'the subset follows a whole look after the pass')
          assert.equal(subsetCleared, false, 'the cleared subset needs a whole look next')
          assert.deepEqual(only, pending.files)
          subsetCleared = true
          t.tell('closing-subset-cleared', only)
          return { ...pending, files: [] }
        }
        if (subsetCleared) {
          t.tell('closing-verification-look')
          // Leave the whole verification in flight while the user skips it.
          // Only this look could confirm everything.
          return new Promise<Finding>(() => {})
        }
        if (!pendingLook) {
          pendingLook = true
          t.tell('closing-whole-look', { passEnded, saves })
        }
        return pending
      }
    } else {
      onProbe = () => reply
    }
    t.tell('close-started', Date.now())
    start(released ? 'window' : 'menu')
    if (released) {
      await waitingText('en', pending.name, true)
      t.tell('waiting-checked')
      await t.hear('closing-verification-look')
      await t.shown(waiting)
      assert.equal((await t.status()).drive.state === 'confirmed', false)
      await t.press(close)
    }
  }

  async function driveSignWithBusyDatabase(event: 'changed' | 'lost', mode: 'held' | 'error') {
    const testLateRead = event === 'changed' && mode === 'held'
    let holdPageReply: ((status: FolderStatus) => Promise<FolderStatus>) | undefined
    const handle = ipcMain.handle
    if (testLateRead)
      ipcMain.handle = (channel, listener) =>
        handle.call(
          ipcMain,
          channel,
          channel === 'folder:status'
            ? async (event, ...args) => {
                const status: FolderStatus = await listener(event, ...args)
                const hold = holdPageReply
                holdPageReply = undefined
                return hold ? hold(status) : status
              }
            : listener
        )
    try {
      await open()
    } finally {
      ipcMain.handle = handle
    }
    await t.folderPage()
    const confirmed = sign + '[data-drive-status="confirmed"]'
    const unconfirmed = sign + '[data-drive-status="unconfirmed"]'
    await t.shown(confirmed)
    const original = watch
    const send = Worker.prototype.postMessage
    const release: (() => void)[] = []
    let counts = 0
    let rejected = 0
    Worker.prototype.postMessage = function (message, transferList) {
      if (message?.type !== 'call' || message.command !== 'folder.counts') {
        send.call(this, message, transferList)
        return
      }
      counts++
      if (mode === 'held') release.push(() => send.call(this, message, transferList))
      else
        queueMicrotask(() => {
          rejected++
          this.emit('message', {
            type: 'reply',
            id: message.id,
            ok: false,
            error: { code: 'internal', message: 'fixture refused folder.counts' }
          })
        })
    }
    let statusRequest: 'answered' | 'rejected' | undefined
    try {
      // An explicit read demonstrates that counts are really unavailable even
      // when the drive notification itself no longer requests them.
      const checking = t.status().then(
        () => {
          statusRequest = 'answered'
        },
        () => {
          statusRequest = 'rejected'
        }
      )
      await t.until('folder.counts was intercepted', () => counts > 0)
      answer = null
      original[event]()
      if (mode === 'error') {
        await checking
        assert.equal(statusRequest, 'rejected')
        assert.ok(rejected > 0)
      }
      await t.until(
        'the old confirmation is revoked before counts are released',
        async () => !(await t.has(sign)),
        4000
      )
      if (mode === 'held') assert.equal(statusRequest, undefined)

      if (event === 'changed' && mode === 'held') {
        let countsAtLook: number | undefined
        await t.js(`(() => {
          let showedConfirmation = false
          const observer = new MutationObserver(() => {
            if (${t.q(confirmed)}) showedConfirmation = true
          })
          observer.observe(document.body, {
            subtree: true, childList: true, attributes: true, attributeFilter: ['data-drive-status']
          })
          window.finishDriveObservation = () => {
            observer.disconnect()
            return showedConfirmation
          }
        })()`)
        onProbe = (only) => {
          assert.equal(only, undefined)
          countsAtLook = counts
          return { ...pending, files: [] }
        }
        watch.changed()
        await t.until(
          'the whole confirmation is waiting on fresh counts',
          () => countsAtLook !== undefined && counts > countsAtLook
        )
        assert.equal(await t.has(sign), false)
        assert.equal(statusRequest, undefined)

        onProbe = undefined
        answer = pending
        watch.changed()
        await t.until(
          'unconfirmed reaches the window while counts are held',
          () => t.has(unconfirmed),
          4000
        )
        assert.equal(await t.js('window.finishDriveObservation()'), false)
        assert.equal(statusRequest, undefined)
      }
    } finally {
      Worker.prototype.postMessage = send
      for (const reply of release) reply()
    }

    if (event === 'lost')
      await t.until('a new watch starts after the loss', () => watch !== original)
    const recovered = 'Recovered Drive'
    let scope: readonly string[] | undefined
    onProbe = (only) => {
      scope = only
      return { ...pending, name: recovered, files: [] }
    }
    watch.changed()
    await t.until(
      'a new whole look confirms after counts recover',
      async () => (await t.text(confirmed)).trim() === driveWords('en', recovered, 1).confirmed
    )
    assert.equal(scope, undefined)
    if (testLateRead) {
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let captured: FolderStatus | undefined
      let checkedAt: string | undefined
      let interveningChanges = 0
      holdPageReply = async (status) => {
        captured = status
        // The changed time shows that the renderer consumed this very reply.
        checkedAt = new Date(Date.parse(status.checkedAt!) + 60_000).toISOString()
        onFolderChanged = () => interveningChanges++
        await held
        return { ...status, checkedAt }
      }
      try {
        // Do not call window.folder.status here. This is the provider's own poll.
        await t.until('FolderProvider has a confirmed reply in flight', () => captured)
        assert.deepEqual(captured!.drive, { state: 'confirmed', name: recovered })
        assert.equal(captured!.waiting, 0)
        assert.ok(checkedAt)
        const time = new Date(checkedAt).toLocaleTimeString('en', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        })
        const line = '[data-folder-status="folderChecked"]'
        assert.equal((await t.text(line)).includes(time), false)
        onProbe = undefined
        answer = null
        watch.changed()
        await t.until(
          'the in-flight page read does not delay withdrawal',
          async () => !(await t.has(sign)),
          4000
        )
        release()
        await t.until(
          'FolderProvider applied the held reply’s folder time',
          async () => (await t.text(line)).includes(time),
          4000
        )
        assert.equal(
          await t.has(confirmed),
          false,
          'B-Z9: the late reply cannot bring the sign back'
        )
        assert.equal(
          interveningChanges,
          0,
          'the reply must not be dropped by a newer folder message'
        )
      } finally {
        holdPageReply = undefined
        onFolderChanged = undefined
        release()
      }
    }
    t.tell('drive-sign-checked')
    start()
  }

  const phases: Record<string, () => Promise<void>> = {
    async 'drive-save-last-pass'() {
      await open()
      const id = await readyEdit()
      const directory = t.part('notes', id)
      const filename = readdirSync(directory).find((file) => file.endsWith('.json'))
      assert.ok(filename)
      t.tell('old-note', path.join(directory, filename))
      await t.hear('close')
      const resume = await pausePage(t.window())
      try {
        start('window')
        await t.hear('save-1')
        t.app.quit()
        assert.equal(
          closingLooks,
          0,
          'a second request during saving cannot skip into the drive check'
        )
        database((db) => db.exec('DROP TRIGGER test_drive_refuse'), false)
        let unconfirmedNote: string | undefined
        onProbe = (only) => {
          if (only) {
            assert.ok(unconfirmedNote)
            assert.deepEqual(only, [unconfirmedNote])
            t.tell('pending-note-subset', only[0])
            onProbe = undefined
            answer = { ...pending, files: [] }
            return answer
          }
          const file = publishedEditFile(id)
          t.tell('at-probe', { persisted: editPersisted(), published: !!file })
          assert.ok(file, 'the pending file is the note output from the last pass')
          unconfirmedNote = path.relative(t.folder, file).split(path.sep).join('/')
          t.tell('pending-note', unconfirmedNote)
          return { ...pending, files: [unconfirmedNote] }
        }
      } finally {
        await resume()
      }
      await waitingText('en', pending.name, true)
      assert.equal(editPersisted(), true)
      assert.equal(editPublished(id), true)
      assert.equal(saves, 1)
      t.tell('waiting-checked')
    },

    'drive-last-timeout': () => closeWithPassUnderWay(false),
    'drive-last-timeout-confirmed': () => closeWithPassUnderWay(false, { ...pending, files: [] }),
    'drive-last-release': () => closeWithPassUnderWay(true),

    async 'drive-watch-delayed-close'() {
      answer = pending
      await open('en', 'light', false, true)
      const id = await readyEdit()
      await t.until('watch startup is held', () => watch)
      let databaseEnded = false
      const send = Worker.prototype.postMessage
      Worker.prototype.postMessage = function (message, transferList) {
        if (message?.type === 'close')
          this.once('exit', (code) => {
            databaseEnded = code === 0
          })
        send.call(this, message, transferList)
      }
      try {
        const resume = await pausePage(t.window())
        try {
          start('window')
          await t.hear('save-1')
          database((db) => db.exec('DROP TRIGGER test_drive_refuse'), false)
        } finally {
          await resume()
        }
        await t.until('the database has closed with the watch still held', () => databaseEnded)
      } finally {
        Worker.prototype.postMessage = send
      }
      assert.equal(editPersisted(), true)
      assert.equal(editPublished(id), true)
      assert.equal(closingLooks, 0)
      assert.equal(await t.has(waiting), false)
      assert.equal(await t.has(close), false)
      t.tell('saved-before-watch')
      await t.hear('begin-watch')
      assert.equal(t.window().isDestroyed(), false)
      assert.equal(await t.has(waiting), false)
      watch.began(place)
      await waitingText('en', pending.name, true)
      t.tell('waiting-checked')
      await t.press(close)
    },

    async 'drive-critical'() {
      await open()
      await t.pass()
      closing = true
      answer = pending
      t.tell('ready-for-critical')
    },

    'drive-dictionary': () => closeDuringImport(false),
    'drive-dictionary-partial': () => closeDuringImport(true),

    async 'drive-dictionary-resume'() {
      await open()
      await t.until('the interrupted dictionary is registered after restart', () => {
        const info = dictionaryEvidence()
        return info.ids.length === 1 && info.files.length === 2
      })
      await t.pass()
      t.tell('dictionary-resumed', dictionaryEvidence())
      start()
    },

    'drive-refused-confirmed': () => closeWithRefusedPass({ ...pending, files: [] }),
    'drive-refused-unconfirmed': () => closeWithRefusedPass(pending),

    async 'drive-refused-reopen'() {
      const id = (await t.hear('expected-note')) as string
      await open()
      await t.pass()
      t.tell('refused-recovered', {
        saved: String((await t.read(id)).bodyJson).includes(edit),
        published: editPublished(id),
        waiting: waitingNote(id)
      })
      start()
    },

    async 'drive-real-worker'() {
      await open('en', 'light', true)
      await t.folderPage()
      const unconfirmed = sign + '[data-drive-status="unconfirmed"]'
      await t.shown(unconfirmed)
      assert.deepEqual((await t.status()).drive, {
        state: 'unconfirmed',
        name: TEST_DRIVE_NAME,
        files: 3
      })
      assert.equal((await t.text(unconfirmed)).trim(), driveWords('en', TEST_DRIVE_NAME, 3).pending)
      t.tell('real-unconfirmed')
      await t.hear('files-marked')
      const confirmed = sign + '[data-drive-status="confirmed"]'
      await t.shown(confirmed)
      assert.deepEqual((await t.status()).drive, { state: 'confirmed', name: TEST_DRIVE_NAME })
      assert.equal((await t.text(confirmed)).trim(), driveWords('en', TEST_DRIVE_NAME, 3).confirmed)
      t.tell('real-confirmed')
      start()
    },

    async 'drive-discard'() {
      await open()
      await readyEdit()
      t.answer(1)
      answer = pending
      start()
      await waitingText('en', pending.name, false)
      assert.equal(t.questions.length, 1)
      assert.equal(editPersisted(), false)
      t.tell('waiting-checked')
      await t.press(close)
    },

    async 'drive-seed'() {
      answer = null
      await open()
      const gone = await t.createNote(toRemove)
      await t.pass()
      assert.ok(readdirSync(t.part('notes', gone)).length > 0)
      // The database keeps the deletion and the new text due while the marker is away.
      renameSync(marker, path.join(t.folder, 'held-marker'))
      await t.press('[data-notes-navigation]')
      await t.shown('[data-note-id="' + gone + '"]')
      await menu(t.window(), '[data-note-id="' + gone + '"]', '[data-note-menu-trash]')
      await t.gone('[data-note-id="' + gone + '"]')
      await t.press('[data-notes-trash]')
      await t.shown('[data-note-id="' + gone + '"]')
      await menu(t.window(), '[data-note-id="' + gone + '"]', '[data-note-menu-purge]')
      await t.shown('[data-note-purge-confirm]')
      await t.press('[data-note-purge-confirm]')
      await t.gone('[data-note-id="' + gone + '"]')
      const due = await t.createNote(fixtureNote)
      assert.ok(readdirSync(t.part('notes', gone)).length > 0)
      assert.equal(existsSync(t.part('notes', due)), false)
      const marks = database((db) =>
        db
          .prepare('SELECT kind FROM folder_rows WHERE waiting=1 AND id IN (?, ?) ORDER BY kind')
          .all(gone, due)
      ).map(({ kind }) => kind)
      assert.ok(marks.includes('note-deletion'), 'the removal is due')
      assert.ok(marks.includes('note-file'), 'the new note copy is due')
      t.tell('due-notes', { gone, due })
      start()
    },

    async 'drive-same-script'() {
      const restored = path.join(t.folder, 'held-marker')
      const confirmed = await t.hear('confirmed-reply')
      answer = confirmed ? { ...pending, files: [] } : null
      await open()
      renameSync(restored, marker)
      await t.pass()
      start()
    }
  }

  for (const mode of [
    'confirmed',
    'unknown',
    'pending-unknown',
    'window',
    'menu',
    'hang-api',
    'hang-window',
    'hang-menu',
    'windows'
  ] as const) {
    phases['drive-' + mode] = async () => {
      await open()
      await t.folderPage()
      await t.shown(sign + '[data-drive-status="confirmed"]')
      answer =
        mode === 'confirmed' ? { ...pending, files: [] } : mode === 'unknown' ? null : pending
      if (mode.startsWith('hang')) onProbe = () => new Promise(() => {})
      start()
      if (mode === 'confirmed' || mode === 'unknown') return
      if (mode.startsWith('hang')) {
        await t.hear('look-1')
        assert.equal(await t.has(waiting), false, 'no notice before the first answer')
        assert.equal(await t.has(close), false, 'no waiting button before the first answer')
      } else await waitingText('en', pending.name, true)
      t.tell('ready-to-skip', Date.now())
      await t.hear('skip')
      if (mode === 'hang-api') void t.js('window.folder.closeNow()').catch(() => undefined)
      if (mode === 'window' || mode === 'hang-window') t.window().close()
      if (mode === 'menu' || mode === 'hang-menu') t.app.quit()
      if (mode === 'pending-unknown' || mode === 'windows') answer = null
    }
  }

  for (const event of ['changed', 'lost'] as const)
    for (const mode of ['held', 'error'] as const)
      phases['drive-sign-' + event + '-' + mode] = () => driveSignWithBusyDatabase(event, mode)

  for (const locale of LOCALES) {
    for (const theme of ['light', 'dark'] as const) {
      phases['drive-ui-' + locale + '-' + theme] = async () => {
        answer = null
        await open(locale, theme)
        await t.folderPage()
        await t.until('the drive watcher is available', () => watch)
        assert.equal(await t.has(sign), false, 'unknown has no sign')
        assert.equal(await t.has(waiting), false)
        assert.equal(await t.has(close), false)
        const name = theme === 'dark' ? null : 'Fixture Drive'
        answer = { ...namedPending(name), files: [] }
        watch.changed()
        const confirmed = sign + '[data-drive-status="confirmed"]'
        await t.shown(confirmed)
        assert.equal((await t.text(confirmed)).trim(), driveWords(locale, name, 1).confirmed)
        await t.capture('drive-confirmed-' + locale + '-' + theme + '.png')
        answer = namedPending(name)
        watch.changed()
        const unconfirmed = sign + '[data-drive-status="unconfirmed"]'
        await t.shown(unconfirmed)
        assert.equal((await t.text(unconfirmed)).trim(), driveWords(locale, name, 1).pending)
        await t.capture('drive-unconfirmed-' + locale + '-' + theme + '.png')
        if (locale === 'en') {
          const words = driveWords(locale, name, 2)
          answer = { ...namedPending(name), files: [...pending.files, 'another.txt'] }
          watch.changed()
          await t.until(
            'plural unconfirmed',
            async () => (await t.text(unconfirmed)).trim() === words.pending
          )
          answer = namedPending(name)
        }
        start()
        await waitingText(locale, name, true)
        await t.capture('drive-waiting-' + locale + '-' + theme + '.png')
        t.tell('waiting-checked')
        if (process.platform === 'win32') await t.hear('skip')
        await t.press(close)
      }
    }
  }
  return phases
}
