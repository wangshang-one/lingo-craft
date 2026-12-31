import { renameSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import disk from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import workerThreads from 'node:worker_threads'

// One folder (0136), package 1b: the real main process, `startDesktop` with everything that it
// puts together, in a process of its own. Stand-ins are Electron itself, whose window is an
// object that answers as the pages do, and what the test says: a slow step of a thread, the
// choices of the user, and a shorter time in place of the 30 seconds.

// The channel `pause` is none: the page sends nothing for so many milliseconds.
export interface Sent {
  readonly channel: string
  readonly args: readonly unknown[]
  readonly wait: boolean
}
export interface DesktopTask {
  readonly userData: string
  // What the page sends, one after another; `wait` false: the next thing does not wait for it.
  readonly calls: readonly Sent[]
  // The user is asked at the closing and goes on: what the page sends then, before the window is
  // closed again. Without it the program is ended at the question.
  readonly later?: readonly Sent[]
  // Hold the real main process's question open before the stand-in user answers it.
  readonly questionChoice?: { readonly waitMs: number; readonly response: 0 | 1 }
  // Milliseconds by which a command reaches its thread later: a disk that takes its time.
  readonly slow?: Record<string, number>
  // Milliseconds before the real write of a waiting recording can begin.
  readonly recordingWriteDelay?: number
  // In place of every 30 seconds.
  readonly every?: number
  // How long the program goes on before its window is closed.
  readonly runFor?: number
  // The folder and the file that the user picks.
  // The one for the library.
  readonly library?: string
  readonly file?: string
}
export type Said = { readonly dictionary?: string; readonly ms?: number } & (
  | { readonly answer: string; readonly value: unknown }
  | {
      readonly at:
        | 'the end'
        | 'the question'
        | 'the user answers'
        | 'the service in the network'
        | 'the recording is ready to be written'
        | 'dictionary opened'
        | 'dictionary released'
        | 'dictionary missing'
        | 'pass after loss'
        | 'the end of a pass'
        | 'the pages take typing again'
        | 'the window is closed'
        | 'the program starts again'
        | 'it kills itself'
    }
)

export const bytes = (data: Uint8Array) => ({ $bytes: Buffer.from(data).toString('base64') })
// What the main process has answered to this call before.
export const answered = (channel: string, ...inner: string[]) => ({ $answered: channel, inner })
const answers = new Map<string, unknown>()
const given = (value: unknown): unknown =>
  value && typeof value === 'object' && '$bytes' in value
    ? new Uint8Array(Buffer.from(String(value.$bytes), 'base64'))
    : value && typeof value === 'object' && '$answered' in value
      ? (value as { inner?: string[] }).inner!.reduce<unknown>(
          (at, key) => (at as Record<string, unknown>)?.[key],
          answers.get(String(value.$answered))
        )
      : value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, given(inner)]))
        : value

const THREADS: Record<string, string> = {
  'database-worker.js': 'database/worker.ts',
  'drive-worker.js': 'drive/worker.ts',
  'attachment-worker.js': 'attachments/worker.ts',
  'chat-worker.js': 'chats/chat-worker.ts',
  'japanese-worker.js': 'japanese/worker.ts',
  'dictionary-worker.js': 'dictionaries/worker.ts',
  'language-pack-worker.js': 'language-pack/build-worker.ts'
}

async function run(task: DesktopTask) {
  const say = (said: Said) =>
    new Promise<void>((resolve) =>
      process.stdout.write(`${JSON.stringify({ ...said, ms: performance.now() })}\n`, () =>
        resolve()
      )
    )
  setInterval(() => undefined, 60_000)
  const kill = process.kill.bind(process)
  process.kill = (pid, signal) => {
    if (pid !== process.pid) return kill(pid, signal)
    void say({ at: 'it kills itself' }).then(() => kill(pid, signal))
    return true
  }
  // A renderer-free observation of the actual dictionary worker's replies.
  let lost = false
  const { Worker } = workerThreads
  const main = path.join(__dirname, '../src/main')
  workerThreads.Worker = class extends Worker {
    constructor(file: string | URL, options?: workerThreads.WorkerOptions) {
      const name = path.basename(String(file))
      const entry = THREADS[name]
      super(entry ? path.join(main, entry) : file, options)
    }
    override postMessage(message: {
      command?: string
      id?: number
      request?: { type: string; id?: string; spec?: { id: string } }
    }) {
      const request = message?.request
      if (
        typeof message.id === 'number' &&
        (request?.type === 'open' || request?.type === 'close')
      ) {
        const opened = request.type === 'open'
        const dictionary = opened ? request.spec?.id : request.id
        const receive = (reply: { id?: number; ok?: boolean }) => {
          if (reply.id !== message.id) return
          this.off('message', receive)
          if (reply.ok)
            void say({ at: opened ? 'dictionary opened' : 'dictionary released', dictionary })
        }
        this.on('message', receive)
      }
      const late = task.slow?.[message?.command ?? '']
      if (late) setTimeout(() => super.postMessage(message), late)
      else super.postMessage(message)
    }
  } as typeof Worker
  const { setTimeout: after } = globalThis
  const delay = task.recordingWriteDelay
  if (delay !== undefined) {
    const waiting = path.join(task.userData, 'data', 'speech')
    const write = disk.writeFile
    // Delay the actual recording write without changing how the file is written and flushed.
    disk.writeFile = async (...args) => {
      const file = args[0]
      if (typeof file === 'string') {
        const recordings = path.dirname(file)
        if (
          path.basename(recordings) === 'recordings' &&
          path.dirname(path.dirname(recordings)) === waiting
        ) {
          await say({ at: 'the recording is ready to be written' })
          await new Promise((resolve) => after(resolve, delay))
        }
      }
      return write(...args)
    }
    syncBuiltinESMExports()
  }
  if (task.every)
    globalThis.setTimeout = ((call: () => void, ms?: number, ...rest: unknown[]) =>
      after(call, ms === 30_000 ? task.every : ms, ...(rest as []))) as typeof setTimeout

  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getPath: () => task.userData,
    getAppPath: () => path.join(__dirname, '..'),
    requestSingleInstanceLock: () => true,
    relaunch: () => void say({ at: 'the program starts again' }),
    quit() {
      app.emit('will-quit', {})
      void say({ at: 'the end' }).then(() => process.exit(0))
    }
  })
  const mainFrame = {}
  const contents = Object.assign(new EventEmitter(), {
    mainFrame,
    isDestroyed: () => false,
    setWindowOpenHandler: () => undefined,
    getURL: () => '',
    // The pages save at once what they have, and say so.
    send(channel: string, id: unknown) {
      if (channel === 'folder:save') void ask('folder:saved', [id, true])
      if (channel === 'folder:resume') void say({ at: 'the pages take typing again' })
      if (channel === 'folder:changed')
        void say({ at: lost ? 'pass after loss' : 'the end of a pass' })
    }
  })
  const ask = async (channel: string, args: readonly unknown[]) =>
    handlers.get(channel)!({ sender: contents, senderFrame: mainFrame }, ...args)
  class BrowserWindow extends EventEmitter {
    static readonly getAllWindows = () => []
    readonly webContents = contents
    readonly setMenuBarVisibility = () => undefined
    readonly loadFile = async () => undefined
    readonly isDestroyed = () => false
    readonly isMinimized = () => false
    readonly restore = () => undefined
    readonly destroy = () => void this.emit('closed')
  }
  const load = createRequire(__filename)
  const nothing = () => undefined
  const electron = load.resolve('electron')
  load.cache[electron] = Object.assign(Object.create(null), {
    id: electron,
    filename: electron,
    loaded: true,
    exports: {
      app,
      BrowserWindow,
      dialog: {
        // Something is not saved: the user is asked, and goes on with it.
        async showMessageBox() {
          await say({ at: 'the question' })
          const first = asked++ === 0
          if (task.questionChoice && first) {
            await new Promise((resolve) => after(resolve, task.questionChoice!.waitMs))
            await say({ at: 'the user answers' })
            if (task.questionChoice.response === 1) return { response: 1 }
          }
          if (!task.later || !first) kill(process.pid, 'SIGKILL')
          else after(() => void send(task.later!).then(close), 100)
          return { response: 0 }
        }
      },
      ipcMain: {
        handle: (channel: string, call: (event: unknown) => unknown) => handlers.set(channel, call),
        removeHandler: (channel: string) => handlers.delete(channel),
        on: nothing,
        removeListener: nothing
      },
      nativeTheme: { shouldUseDarkColors: false },
      net: { fetch: () => new Promise(() => {}) },
      protocol: { registerSchemesAsPrivileged: nothing },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (text: string) => Buffer.from(text),
        decryptStringAsync: async (data: Buffer) => ({ result: data.toString() })
      },
      session: {
        defaultSession: {
          setPermissionRequestHandler: nothing,
          setPermissionCheckHandler: nothing,
          protocol: { handle: nothing }
        }
      },
      shell: { openExternal: nothing }
    }
  }) as NodeJS.Module

  let asked = 0
  const close = () => void window.emit('close', { preventDefault: nothing })
  async function send(calls: readonly Sent[]) {
    for (const { channel, args, wait } of calls) {
      if (channel === 'lose companion') {
        const file = String(args[0])
        renameSync(file, file + '.away')
        lost = true
        await say({ at: 'dictionary missing' })
        app.emit('browser-window-focus', {}, window)
        continue
      }
      if (channel === 'pause') {
        await new Promise((resolve) => after(resolve, Number(args[0])))
        continue
      }
      const answer = ask(channel, args.map(given)).then(
        (value) => {
          answers.set(channel, value)
          return say({ answer: channel, value })
        },
        (error) => say({ answer: channel, value: String(error) })
      )
      if (wait) await answer
    }
  }
  const { startDesktop } = load('../src/main/bootstrap.ts') as {
    startDesktop(options: Record<string, unknown>): Promise<EventEmitter>
  }
  const window = await startDesktop({
    show: false,
    pickDirectory: async () => task.library ?? null,
    pickFiles: async () => (task.file ? [task.file] : []),
    pickDictionary: async () => task.file ?? null,
    pickNoteImage: async () => task.file ?? null,
    // The service in the network never answers.
    fetchSpeech: () => {
      void say({ at: 'the service in the network' })
      return new Promise(() => {})
    }
  })
  await send(task.calls)
  await new Promise((resolve) => after(resolve, task.runFor ?? 0))
  void say({ at: 'the window is closed' })
  close()
}

if (process.argv[1]?.includes('folder-app-desktop.ts'))
  text(process.stdin)
    .then((task) => run(JSON.parse(task) as DesktopTask))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
