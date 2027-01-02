import { createFolderApp } from './folder-app'
import { registerFolderIpc } from './ipc/folder'
import { app, BrowserWindow, dialog, net, protocol, safeStorage, session, shell } from 'electron'
import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { libraryRoot } from './folder/layout'

import { createResourcesBridge } from './resources-bridge'
import { registerResourcesIpc } from './ipc/resources'
import { createReaderBridge } from './reader-bridge'
import { registerReaderIpc } from './ipc/reader'
import { ASSET_SCHEME } from '../shared/contracts/reader'
import { createLanguagePackService } from './language-pack/service'
import { buildInWorker } from './language-pack/worker-runner'
import { registerDictionaryIpc } from './ipc/dictionary'
import { createDictionaryLibrary } from './dictionaries/service'
import { createDictionaryWorker } from './dictionaries/worker-client'
import { createDictionaryApi } from './dictionaries/api'
import { createJapaneseWorker } from './japanese/client'
import { createWordsBridge } from './words-bridge'
import { registerWordsIpc } from './ipc/words'
import { createReviewBridge } from './review-bridge'
import { speechChannels } from '../shared/contracts/speech'
import { createSpeechHost, SPEECH_HOST, type SpeechSend } from './speech/api'
import { createSpeechStore } from './speech/store'
import { registerSpeechSpaceIpc } from './ipc/speech-space'
import { createChatService } from './chats/chat-service'
import { registerChatsIpc } from './ipc/chats'
import { registerSettingsIpc } from './ipc/settings'
import { settingsChannels } from '../shared/contracts/settings'
import { registerSpeechIpc } from './ipc/speech'
import { createMicrophoneGate } from './microphone'
import { createAiHost } from './ai/api'
import { createAttachmentHost } from './ai/attachments'
import { createLibraryTools } from './ai/library-tools'
import { createAiStore } from './ai/store'
import type { AiFetch } from './ai/chatgpt'
import { registerAiIpc } from './ipc/ai'

import { registerReviewIpc } from './ipc/review'

import { registerLibraryIpc } from './ipc/library'
import { registerNotesIpc } from './ipc/notes'
import { createAttachments } from './attachments/service'
import { registerAttachments } from './ipc/attachments'
import { registerPreferencesIpc } from './ipc/preferences'
import { registerUpdatesIpc, type UpdatesHost } from './ipc/updates'
import type { UiLocale } from '../shared/contracts/preferences'
import { createMainWindow, loadMainWindow } from './window'
import { createWindowsEnd, type EndReason } from './windows-end'
import { askedFirst, windowsReason } from './windows-native'
import { createDrive, createProbe, createWatch, type Probe, type Watch } from './drive'
import type { DriveStatus } from '../shared/contracts/folder'
import { createUpdater, liesIn, programOf, type LookAnswer, type UpdateParts } from './update'
import { ask } from './update/ask'
import { restartWith } from './update/restart'

export interface DesktopOptions {
  show?: boolean
  pickDirectory?: (locale?: UiLocale) => Promise<string | null>
  // Files to import from outside the source folder (M5); a native dialog by default.
  pickFiles?: () => Promise<string[]>
  // Language pack download (0084); Electron's net.fetch by default. Tests pass a fake.
  fetchPack?: (url: string, init: { signal: AbortSignal }) => Promise<Response>
  // The .mdx file to import (0085); a native dialog by default.
  pickDictionary?: () => Promise<string | null>
  // 0108: replaces the dialog that picks a CSS file for a custom dictionary style.
  pickDictionaryCss?: () => Promise<string | null>
  pickNoteImage?: () => Promise<string | null>
  // 0117: images and PDFs for the assistant; a native dialog by default.
  pickAiFiles?: () => Promise<string[]>
  // Read-aloud requests to Google/Azure (0088); Electron's net.fetch by default.
  fetchSpeech?: SpeechSend
  // OpenAI sign-in, models and responses (0091); Electron's net.fetch by default.
  fetchAi?: AiFetch
  // Restarts the app after a folder choice.
  relaunch?: () => void
  // Takes the place of the reason that Windows shows when it is held.
  endReason?: EndReason
  // Takes the place of what Windows says of the cloud drive.
  drive?: { probe: Probe; watch?: Watch }
  // Waited for before the record of a chosen folder takes its name.
  beforeFolderChoiceRename?: () => Promise<void>
  // Opens the ChatGPT sign-in page, ChatGPT usage settings and the source of the program; the
  // system browser by default.
  openExternal?: (url: string) => Promise<void>
  // Updates (0137): left out, the installed program has its own and any other none.
  update?: UpdateParts | null
  // The folders of the program, in which no data folder and no saved reply may lie.
  programFolders?: readonly string[]
}

// The installed program (0137): its place says that it is installed, its package where it looks.
function ownUpdate(): UpdateParts | null {
  const program = programOf(process.execPath)
  if (!program) return null
  const version = app.getVersion()
  // Cleaning up deletes what is lower than this version: it must be the one of the folder.
  if (path.basename(path.dirname(process.execPath)) !== 'app-' + version) return null
  try {
    const { update } = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'))
    if (typeof update?.feed !== 'string' || typeof update.name !== 'string') return null
    const { feed, name } = update
    return { program, executable: path.basename(process.execPath), version, feed, name, ask }
  } catch (error) {
    console.error('The program does not know where its updates are', error)
    return null
  }
}
// Also the folder of the installed program while it is not there: the setup can empty it.
const ownFolders = () => [
  programOf(process.execPath) ?? path.dirname(process.execPath),
  path.join(
    process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'),
    'LingoCraftProgram'
  )
]

// Reading (0083): registered files and the PDF reader's data are served through
// lingo-asset://. Schemes must be declared before the app is ready, and every
// entry imports this module first, so the declaration lives at module load.
protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
])

// One running app per profile keeps a single database writer (0075).
// Call after userData is fixed and before the app is ready.
export function claimSingleInstance(): boolean {
  // app.relaunch may get here while Windows still owns the old process.
  // Even a held thread must have released the profile before we take the lock.
  const previous = process.argv.find((arg) => /^--folder-parent=[1-9][0-9]{0,9}$/.test(arg))
  if (previous) {
    const pid = Number(previous.split('=')[1])
    const signal = new Int32Array(new SharedArrayBuffer(4))
    while (pid !== process.pid) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') break
        throw error
      }
      Atomics.wait(signal, 0, 0, 50)
    }
  }
  return app.requestSingleInstanceLock()
}

export async function startDesktop(options: DesktopOptions = {}): Promise<BrowserWindow> {
  if (process.platform === 'win32') askedFirst()
  let mainWindow: BrowserWindow | null = null
  const pick: NonNullable<DesktopOptions['pickDirectory']> =
    options.pickDirectory ??
    (async () => {
      if (!mainWindow) return null
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
      })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    })
  let closing: Promise<void> | undefined
  let mayAsk = false
  let resumeAfter = false
  let finished = false
  let windowsEnd: ReturnType<typeof createWindowsEnd> | undefined
  let afterPass: (() => Promise<void>) | undefined
  let images: ReturnType<typeof createAttachments> | undefined
  let speaking: ReturnType<typeof createSpeechHost> | undefined
  let picking = false
  // 0136, package 4b: only Windows can be asked what the drive has confirmed.
  const clock = {
    now: () => new Date(),
    after(ms: number, run: () => void) {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    }
  }
  const driveWorker = path.join(__dirname, 'drive-worker.js')
  const probe = createProbe(driveWorker)
  const watching = createWatch(driveWorker)
  let watched = false
  let waiting: ((status: DriveStatus) => void) | undefined
  let skipDrive: (() => void) | undefined // while the closing looks at the drive or waits for it
  const drive =
    options.drive || process.platform === 'win32'
      ? createDrive({
          probe: options.drive?.probe ?? probe,
          watch: options.drive?.watch ?? watching.watch,
          clock,
          told(told) {
            waiting?.(told)
            // The page hears at once that nothing is confirmed any more: the database can be busy.
            if (told.state !== 'confirmed') {
              mainWindow?.webContents.send('folder:drive', told)
              return
            }
            void folder.status().then(
              (status) =>
                mainWindow?.webContents.send('folder:changed', {
                  status,
                  notes: [],
                  copies: [],
                  other: false
                }),
              (error) => console.error('The state of the folder is not available', error)
            )
          }
        })
      : null
  const updateParts = options.update === undefined ? ownUpdate() : options.update
  const updater = updateParts ? createUpdater(updateParts) : null
  // What the pages can ask of the updates.
  const updates: UpdatesHost = {
    installed: updater !== null,
    version: () => app.getVersion(),
    look: async (): Promise<LookAnswer> =>
      updater ? updater.look() : { kind: 'failed', reason: 'not-installed' },
    ready: () => updater?.ready() ?? null,
    restart: () => restartIntoUpdate(),
    watch: (listener: () => void) => updater?.watch(listener) ?? (() => undefined),
    resources: app.isPackaged ? process.resourcesPath : null,
    project: app.getAppPath(),
    openAddress: options.openExternal ?? ((address) => shell.openExternal(address)),
    async openFolder(folder) {
      const failure = await shell.openPath(folder)
      if (failure) throw new Error(failure)
    }
  }
  const programFolders = options.programFolders ?? ownFolders()
  let opening = false
  let progressLoaded: Promise<void> | undefined
  const folder = createFolderApp({
    userData: app.getPath('userData'),
    workerFile: path.join(__dirname, 'database-worker.js'),
    clock,
    programFolders,
    endWriters: () => Promise.all([dictionaries.end(), service.end()]),
    drive: () => drive?.status() ?? { state: 'unknown' },
    async pick() {
      if (picking) return null
      picking = true
      try {
        return await pick(pages.language())
      } finally {
        picking = false
        mainWindow?.webContents.send('folder:picked')
      }
    },
    pauseSending: () => speaking?.pause(),
    resumeSending: () => {
      if (closing) resumeAfter = true
      else speaking?.resume()
    },
    savePages: async () => {
      const answers = await Promise.all([
        pages.savePages(),
        images?.settle(),
        speaking?.settle(),
        notesIpc.settle()
      ])
      if (!answers.every((ok) => ok !== false)) return false
      // Include requests handed over by the pages while they were saving.
      await notesIpc.settle()
      return (await images?.settle()) !== false && (await speaking?.settle()) !== false
    },
    // During a closing the pages stay locked, and nothing is sent, until the user has answered.
    resumePages: () => {
      if (closing) resumeAfter = true
      else pages.resumePages()
    },
    beforeChoiceRename: options.beforeFolderChoiceRename,
    changed: (message) => {
      if (message.status.move && !mainWindow) {
        const progress = createMainWindow(options.show)
        mainWindow = progress
        progress.on('closed', () => {
          if (mainWindow === progress) mainWindow = null
          // The move goes on at the next start, like after any stop.
          if (!opening) app.exit()
        })
        progressLoaded = loadMainWindow(progress, 'move').catch((error) =>
          console.error('Move window', error)
        )
      }
      const { state, failed, root, library } = message.status
      // During the closing too: it asks the drive when everything is saved.
      if (drive && !watched && state === 'ours' && !failed && root && library) {
        watched = true
        drive.open(root, library)
      }
      void afterPass?.().catch((error) => console.error('Dictionary refresh failed', error))
      mainWindow?.webContents.send('folder:changed', message)
      if (message.other) mainWindow?.webContents.send(settingsChannels.changed)
    },
    relaunch: (held) => void finish(held, () => true)
  })
  const pages = registerFolderIpc(
    () => mainWindow,
    folder,
    () => skipDrive?.()
  )
  await folder.start()
  const database = Promise.resolve(folder.database())
  async function finish(held: boolean, wanted: () => boolean) {
    if (finished) return
    finished = true
    updater?.stop()
    drive?.stop()
    const services = Promise.allSettled([
      attachments.close(),
      chats.close(),
      dictionaries.close(),
      japanese.close()
    ])
    const late = (work: Promise<unknown>, ms: number) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(true), ms)
        void work.then(() => {
          clearTimeout(timer)
          resolve(false)
        })
      })
    const timedOut = await late(services, 5000)
    // The folder may hold the thread that watches it.
    const watchHeld = await late(watching.ended(), 1000)
    // Asked last: until here the end can still be wanted in place of a restart.
    let restart = wanted()
    if (restart && !options.relaunch && !app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      const request = process.env.LINGO_CRAFT_PREVIEW_RESTART
      if (request) writeFileSync(request, 'restart', { flag: 'wx' })
      else
        dialog.showMessageBoxSync({
          type: 'info',
          message:
            pages.language() === 'ja'
              ? '手動でもう一度起動してください。'
              : pages.language() === 'en'
                ? 'Please restart the app manually.'
                : '请手动重新启动程序。'
        })
      restart = false
    }
    windowsEnd?.end()
    mainWindow?.destroy()
    if (restart) {
      if (options.relaunch) options.relaunch()
      else app.relaunch(restartWith(process.execPath, process.argv, process.pid))
    }
    if (
      held ||
      timedOut ||
      watchHeld ||
      probe.hanging() ||
      process
        .getActiveResourcesInfo()
        .some((name) => name.startsWith('FSReq') || name === 'FileHandleCloseReq')
    )
      process.kill(process.pid, 'SIGKILL')
    else app.quit()
  }
  // One closing for the window, the menu and Windows. `forced`: Windows gives no time, so for
  // this caller alone nobody is asked; without another one, what could not be saved stays open.
  // Who asks again while the closing is at the drive does not want to wait for it. Windows
  // itself waits, unless it gives no time.
  function quit(by: 'user' | 'windows' | 'forced' = 'user'): Promise<void> {
    again = false
    if (finished) return Promise.resolve()
    if (by !== 'forced') mayAsk = true
    if (by !== 'windows') skipDrive?.()
    closing ??= closeOnce()
    return closing
  }
  // A restart into an update is the same closing, but for the wait for the drive: the program is there
  // again at once. Whoever asks for the end meanwhile gets the end.
  let again = false
  function restartIntoUpdate() {
    if (closing) return
    void quit()
    again = true
  }
  async function closeOnce() {
    try {
      let result = await folder.close()
      let saved = true
      if (result === 'not-saved' && mayAsk && mainWindow) {
        windowsEnd?.tell('notSaved')
        if (mainWindow.isMinimized()) mainWindow.restore()
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          ...{
            'zh-CN': {
              message: '有编辑、复习答案或录音未能保存。退出会丢失未保存的内容。',
              buttons: ['继续编辑', '放弃并退出']
            },
            en: {
              message:
                'Some edits, review answers or recordings could not be saved. Unsaved work will be lost if you quit.',
              buttons: ['Keep editing', 'Discard and quit']
            },
            ja: {
              message:
                '編集内容、復習の回答、録音の一部が保存できませんでした。終了すると未保存の内容は失われます。',
              buttons: ['編集を続ける', '破棄して終了']
            }
          }[pages.language()],
          cancelId: 0,
          defaultId: 0
        })
        if (choice.response === 1) {
          windowsEnd?.tell('saving')
          saved = false
          result = await folder.close(true)
        }
      }
      // With `complete` nothing is known that still waits, and nothing of the program writes after it.
      if (result === 'closed' && !finished && mayAsk && !again && folder.complete())
        await waitForDrive(saved)
      if (result !== 'not-saved') await finish(result === 'held', () => again)
    } finally {
      closing = undefined
      again = false
      mayAsk = false
      if (!finished) {
        windowsEnd?.clear()
        if (resumeAfter) {
          pages.resumePages()
          speaking?.resume()
        }
      }
      resumeAfter = false
    }
  }
  async function waitForDrive(saved: boolean) {
    if (!drive) return
    const skipped = new Promise<void>((resolve) => (skipDrive = resolve))
    await Promise.race([
      skipped,
      drive.settle().then(
        () =>
          new Promise<void>((resolve) => {
            if (!skipDrive) return
            let shown = false
            waiting = (status) => {
              if (status.state !== 'unconfirmed') return resolve()
              if (!shown) {
                windowsEnd?.tell({ drive: status.name })
                if (mainWindow?.isMinimized()) mainWindow.restore()
              }
              shown = true
              mainWindow?.webContents.send('folder:drive-waiting', { status, saved })
            }
            waiting(drive.status())
          })
      )
    ])
    waiting = undefined
    skipDrive = undefined
    mainWindow?.webContents.send('folder:drive-waiting', null)
  }
  // In the last steps too, where nothing is held up any more: who wants the end gets no restart.
  app.on('before-quit', (event) => {
    if (!finished) event.preventDefault()
    void quit()
  })
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
  // Everything is refused except the microphone for speaking practice (0089),
  // which only the main window's page gets, right after the user presses Record.
  const microphone = createMicrophoneGate()
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      microphone.allows({
        fromMainWindow: !!mainWindow && contents === mainWindow.webContents,
        permission,
        isMainFrame: details.isMainFrame,
        mediaTypes: 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
      })
    )
  )
  session.defaultSession.setPermissionCheckHandler(() => false)
  const service = await createResourcesBridge(
    folder,
    await database,
    app.getPath('userData'),
    options.pickFiles ??
      (async () => {
        if (!mainWindow) return []
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile', 'multiSelections'],
          filters: [
            {
              name: 'PDF / Audio',
              extensions: ['pdf', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']
            }
          ]
        })
        return result.canceled ? [] : result.filePaths
      }),
    () => pick(pages.language())
  )
  const writable = {
    async current() {
      const root = await folder.mayWrite()
      return {
        ok: true as const,
        library: root ? { root } : null
      }
    }
  }
  const unregister = registerLibraryIpc(() => mainWindow, service)
  const unregisterPreferences = registerPreferencesIpc(() => mainWindow)
  const unregisterUpdates = registerUpdatesIpc(() => mainWindow, updates)
  const notesIpc = registerNotesIpc(
    () => mainWindow,
    database,
    () => folder.request('saved-note')
  )
  const attachments = createAttachments({
    former: folder.formerPlaces,
    database,
    dataDirectory: path.join(app.getPath('userData'), 'data'),
    workerFile: path.join(__dirname, 'attachment-worker.js'),
    root: async () => (await folder.status()).root,
    pickImage:
      options.pickNoteImage ??
      (async () => {
        if (!mainWindow) return null
        const r = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile'],
          filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
        })
        return r.canceled ? null : (r.filePaths[0] ?? null)
      })
  })
  images = attachments
  const unregisterAttachments = registerAttachments(() => mainWindow, attachments.api)
  const unregisterResources = registerResourcesIpc(() => mainWindow, service.api)
  const reader = createReaderBridge({
    root: async () => {
      const root = (await folder.status()).root
      return root ? libraryRoot(root) : null
    },
    mayRead: async () => (await folder.whose()) !== 'other',
    database,
    // Development serves pdf.js data straight from the package; builds copy it.
    pdfjsData:
      !app.isPackaged && process.env.ELECTRON_RENDERER_URL
        ? path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
        : path.join(__dirname, '../renderer/pdfjs')
  })
  // 0085: imported dictionaries keep their files in the source folder.
  const dictionaries = createDictionaryLibrary({
    former: folder.formerPlaces,
    root: async () => (await folder.status()).root,
    database,
    library: writable,
    worker: createDictionaryWorker(path.join(__dirname, 'dictionary-worker.js')),
    pickMdx:
      options.pickDictionary ??
      (async () => {
        if (!mainWindow) return null
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile'],
          filters: [{ name: 'MDict', extensions: ['mdx'] }]
        })
        return result.canceled ? null : (result.filePaths[0] ?? null)
      }),
    pickCss:
      options.pickDictionaryCss ??
      (async () => {
        if (!mainWindow) return null
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile'],
          filters: [{ name: 'CSS', extensions: ['css'] }]
        })
        return result.canceled ? null : (result.filePaths[0] ?? null)
      })
  })
  afterPass = dictionaries.passed
  // 0117: files attached in the assistant, held in memory while in use.
  const aiAttachments = createAttachmentHost({
    stored: (ids) => chats.files(ids),
    pick:
      options.pickAiFiles ??
      (async () => {
        if (!mainWindow) return []
        const chosen = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Images, PDF', extensions: ['png', 'jpg', 'jpeg', 'webp', 'pdf'] }]
        })
        return chosen.canceled ? [] : chosen.filePaths
      })
  })
  // 0110: saved assistant conversations, on this computer only (0117: with their files).
  const chats = createChatService({
    root: path.join(app.getPath('userData'), 'assistant'),
    workerFile: path.join(__dirname, 'chat-worker.js'),
    attachments: aiAttachments
  })
  // 0088: read-aloud. Keys are encrypted by the operating system and stay here.
  const library = folder.database()?.status.libraryId
  const speech = createSpeechHost({
    former: folder.formerPlaces,
    speech: library ? path.join(app.getPath('userData'), 'data', 'speech', library) : undefined,
    root: async () => (await folder.status()).root,
    mayWrite: () => folder.mayWrite(),
    requestPass: () => folder.request('focus'),
    isClosing: () => finished,
    saved: (id) => mainWindow?.webContents.send(speechChannels.saved, id),
    store: createSpeechStore(path.join(app.getPath('userData'), 'speech'), {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptStringAsync(text),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result
    }),
    fetch:
      options.fetchSpeech ??
      ((request, signal) =>
        net.fetch(request.url, {
          method: 'POST',
          headers: request.headers,
          body: request.body,
          signal
        })),
    database,
    armMicrophone: () => microphone.arm()
  })
  speaking = speech
  session.defaultSession.protocol.handle(ASSET_SCHEME, (request) => {
    const host = new URL(request.url).hostname
    return host === 'dict'
      ? dictionaries.serve(request)
      : host === 'notes' || host === 'notes-preview'
        ? attachments.serve(request)
        : host === SPEECH_HOST
          ? speech.serve(request)
          : reader.serve(request)
  })
  const unregisterSettings = registerSettingsIpc(() => mainWindow, folder.database())
  const unregisterSpeech = registerSpeechIpc(() => mainWindow, speech.api)
  const unregisterSpeechSpace = registerSpeechSpaceIpc(() => mainWindow, speech.space)
  const unregisterChats = registerChatsIpc(() => mainWindow, chats.api)
  // 0091: AI connection — ChatGPT plan (Sign in with ChatGPT) or an OpenAI API key.
  const cipher = {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (text: string) => safeStorage.encryptStringAsync(text),
    decrypt: async (data: Buffer) => (await safeStorage.decryptStringAsync(data)).result
  }
  const ai = createAiHost({
    // 0118: read tools go through each module's public interface; all read only.
    tools: createLibraryTools({
      words: {
        list: (query) => words.list(query),
        detail: (id) => words.detail(id),
        excerpts: () => words.excerpts()
      },
      dictionary: {
        lookup: (query) => dictionaryApi.lookup(query),
        analyze: (text) => dictionaryApi.analyze(text)
      },
      review: {
        queue: () => reviewApi.queue(),
        stats: () => reviewApi.stats(),
        weak: async (limit) => (await database)?.call('review.weak', { limit }) ?? null
      },
      list: service.list,
      notes: {
        list: async (query) =>
          (await database)?.call('notes.list', query === undefined ? null : { query }) ?? {
            kind: 'unresolved',
            reason: 'database_unavailable'
          },
        read: async (noteId) =>
          (await database)?.call('notes.read', { noteId }) ?? {
            kind: 'unresolved',
            reason: 'database_unavailable'
          }
      }
    }),
    store: createAiStore(path.join(app.getPath('userData'), 'ai'), cipher),
    attachments: aiAttachments,
    saveReplyFile: async (name, extension, content) => {
      const window = mainWindow
      if (!window || window.isDestroyed()) throw new Error('Save window unavailable')
      const result = await dialog.showSaveDialog(window, {
        defaultPath: name,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        properties: ['showOverwriteConfirmation']
      })
      if (result.canceled || !result.filePath) return false
      if (path.extname(result.filePath).toLowerCase() !== `.${extension}`)
        throw new Error('Unexpected filename extension')
      // Updating and removing the program delete there. A place that cannot be found out rejects.
      for (const program of programFolders)
        if (await liesIn(result.filePath, program)) {
          await dialog.showMessageBox(window, {
            type: 'warning',
            message: {
              'zh-CN':
                '这个文件夹属于程序本身，更新或卸载程序时，里面的内容会被删除。文件没有保存，请选择别的文件夹。',
              en: "This is the app's own program folder. Its contents are deleted when the app is updated or removed. The file was not saved. Choose another folder.",
              ja: 'これはアプリ自身のプログラムフォルダーです。アプリの更新や削除のときに中身が消えます。ファイルは保存されていません。別のフォルダーを選んでください。'
            }[pages.language()]
          })
          return false
        }
      await writeFile(result.filePath, content, 'utf8')
      return true
    },
    fetch: options.fetchAi ?? ((url, init) => net.fetch(url, init)),
    // Only the fixed OpenAI sign-in and usage pages are ever opened.
    openExternal:
      options.openExternal ??
      (async (url) => {
        if (/^https:\/\/(auth\.openai\.com|chatgpt\.com)\//.test(url)) await shell.openExternal(url)
      })
  })
  const unregisterAi = registerAiIpc(() => mainWindow, ai.api, !!options.fetchAi)
  app.on('browser-window-focus', (_event, window) => {
    if (window === mainWindow) folder.request('focus')
  })
  const unregisterReader = registerReaderIpc(() => mainWindow, reader)
  // 0084: the JMdict base pack lives on this computer only (derived, not synced).
  const languagePack = createLanguagePackService({
    directory: path.join(app.getPath('userData'), 'packs', 'jmdict'),
    database,
    fetch: options.fetchPack ?? ((url, init) => net.fetch(url, init)),
    build: buildInWorker(path.join(__dirname, 'language-pack-worker.js'))
  })
  // 0086: saved words and excerpts.
  const words = createWordsBridge({ database, pack: languagePack })
  const unregisterWords = registerWordsIpc(() => mainWindow, words)
  const japanese = createJapaneseWorker(
    path.join(__dirname, 'japanese-worker.js'),
    path.join(__dirname, 'japanese-dict')
  )
  // 0087/R2: reviewing saved words, with ordinary word and analysis ports.
  const reviewApi = createReviewBridge({
    database,
    pack: languagePack,
    words,
    analyze: japanese.analyze
  })
  const unregisterReview = registerReviewIpc(() => mainWindow, reviewApi)
  const dictionaryApi = createDictionaryApi(languagePack, dictionaries, japanese.analyze)
  const unregisterDictionary = registerDictionaryIpc(() => mainWindow, dictionaryApi)
  async function open(): Promise<BrowserWindow> {
    // A quick move ends while its page still loads, and a second load would fail with the first.
    // Until then closing the window ends the program, as during the move.
    await progressLoaded
    opening = true
    const window = mainWindow ?? createMainWindow(options.show)
    mainWindow = window
    windowsEnd = createWindowsEnd({
      window,
      close: (forced) => quit(forced ? 'forced' : 'windows'),
      reason: options.endReason ?? windowsReason(window),
      language: () => pages.language()
    })
    window.on('close', (event) => {
      if (!finished) event.preventDefault()
      void quit()
    })
    window.on('closed', () => {
      ai.chat.cancel()
      if (mainWindow === window) mainWindow = null
    })
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        ai.chat.cancel()
      }
    })
    await loadMainWindow(window)
    return window
  }
  // One listener for everything that ends with the app (Node warns past ten).
  app.on('will-quit', () => {
    for (const stop of [
      unregister,
      unregisterPreferences,
      unregisterUpdates,
      () => notesIpc.unregister(),
      unregisterAttachments,
      unregisterResources,
      unregisterReader,
      unregisterDictionary,
      unregisterWords,
      unregisterReview,
      unregisterSettings,
      unregisterSpeech,
      unregisterSpeechSpace,
      unregisterChats,
      unregisterAi,
      pages.unregister,
      () => ai.chatgpt.cancel(),
      () => languagePack.close()
    ])
      stop()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0)
      void open().catch((error) => console.error('Window creation failed', error))
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  const [window] = await Promise.all([open(), database])
  // 0075 rule 8: an install interrupted last time (download/convert) continues.
  void languagePack.resume().catch((error) => console.error('Language pack resume failed', error))
  void dictionaries.resume().catch((error) => console.error('Dictionary task resume failed', error))
  // The window of this version has come up: older ones are not needed any more.
  void updater
    ?.cleanUp()
    .then(updates.look)
    .catch((error) => console.error('The look for an update failed', error))
  return window
}
