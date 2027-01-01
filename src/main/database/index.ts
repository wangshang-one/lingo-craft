export type { FormerRoot } from './protocol'
export type { PendingFile } from './material'
export type { RecordingInfo } from './recordings'
import { emptyMain } from './connection'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { DatabaseError } from './protocol'
import type {
  DatabaseCommands,
  DatabaseStatus,
  HostMessage,
  ThreadMessage,
  WorkerOptions
} from './protocol'

export { loadDeviceId } from './device'
export { backupDue } from './backup'
export { currentDatabaseFormat } from './migrations'
export { DatabaseError } from './protocol'

export type { DatabaseCommands, DatabaseErrorCode, DatabaseStatus } from './protocol'

export interface ClientPort {
  postMessage(message: HostMessage): void
  on(event: 'message', listener: (message: unknown) => void): unknown
}

export interface DatabaseClient {
  readonly status: DatabaseStatus
  call<K extends keyof DatabaseCommands>(
    command: K,
    input: DatabaseCommands[K]['input']
  ): Promise<DatabaseCommands[K]['output']>
  // Waits for queued commands, closes the connection and the thread. If the thread
  // does not finish in time it is terminated; SQLite rolls back any open transaction.
  close(timeoutMs?: number): Promise<void>
  // Begin observing now, then check the queued replies once the pages finish.
  saving?(): () => Promise<boolean>
  finish?(): Promise<void>
  readonly stopped: Promise<void>
}

// Reads behind a manual backup can be abandoned with it. Only writes hold closing.
const savesRecord = {
  'folder.pass': false,
  'folder.back': false,
  'folder.counts': false,
  'folder.noted': true,
  'folder.daily': false,
  status: false,
  'attachments.list': false,
  'attachments.get': false,
  'attachments.register': true,
  backup: false,
  'notes.submit': true,
  'notes.reconcile': true,
  'notes.outcome': false,
  'notes.read': false,
  'notes.list': false,
  'notes.browse': false,
  'notes.details': false,
  'notes.life': true,
  'notes.lifeOutcome': false,
  'notes.purge': true,
  'notes.seen': true,
  'notes.editing': false,
  'notes.clearEditors': false,
  'resources.list': false,
  'material.state': false,
  'material.change': true,
  'resources.find': false,
  'reader.position': false,
  'reader.savePosition': true,
  'tasks.begin': true,
  'tasks.advance': true,
  'tasks.finish': true,
  'tasks.unfinished': false,
  'dictionaries.list': false,
  'dictionaries.lookup': false,
  'dictionaries.register': true,
  'dictionaries.change': true,
  'dictionaries.purge': true,
  'dictionaries.status': false,
  'dictionaries.styles': false,
  'dictionaries.style': false,
  'dictionaries.styleVersion': false,
  'dictionaries.saveStyle': true,
  'words.save': true,
  'words.exampleTarget': false,
  'words.saveExamples': true,
  'words.deleteExample': true,
  'words.requestOutcome': false,
  'words.unsave': true,
  'words.restore': true,
  'words.saveExcerpt': true,
  'words.list': false,
  'words.detail': false,
  'words.excerpts': false,
  'settings.all': false,
  'settings.set': true,
  'review.queue': false,
  'review.answer': true,
  'review.undo': true,
  'review.settings': true,
  'review.stats': false,
  'review.weak': false,
  'speaking.begin': true,
  'speaking.finish': true,
  'speaking.held': false,
  'speaking.get': false,
  'recording.keep': true,
  'recording.get': false,
  'recording.ids': false,
  'recording.deletion': true,
  'speaking.list': false,
  'words.savedSources': false
} satisfies Record<keyof DatabaseCommands, boolean>

export function connectDatabase(
  port: ClientPort,
  status: DatabaseStatus,
  exited: Promise<unknown>,
  terminate: () => Promise<unknown> = async () => undefined
): DatabaseClient {
  let nextId = 1
  let state: 'open' | 'closing' | 'stopped' = 'open'
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  port.on('message', (raw) => {
    const message = raw as ThreadMessage
    if (message?.type !== 'reply') return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.ok) waiter.resolve(message.value)
    else waiter.reject(new DatabaseError(message.error.code, message.error.message))
  })
  const stopped = exited.then(() => {
    state = 'stopped'
    for (const waiter of pending.values())
      waiter.reject(new DatabaseError('database_stopped', 'Database thread stopped'))
    pending.clear()
  })
  function send(message: HostMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      pending.set(message.id, { resolve, reject })
      port.postMessage(message)
    })
  }
  // Observe commands across page lifetimes. A folder pass can wait forever
  // on the drive and has its own shutdown deadline.
  let failures = 0
  const outstanding = new Set<Promise<void>>()
  function observe(reply: Promise<unknown>) {
    const done = reply
      .then(
        (value) => {
          const result = value as { kind?: string; ok?: boolean } | null
          if (
            result?.kind === 'failed' ||
            result?.kind === 'not_committed' ||
            result?.kind === 'rejected' ||
            result?.kind === 'unresolved' ||
            result?.ok === false
          )
            failures++
        },
        () => {
          failures++
        }
      )
      .finally(() => outstanding.delete(done))
    outstanding.add(done)
  }
  let closing: Promise<void> | null = null
  return {
    status,
    stopped,
    saving() {
      const before = failures
      return async () => {
        await Promise.all(outstanding)
        return failures === before
      }
    },
    call(command, input) {
      if (state !== 'open')
        return Promise.reject(
          new DatabaseError(state === 'closing' ? 'database_closing' : 'database_stopped')
        )
      const reply = send({ type: 'call', id: nextId++, command, input })
      if (savesRecord[command] || (command === 'dictionaries.lookup' && typeof input !== 'string'))
        observe(reply)
      return reply as Promise<never>
    },
    async finish() {
      if (state !== 'open') return
      state = 'closing'
      await send({ type: 'close', id: nextId++ })
    },
    close(timeoutMs = 5000) {
      if (closing) return closing
      if (state === 'stopped') return (closing = stopped)
      state = 'closing'
      const request = send({ type: 'close', id: nextId++ }).catch(() => undefined)
      let timer: NodeJS.Timeout | undefined
      const deadline = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      })
      closing = Promise.race([request.then(() => stopped), deadline])
        .then(async (result) => {
          if (result === 'timeout') {
            await terminate()
            await stopped
          }
        })
        .finally(() => clearTimeout(timer))
      return closing
    }
  }
}

export interface StartOptions {
  readonly workerFile: string
  readonly databaseFile: string
  readonly deviceId: string
  readonly backupDirectory: string
  readonly libraryId?: string
  readonly former?: readonly (string | import('./protocol').FormerRoot)[]
  readonly folderRoot?: string
  readonly speech?: string
  readonly images?: string
}

// Starts the single database thread (0075). Resolves once the library is open
// and migrated; rejects with the thread's error code otherwise.
export async function startDatabase(options: StartOptions): Promise<DatabaseClient> {
  const workerData: WorkerOptions = {
    kind: 'lingo-craft-database',
    file: options.databaseFile,
    deviceId: options.deviceId,
    backupDirectory: options.backupDirectory,
    ...(options.libraryId ? { libraryId: options.libraryId } : {}),
    former: options.former,
    speech: options.speech,
    ...(options.images ? { images: options.images } : {}),
    ...(options.folderRoot ? { folderRoot: options.folderRoot } : {})
  }
  const worker = new Worker(options.workerFile, { workerData })
  const exited = new Promise<number>((resolve) => worker.once('exit', resolve))
  worker.on('error', (error) => console.error('Database thread error', error))
  let onMessage: ((message: unknown) => void) | undefined
  try {
    const status = await new Promise<DatabaseStatus>((resolve, reject) => {
      onMessage = (raw) => {
        const message = raw as ThreadMessage
        if (message?.type === 'ready') resolve(message.status)
        else if (message?.type === 'failed')
          reject(new DatabaseError(message.error.code, message.error.message))
      }
      worker.on('message', onMessage)
      void exited.then((code) =>
        reject(new DatabaseError('database_stopped', `Database thread exited (${code})`))
      )
    })
    return connectDatabase(worker, status, exited, () => worker.terminate())
  } catch (error) {
    await worker.terminate()
    throw error
  } finally {
    if (onMessage) worker.off('message', onMessage)
  }
}

export type { FolderStore, Changes, Item, Stored } from './folder-store'

export { openEngine } from './connection'
export { newComputer } from './folder-store'

export function readFolderBinding(file: string, id: string) {
  if (emptyMain(file)) return null
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const row = db.prepare('SELECT library_id,root FROM library_meta CROSS JOIN folder_state').get()
    if (row?.library_id !== id) throw new DatabaseError('wrong_library')
    if (row.root !== null && typeof row.root !== 'string')
      throw new DatabaseError('unrecognized_database')
    return row.root
  } finally {
    db.close()
  }
}
