import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { MessageBoxOptions } from 'electron'
import type { Tools } from './folder-entry'
import { LOCALES, WINDOWS_END_REASON, type Locale } from './patterns'
import { closeFolderTip, pausePage } from './ui'

export const WINDOWS_END_PREFIX = 'windows-end-'
const TITLE = 'Windows end fixture'
const EDIT = '最後の入力 — unsaved before the Windows question'
const SPOKEN = '食べる'
const SOURCE_ID = 1358280

export function windowsEndPhases(
  t: Tools,
  answerQuestion: (answer: (options: MessageBoxOptions, index: number) => Promise<number>) => void
): Record<string, () => Promise<void>> {
  const { js, shown, press, tell, hear, until } = t

  function database<T>(work: (db: DatabaseSync) => T, readOnly = true): T {
    const { library } = JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8'))
    const db = new DatabaseSync(path.join(t.root, 'data', 'vaults', library, 'library.sqlite'), {
      readOnly,
      timeout: 2000
    })
    try {
      return work(db)
    } finally {
      db.close()
    }
  }

  // Real SQLite refusals, limited to the disposable database and the stated writes.
  function refuse(name: string, operation: string, when = '1') {
    database(
      (db) =>
        db.exec(
          `CREATE TRIGGER test_${name} BEFORE ${operation} WHEN ${when}
           BEGIN SELECT RAISE(ABORT, 'Windows end test: write refused'); END`
        ),
      false
    )
  }
  function allow(...names: string[]) {
    database((db) => db.exec(names.map((name) => `DROP TRIGGER test_${name};`).join('\n')), false)
  }
  const reviews = () =>
    database((db) =>
      db
        .prepare(
          `SELECT e.entry_id, e.kind, r.rating FROM review_events r
        JOIN exercises e ON e.id = r.exercise_id WHERE r.deleted = 0`
        )
        .all()
    )
  const attemptCount = () =>
    database((db) => db.prepare('SELECT count(*) AS n FROM speaking_attempts').get()!.n)
  const hasPersistedEdit = () =>
    database((db) =>
      db
        .prepare('SELECT body_json FROM notes')
        .all()
        .some(({ body_json }) => String(body_json).includes(EDIT))
    )

  async function open(
    locale: Locale,
    reason: 'recorded' | 'refused' | 'native',
    options: Parameters<Tools['open']>[0] = {}
  ) {
    let reasonEvents = 0
    let currentReason: string | null = null
    if (reason === 'native') await t.open()
    else
      await t.open({
        ...options,
        endReason: {
          set(value: string) {
            tell(`reason-${++reasonEvents}`, { set: value })
            if (reason === 'refused') return false
            currentReason = value
            return true
          },
          clear() {
            currentReason = null
            tell(`reason-${++reasonEvents}`, { clear: true })
          }
        },
        relaunch: () =>
          tell('relaunch', JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8')))
      })
    const window = t.window()
    const page = window.webContents
    let queries = 0
    let saves = 0
    window.on('query-session-end', ({ reasons }) => {
      tell(`query-${++queries}`, { reasons, currentReason, reasonEvents })
    })
    window.once('closed', () => tell('window-closed'))
    const send = page.send.bind(page)
    page.send = (channel, ...args) => {
      if (channel === 'folder:save') tell(`save-${++saves}`)
      send(channel, ...args)
    }
    await closeFolderTip(window)
    if (locale !== 'zh-CN') {
      await press('[data-settings-language]')
      await shown(`[data-language-option="${locale}"]`)
      await press(`[data-language-option="${locale}"]`)
    }
    await until('the program language', () => js(`document.documentElement.lang === '${locale}'`))
    answerQuestion(async ({ message, buttons, cancelId, defaultId }, index) => {
      tell(`question-${index}`, {
        message,
        buttons,
        cancelId,
        defaultId,
        saves,
        minimized: window.isMinimized(),
        currentReason
      })
      return hear(`choice-${index}`)
    })
    return () => currentReason
  }

  async function note() {
    await t.createNote(TITLE)
    await t.openNote(TITLE)
    refuse('note', 'UPDATE OF body_json ON notes', `instr(NEW.body_json, '${EDIT}') > 0`)
    await t.write(t.BODY, EDIT)
    assert.equal(hasPersistedEdit(), false, 'the last input exists only in the page')
  }

  async function reviewAndRecording() {
    await press('[data-dictionary-navigation]')
    await shown('[data-dictionary-install-button]')
    await press('[data-dictionary-install-button]')
    await shown('[data-dictionary-search]')
    await t.type('[data-dictionary-search]', 'たべる')
    await until(
      'the word to review and record',
      async () => (await t.text('[data-entry-headword]')) === SPOKEN
    )
    await press('[data-save-word]')
    await shown('[data-save-word][aria-pressed="true"]')
    const sources = await js(`window.words.savedSources([${SOURCE_ID}])`)
    assert.equal(sources.length, 1)
    assert.equal(sources[0].sourceId, SOURCE_ID)
    assert.ok(sources[0].entryId)
    tell('original-review', [sources[0].entryId, 'recognition', 3])

    await press('[data-study-page="japanese/vocabulary"]')
    await shown('[data-words-tab="review"]')
    await press('[data-words-tab="review"]')
    await shown('[data-review-start]:not(:disabled)')
    await press('[data-review-start]')
    await shown('[data-review-reveal]:not(:disabled)')
    await press('[data-review-reveal]')
    await shown('[data-review-rate="3"]:not(:disabled)')
    assert.equal(await t.text('[data-review-headword]'), SPOKEN)
    refuse('review', 'INSERT ON review_events')
    await press('[data-review-rate="3"]')
    await shown('[data-review-retry]')
    assert.deepEqual(reviews(), [])

    await press('[data-dictionary-navigation]')
    await shown('[data-dictionary-search]')
    await t.type('[data-dictionary-search]', 'たべる')
    const speak = `[data-dictionary-entry="${SOURCE_ID}"] [data-speaking-open]`
    await shown(speak)
    await press(speak)
    await shown('[data-speaking-record]')
    refuse('recording', 'INSERT ON speaking_attempts')
    // Observe real nonempty MediaRecorder chunks. Their timecodes measure captured audio.
    await js(`(() => {
      window.captureMs = 0;
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (...args) {
        this.addEventListener('dataavailable', (event) => {
          if (event.data.size) window.captureMs = event.timecode;
        });
        return start.apply(this, args);
      };
    })()`)
    await press('[data-speaking-record]')
    await shown('[data-speaking-finish]')
    await until('at least 750 ms of captured audio', () => js('window.captureMs >= 750'))
    await press('[data-speaking-finish]')
    await shown('[data-speaking-resubmit]')
    assert.equal(attemptCount(), 0)
    // The service writes the captured file before SQLite refuses to register the attempt.
    const { library } = JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8'))
    const directory = path.join(t.root, 'data', 'speech', library, 'recordings')
    const files = readdirSync(directory).filter((name) => name.endsWith('.wav'))
    assert.equal(files.length, 1)
    const bytes = readFileSync(path.join(directory, files[0]))
    assert.ok(bytes.length > 16_000, 'the original recording includes the captured samples')
    tell('original-recording', {
      id: path.basename(files[0], '.wav'),
      digest: createHash('sha256').update(bytes).digest('hex')
    })
    await press('[data-speaking-panel] > button[aria-label]')
    await t.gone('[data-speaking-panel]')
  }

  function readyForWindows() {
    const handle = t.window().getNativeWindowHandle()
    tell(
      'hwnd',
      (handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString()
    )
  }

  async function minimize() {
    const window = t.window()
    window.showInactive()
    window.minimize()
    await until('the window is minimized before Windows asks', () => window.isMinimized())
  }

  async function checkKept(index: number) {
    await hear(`check-kept-${index}`)
    await until('the page takes input again', () => js('!document.body.inert'))
    assert.ok((await t.text(t.BODY)).includes(EDIT))
    assert.equal(hasPersistedEdit(), false)
    tell(`kept-${index}`)
  }

  async function allowNextSave() {
    await hear('allow-save')
    allow('note')
    tell('allowed')
  }

  async function ordinaryClose(fromMenu: boolean, fail = false) {
    await open('en', 'recorded')
    await note()
    const resume = await pausePage(t.window())
    if (fromMenu) t.app.quit()
    else t.window().close()
    readyForWindows()
    await hear('release')
    if (!fail) allow('note')
    await resume()
    if (fail) {
      await checkKept(1)
      await allowNextSave()
    }
  }

  async function reasonFromWindows(): Promise<string | null> {
    // Query from the owner thread. This is a read of the real Windows registration.
    const { load } = await import('koffi')
    const user = load('user32.dll')
    try {
      const query = user.func(
        'bool __stdcall ShutdownBlockReasonQuery(uintptr_t window, void *text, _Inout_ uint32_t *size)'
      )
      const handle = t.window().getNativeWindowHandle()
      const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())
      const text = Buffer.alloc(512 * 2)
      const size = [512]
      if (!query(hwnd, text, size)) return null
      return text.toString('utf16le').split('\0')[0] || null
    } finally {
      user.unload()
    }
  }

  async function processShutdownLevel() {
    // GetProcessShutdownParameters reads the calling process, so ask inside Electron.
    const { load } = await import('koffi')
    const kernel = load('kernel32.dll')
    try {
      const get = kernel.func(
        'int32_t __stdcall GetProcessShutdownParameters(_Out_ uint32_t *level, _Out_ uint32_t *flags)'
      )
      const level = [0]
      const flags = [0]
      assert.ok(get(level, flags), 'Windows supplied the shutdown level of this process')
      return level[0]
    } finally {
      kernel.unload()
    }
  }

  async function readNative(index: number, absent = false) {
    await hear(`read-native-${index}`)
    const reason = absent
      ? (
          await until('Windows removed the reason while the window lives', async () =>
            (await reasonFromWindows()) === null ? { value: null } : null
          )
        ).value
      : await reasonFromWindows()
    assert.equal(t.window().isDestroyed(), false)
    tell(`native-reason-${index}`, reason)
  }

  // Ask the real FolderProvider to show the choice over the note, then let its button submit.
  async function folderOffer() {
    await t.folderPage()
    await press('[data-folder-choose]')
    await shown('[data-folder-offer="open"] [data-folder-open]:not(:disabled)')
  }

  async function folderRefused() {
    await shown('[data-folder-error="folderChanged"]')
    assert.equal(await t.has('[data-folder-unsaved="true"], [data-folder-lose]'), false)
    tell('folder-refused')
  }

  async function folderRace(fail: boolean) {
    await open('en', 'recorded')
    await note()
    await folderOffer()
    const resume = await pausePage(
      t.window(),
      "document.querySelector('[data-folder-open]').click();"
    )
    readyForWindows()
    await hear('release')
    if (!fail) allow('note')
    await resume()
    if (fail) {
      await folderRefused()
      await checkKept(1)
      await allowNextSave()
    }
  }

  async function critical(save: 'succeed' | 'fail' | 'late' | 'joined' | 'question') {
    const currentReason = await open('en', 'recorded')
    await note()
    const resume = await pausePage(t.window())
    readyForWindows()
    await hear('release')
    if (save === 'succeed') allow('note')
    await resume()
    if (save === 'fail' || save === 'late') {
      await hear('check-edit')
      await shown('[data-note-save-state="failed"]')
      await until('the page takes input again', () => js('!document.body.inert'))
      assert.ok((await t.text(t.BODY)).includes(EDIT))
      assert.equal(hasPersistedEdit(), false)
      tell('still-editing')
    }
    if (save === 'question') {
      await hear('inspect-question')
      assert.equal(await js('document.body.inert'), true, 'the page stays locked until the answer')
      assert.ok((await t.text(t.BODY)).includes(EDIT))
      assert.equal(hasPersistedEdit(), false)
      assert.equal(currentReason(), WINDOWS_END_REASON.en.notSaved, 'the open question still holds')
      tell('question-retained')
    }
    if (save === 'joined' || save === 'late' || save === 'question') {
      await checkKept(1)
      await allowNextSave()
    }
  }

  async function folderHangsBeforeSave(critical = false) {
    await open('en', 'recorded')
    await note()
    await folderOffer()
    readyForWindows()
    await hear('start-choice')
    await press('[data-folder-open]')
    await folderRefused()
    if (critical) {
      await shown('[data-note-save-state="failed"]')
      await until('the page takes input again', () => js('!document.body.inert'))
      assert.ok((await t.text(t.BODY)).includes(EDIT))
      assert.equal(hasPersistedEdit(), false)
      tell('still-editing')
    } else await checkKept(1)
    await allowNextSave()
  }

  async function folderHangsWriting() {
    // A local Windows oplock can hold the marker read. It cannot reliably hold the atomic
    // replacement itself after the new record has been staged. Pause at that boundary.
    const choiceGate = {
      show: false,
      async beforeFolderChoiceRename() {
        tell('choice-write-entered')
        await hear('release-choice-write')
        tell('choice-write-returned')
      }
    }
    await open('en', 'recorded', choiceGate)
    await note()
    await folderOffer()
    allow('note')
    readyForWindows()
    await press('[data-folder-open]')
    await hear('pause-page')
    const resume = await pausePage(t.window())
    tell('page-paused')
    await hear('resume-page')
    await resume()
    await folderRefused()
    await hear('check-write-kept')
    await until('the page takes input again', () => js('!document.body.inert'))
    assert.ok((await t.text(t.BODY)).includes(EDIT))
    assert.ok(hasPersistedEdit(), 'the edit survived while the choice was being written')
    tell('write-kept')
  }

  return Object.fromEntries(
    Object.entries({
      async persist() {
        await open('zh-CN', 'recorded')
        await reviewAndRecording()
        await note()
        const resume = await pausePage(t.window())
        readyForWindows()
        await hear('release')
        assert.deepEqual(reviews(), [])
        assert.equal(attemptCount(), 0)
        assert.equal(hasPersistedEdit(), false)
        allow('note', 'review', 'recording')
        await resume()
      },
      async reopen() {
        await t.open()
        assert.ok(
          (await t.read(await t.idOf(TITLE))).bodyJson.includes(EDIT),
          'the exact last edit'
        )
        assert.deepEqual(
          reviews().map(({ entry_id, kind, rating }) => [String(entry_id), kind, rating]),
          [await hear('expected-review')],
          'one persisted answer for the same exercise'
        )
        const audio = await js(`(async () => {
          const result = await window.speech.attempts(${JSON.stringify(SPOKEN)}, 'ja-JP')
          const attempt = result.attempts?.[0]
          if (!attempt?.recording) return result
          const file = await fetch(attempt.recording)
          const bytes = new Uint8Array(await file.arrayBuffer())
          return { ok: file.ok, count: result.attempts.length, id: attempt.id, bytes }
        })()`)
        assert.ok(audio.ok && audio.bytes, 'the recording is playable after a new start')
        assert.equal(audio.count, 1)
        const bytes = Buffer.from(audio.bytes)
        assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
        assert.equal(bytes.toString('ascii', 8, 12), 'WAVE')
        assert.deepEqual(
          { id: audio.id, digest: createHash('sha256').update(bytes).digest('hex') },
          await hear('expected-recording'),
          'the recording has the original identity and bytes'
        )
        tell('reopened')
        t.quit()
      },
      'window-race': () => ordinaryClose(false),
      'window-race-failed': () => ordinaryClose(false, true),
      'menu-race': () => ordinaryClose(true),
      'folder-race': () => folderRace(false),
      'folder-race-failed': () => folderRace(true),
      'folder-hangs-before-save': () => folderHangsBeforeSave(),
      'critical-folder-hangs-before-save': () => folderHangsBeforeSave(true),
      'folder-hangs-writing': folderHangsWriting,
      async timeout() {
        await open('en', 'recorded')
        await note()
        await minimize()
        const resume = await pausePage(t.window())
        readyForWindows()
        await hear('resume-page')
        await resume()
        await checkKept(1)
      },
      critical: () => critical('fail'),
      'critical-succeeds': () => critical('succeed'),
      'critical-ordinary-joins': () => critical('joined'),
      'critical-ordinary-later': () => critical('late'),
      'critical-during-ordinary': () => critical('joined'),
      'critical-at-question': () => critical('question'),
      async 'cancel-saving'() {
        await open('en', 'recorded')
        await note()
        const resume = await pausePage(t.window())
        readyForWindows()
        await hear('release')
        allow('note')
        await resume()
      },
      async 'reason-refused'() {
        await open('en', 'refused')
        await note()
        const resume = await pausePage(t.window())
        readyForWindows()
        await hear('release')
        allow('note')
        await resume()
      },
      async 'reason-native'() {
        await open('en', 'native')
        await note()
        const resume = await pausePage(t.window())
        readyForWindows()
        await readNative(1)
        await hear('release')
        await resume()
        await checkKept(1)
        await readNative(2, true)
        const nextResume = await pausePage(t.window())
        allow('note')
        tell('native-next-ready')
        await readNative(3)
        await hear('release-next')
        await nextResume()
      },
      async 'shutdown-level'() {
        await t.open()
        assert.equal(t.window().isDestroyed(), false)
        tell('shutdown-level', await processShutdownLevel())
        t.quit()
      },
      async 'session-query-log'() {
        await open('en', 'native')
        const resume = await pausePage(t.window())
        readyForWindows()
        await hear('release')
        await resume()
      },
      async 'no-session-query-log'() {
        await open('en', 'native')
        t.quit()
      },
      async 'reopen-note'() {
        await t.open()
        assert.ok(
          (await t.read(await t.idOf(TITLE))).bodyJson.includes(EDIT),
          'the exact last edit'
        )
        tell('reopened')
        t.quit()
      },
      ...Object.fromEntries(
        LOCALES.map((locale) => [
          `refusal-${locale}`,
          async () => {
            await open(locale, 'recorded')
            await note()
            await minimize()
            readyForWindows()
            await hear('inspect-question')
            assert.ok((await t.text(t.BODY)).includes(EDIT))
            assert.equal(hasPersistedEdit(), false)
            tell('question-retained')
            if (locale === 'zh-CN') {
              await checkKept(1)
              await allowNextSave()
            }
          }
        ])
      )
    }).map(([name, work]) => [WINDOWS_END_PREFIX + name, work])
  )
}
