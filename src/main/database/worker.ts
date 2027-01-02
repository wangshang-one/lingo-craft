import { changeMaterial, materialState } from './material'
import { recordingStore } from './recordings'
import { readdir } from 'node:fs/promises'
import { createFolder, createDiskFiles, type FolderFiles, type Folder } from '../folder'
import { createFolderStore } from './folder-store'
import type { Migration } from './migrations'
import { backupDue } from './backup'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { derived } from '../folder/forms'
import { markChanged, windowsDrive } from '../drive/windows'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createNoteOperations, defaultNoteBudgets } from '../use-cases/note-operations'
import type { NoteCaller } from '../use-cases/note-operations'
import type { NoteChangeSource } from '../../shared/contracts/notes'
import { openEngine } from './connection'
import type { DatabaseEngine } from './connection'
import { createNoteStore } from './notes'
import { createCatalogStore } from './note-catalog'
import { attachmentOperations } from './attachments'
import { createNoteCatalog } from '../use-cases/note-catalog'
import { createResourceStore } from './resources'
import { createResourceOperations } from '../use-cases/resources'
import { createReadingStore } from './reading'
import { createSpeakingStore } from './speaking'
import { createSpeakingOperations } from '../use-cases/speaking'
import { parseStoredResult } from '../modules/speech'
import { createReadingOperations } from '../use-cases/reading'
import { createTaskStore } from './tasks'
import { createTaskOperations } from '../use-cases/tasks'
import { createDictionaryStore } from './dictionaries'
import { createDictionaryOperations } from '../use-cases/dictionaries'
import { createWordsStore } from './words'
import { createWordOperations, type WordsCaller } from '../use-cases/words'
import { createSettingsStore } from './settings'
import { createReviewStore } from './review'
import { createReviewOperations } from '../use-cases/review'
import { isKind } from '../modules/review'
import { DatabaseError, serializeError } from './protocol'
import type { DatabaseCommands, HostMessage, ThreadMessage, WorkerOptions } from './protocol'

export interface ServerPort {
  postMessage(message: ThreadMessage): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  close(): void
}

// Composition inside the database thread: the store and use cases share its engine.
interface Context {
  folder?: Folder
  daily?: () => Promise<null>
  readonly attachments: ReturnType<typeof attachmentOperations>
  readonly catalog: ReturnType<typeof createNoteCatalog>
  readonly engine: DatabaseEngine
  readonly notes: ReturnType<typeof createNoteOperations>
  readonly resources: ReturnType<typeof createResourceOperations>
  readonly reading: ReturnType<typeof createReadingOperations>
  readonly tasks: ReturnType<typeof createTaskOperations>
  readonly dictionaries: ReturnType<typeof createDictionaryOperations>
  readonly words: ReturnType<typeof createWordOperations>
  readonly settings: ReturnType<typeof createSettingsStore>
  readonly review: ReturnType<typeof createReviewOperations>
  readonly recordings: ReturnType<typeof recordingStore>
  readonly blocked: ReturnType<typeof createFolderStore>['blocked']
  readonly speaking: ReturnType<typeof createSpeakingOperations>
}

export const stableId = (parts: readonly string[]) => derived(...parts)
function createContext(engine: DatabaseEngine): Context {
  const notes = createNoteOperations({
    store: createNoteStore(engine),
    newId: randomUUID,
    now: () => new Date(),
    requestBudget: defaultNoteBudgets.request,
    bodyBudget: defaultNoteBudgets.body
  })
  return {
    engine,
    recordings: recordingStore(engine),
    blocked: createFolderStore(engine, { newId: randomUUID, now: () => new Date() }).blocked,
    attachments: attachmentOperations(engine),
    resources: createResourceOperations({
      store: createResourceStore(engine),
      newId: randomUUID,
      now: () => new Date()
    }),
    reading: createReadingOperations({
      store: createReadingStore(engine),
      newId: randomUUID,
      now: () => new Date()
    }),
    speaking: createSpeakingOperations({
      store: createSpeakingStore(engine),
      newId: randomUUID,
      now: () => new Date()
    }),
    settings: createSettingsStore(engine, { newId: randomUUID, now: () => new Date() }),
    review: createReviewOperations({
      store: createReviewStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      stableId
    }),
    words: createWordOperations({
      store: createWordsStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      stableId
    }),
    dictionaries: createDictionaryOperations({
      store: createDictionaryStore(engine),
      newId: randomUUID,
      now: () => new Date()
    }),
    tasks: createTaskOperations({
      store: createTaskStore(engine),
      newId: randomUUID,
      now: () => new Date()
    }),
    notes,
    catalog: createNoteCatalog({
      store: createCatalogStore(engine),
      newId: randomUUID,
      now: () => new Date(),
      isEditing: notes.isEditing
    })
  }
}

type Handlers = {
  [K in keyof DatabaseCommands]: (
    context: Context,
    input: unknown
  ) => Promise<DatabaseCommands[K]['output']> | DatabaseCommands[K]['output']
}

function validEntry(context: Context, excerpt: unknown) {
  const { assetId, resourceId } = (excerpt ?? {}) as Record<string, unknown>
  if (typeof assetId !== 'string') return false
  const asset = context.resources.find(assetId)
  return !!asset && asset.kind === 'pdf' && asset.resourceId === resourceId
}
const SOURCES: readonly NoteChangeSource[] = ['ui', 'ai', 'mcp']

function noteCall(context: Context, input: unknown): { caller: NoteCaller; request: unknown } {
  if (
    !input ||
    typeof input !== 'object' ||
    !('source' in input) ||
    !('request' in input) ||
    !SOURCES.includes(input.source as NoteChangeSource)
  )
    throw new DatabaseError('invalid_request')
  return {
    caller: {
      source: input.source as NoteChangeSource,
      libraryId: context.engine.status.libraryId,
      deviceId: context.engine.status.deviceId
    },
    request: input.request
  }
}

const wordsCaller = (context: Context): WordsCaller => ({
  libraryId: context.engine.status.libraryId,
  deviceId: context.engine.status.deviceId
})

const handlers: Handlers = {
  async 'folder.counts'({ engine, folder }) {
    const waitingFiles = folder ? await folder.waitingFiles() : 0
    return engine.transaction((db) => {
      const gone = db
        .prepare(
          `SELECT count(*) FILTER(WHERE state='gone' AND name NOT LIKE 'kept/%') n,
                  count(*) FILTER(WHERE state='gone' AND EXISTS(
                    SELECT 1 FROM folder_rows WHERE kind='recording-keep'
                      AND name='kept/'||id||'.'||change||'.wav'
                      AND json_extract(item,'$.data.kept')=1
                  )) recordings,
                  max(finding) last FROM folder_images`
        )
        .get()!
      return {
        gone:
          gone.n || gone.recordings
            ? {
                recordings: Number(gone.recordings),
                count: Number(gone.n),
                upTo: Number(gone.last)
              }
            : null,
        waiting:
          waitingFiles === null
            ? null
            : waitingFiles +
              Number(db.prepare('SELECT count(*) n FROM folder_rows WHERE waiting=1').get()!.n),
        held: Number(
          db.prepare('SELECT count(*) n FROM (SELECT DISTINCT kind,id FROM folder_newer)').get()!.n
        )
      }
    })
  },
  'folder.noted'({ engine }, upTo) {
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo < 1)
      throw new DatabaseError('invalid_request')
    engine.transaction((db) => {
      db.prepare("UPDATE folder_images SET state='noted' WHERE state='gone' AND finding<=?").run(
        upTo
      )
    })
  },
  'folder.pass': ({ folder }, input) => {
    if (
      !folder ||
      !input ||
      typeof input !== 'object' ||
      !('full' in input) ||
      typeof input.full !== 'boolean'
    )
      throw new DatabaseError('invalid_request')
    return folder.pass({ full: input.full, release: 'release' in input && input.release === true })
  },
  'folder.back': ({ folder }) => folder?.putVaultBack() ?? false,
  'folder.daily': ({ daily }) => daily?.() ?? null,
  'attachments.list': ({ attachments }) => attachments.list(),
  'attachments.get': ({ attachments }, input) => attachments.get((input as { id: string }).id),
  'attachments.register': ({ attachments }, input) =>
    attachments.register(input as import('../../shared/contracts/attachments').ImageAsset),
  status: ({ engine }) => engine.status,
  'notes.submit'(context, input) {
    const { caller, request } = noteCall(context, input)
    return context.notes.submit(caller, request)
  },
  'notes.reconcile'(context, input) {
    const { caller, request } = noteCall(context, input)
    return context.notes.reconcile(caller, request)
  },
  'notes.outcome'(context, input) {
    const { caller, request } = noteCall(context, input)
    return context.notes.outcome(caller, request)
  },
  'notes.read'({ notes }, input) {
    if (!input || typeof input !== 'object' || !('noteId' in input))
      throw new DatabaseError('invalid_request')
    const { noteId, revision } = input as { noteId: unknown; revision?: unknown }
    return notes.read(noteId as string, revision as string | undefined)
  },
  'notes.list': ({ notes }, input) => notes.list((input as { query?: string } | null)?.query),
  'notes.browse': ({ catalog }, input) => catalog.browse(input),
  'notes.details': ({ catalog }, input) => catalog.details((input as { noteId: unknown })?.noteId),
  'notes.life': ({ catalog, engine }, input) => catalog.life(engine.status.deviceId, input),
  'notes.lifeOutcome': ({ catalog, engine }, input) =>
    catalog.lifeOutcome(
      engine.status.deviceId,
      (input as { requestId?: unknown } | null)?.requestId
    ),
  'notes.purge': ({ catalog, engine }, input) => catalog.purge(engine.status.deviceId, input),
  'notes.seen': ({ catalog }, input) =>
    catalog.seen((input as { conflictId: unknown })?.conflictId),
  'notes.clearEditors': ({ notes }) => {
    notes.clearEditors()
    return null
  },
  'notes.editing': ({ notes }, input) => {
    const { sessionId, noteId } = input as { sessionId: string; noteId: string | null }
    notes.editing(sessionId, noteId)
    return null
  },
  'resources.list': ({ resources }) => resources.list(),
  'material.state': ({ engine }) => materialState(engine),
  'material.change': ({ engine }, input) =>
    changeMaterial(engine, input as DatabaseCommands['material.change']['input']),
  'resources.find'({ resources }, input) {
    const assetId = (input as { assetId?: unknown } | null)?.assetId
    if (typeof assetId !== 'string' || !assetId || assetId.length > 64)
      throw new DatabaseError('invalid_request')
    return resources.find(assetId)
  },
  'reader.position'({ reading }, input) {
    const resourceId = (input as { resourceId?: unknown } | null)?.resourceId
    if (typeof resourceId !== 'string' || !resourceId || resourceId.length > 64)
      throw new DatabaseError('invalid_request')
    return reading.savedPosition(resourceId)
  },
  'reader.savePosition'({ engine, reading }, input) {
    const { resourceId, position, edition } = (input ?? {}) as Record<string, unknown>
    return reading.savePosition(engine.status.deviceId, resourceId, position, edition)
  },
  'tasks.begin'({ tasks }, input) {
    const { kind, input: taskInput, stage } = (input ?? {}) as Record<string, unknown>
    return tasks.begin(kind, taskInput, stage)
  },
  'tasks.advance'({ tasks }, input) {
    const { id, stage, checkpoint } = (input ?? {}) as Record<string, unknown>
    return tasks.advance(id, stage, checkpoint)
  },
  'tasks.finish'({ tasks }, input) {
    const { id, outcome, detail } = (input ?? {}) as Record<string, unknown>
    return tasks.finish(id, outcome, detail)
  },
  'tasks.unfinished': ({ tasks }) => tasks.unfinished(),
  'dictionaries.list': ({ dictionaries }) => dictionaries.list(),
  'dictionaries.lookup': ({ dictionaries }, input) =>
    dictionaries.lookup(input as DatabaseCommands['dictionaries.lookup']['input']),
  'dictionaries.status': ({ dictionaries }, id) => dictionaries.status(id as string),
  'dictionaries.styles': ({ dictionaries }) => dictionaries.styles(),
  'dictionaries.style': ({ dictionaries }, input) => dictionaries.styleOf(input),
  'dictionaries.styleVersion': ({ dictionaries }, input) => dictionaries.styleVersion(input),
  'words.save': (context, input) => {
    const excerpt = (input as { excerpt?: unknown })?.excerpt
    if (excerpt !== undefined && !validEntry(context, excerpt))
      return { kind: 'rejected', reason: 'invalid_request' }
    return context.words.save(wordsCaller(context), input)
  },
  'words.exampleTarget': (context, input) =>
    context.words.exampleTarget(wordsCaller(context), input),
  'words.saveExamples': (context, input) => context.words.saveExamples(wordsCaller(context), input),
  'words.requestOutcome': (context, input) =>
    context.words.requestOutcome(wordsCaller(context), input),
  'words.deleteExample': (context, input) =>
    context.words.deleteExample(wordsCaller(context), (input as { id?: unknown } | null)?.id),
  'words.unsave': (context, input) =>
    context.words.unsave(wordsCaller(context), (input as { entryId?: unknown } | null)?.entryId),
  'words.restore': (context, input) =>
    context.words.restore(wordsCaller(context), (input as { entryId?: unknown } | null)?.entryId),
  'words.saveExcerpt'(context, input) {
    const { requestId, excerpt } = (input ?? {}) as Record<string, unknown>
    if (!validEntry(context, excerpt)) return { kind: 'rejected', reason: 'invalid_request' }
    return context.words.saveExcerpt(wordsCaller(context), requestId, excerpt)
  },
  'words.list': ({ words }, input) => words.list((input as { query?: string } | null)?.query),
  'settings.all': ({ settings }) => settings.all(),
  'settings.set': ({ settings }, input) => {
    const choice = input as { key: unknown; value: unknown }
    return settings.set(choice?.key, choice?.value)
  },
  'review.queue'({ review }, input) {
    const { dayStart, dayEnd, newLimit, kind, scan, restoreEntryId } = (input ?? {}) as Record<
      string,
      unknown
    >
    if (
      typeof dayStart !== 'string' ||
      !Number.isFinite(Date.parse(dayStart)) ||
      (newLimit !== undefined &&
        (!Number.isSafeInteger(newLimit) ||
          (newLimit as number) < 0 ||
          (newLimit as number) > 100)) ||
      (kind !== undefined && !isKind(kind)) ||
      (dayEnd !== undefined &&
        (typeof dayEnd !== 'string' || !Number.isFinite(Date.parse(dayEnd)))) ||
      (scan !== undefined && typeof scan !== 'boolean') ||
      (restoreEntryId !== undefined &&
        (typeof restoreEntryId !== 'string' || restoreEntryId.length > 64))
    )
      throw new DatabaseError('invalid_request')
    return review.queue({
      dayStart,
      dayEnd: dayEnd as string | undefined,
      scan: scan as boolean | undefined,
      restoreEntryId: restoreEntryId as string | undefined,
      newLimit: newLimit as number | undefined,
      kind: kind as import('../../shared/contracts/review').ReviewKind | undefined
    })
  },
  'review.answer': (context, input) => context.review.answer(wordsCaller(context), input),
  'review.undo': (context, input) => context.review.undo(wordsCaller(context), input),
  'review.settings': (context, input) =>
    context.review.settings(wordsCaller(context), (input as { newLimit: unknown })?.newLimit),
  'review.stats': ({ review }, input) => {
    const value = input as Parameters<typeof review.stats>[0]
    if (
      !value ||
      !Array.isArray(value.days) ||
      value.days.length !== 7 ||
      (value.kind !== undefined && !isKind(value.kind)) ||
      value.days.some(
        (d) =>
          typeof d.date !== 'string' ||
          typeof d.start !== 'string' ||
          typeof d.end !== 'string' ||
          !Number.isFinite(Date.parse(d.start)) ||
          !Number.isFinite(Date.parse(d.end))
      )
    )
      throw new DatabaseError('invalid_request')
    return review.stats(value)
  },
  'review.weak': ({ review }, input) => {
    const limit = (input as { limit?: unknown } | null)?.limit
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 50)
      throw new DatabaseError('invalid_request')
    return review.weak({ limit: limit as number })
  },
  'speaking.held': ({ blocked }, input) => {
    const id = (input as { id?: unknown })?.id
    if (typeof id !== 'string') throw new DatabaseError('invalid_request')
    return blocked('speaking-attempt', id)
  },
  'speaking.begin': ({ engine, speaking }, input) => speaking.begin(engine.status.deviceId, input),
  'speaking.finish'({ engine, speaking }, input) {
    const { id, outcome } = (input ?? {}) as { id?: unknown; outcome?: unknown }
    const value = (outcome ?? {}) as Record<string, unknown>
    // The result is checked again so nothing malformed is stored.
    const result = value.kind === 'assessed' ? parseStoredResult(value.result) : null
    if (
      !(value.kind === 'assessed' && result && typeof value.engine === 'string') &&
      !(value.kind === 'no_speech' && typeof value.engine === 'string') &&
      !(value.kind === 'failed' && typeof value.error === 'string')
    )
      throw new DatabaseError('invalid_request')
    const checked =
      value.kind === 'assessed'
        ? { kind: 'assessed' as const, result: result!, engine: String(value.engine).slice(0, 100) }
        : value.kind === 'no_speech'
          ? { kind: 'no_speech' as const, engine: String(value.engine).slice(0, 100) }
          : { kind: 'failed' as const, error: value.error as never }
    return speaking.finish(engine.status.deviceId, id, checked)
  },
  'speaking.get': ({ speaking }, input) => speaking.get((input as { id?: unknown } | null)?.id),
  'recording.keep': ({ recordings }, input) =>
    recordings.keep(input as import('./recordings').Wish),
  'recording.get': ({ recordings }, input) => recordings.get((input as { id: string }).id),
  'recording.ids': ({ recordings }) => recordings.ids(),
  'recording.deletion': ({ recordings }, input) =>
    recordings.deletion(input as import('./recordings').Deletion),
  'speaking.list'({ speaking }, input) {
    const { text, language } = (input ?? {}) as Record<string, unknown>
    return speaking.list(text, language)
  },
  'words.detail': ({ words }, input) =>
    words.detail((input as { entryId?: unknown } | null)?.entryId),
  'words.excerpts': ({ words }) => words.excerpts(),
  'words.savedSources': (context, input) =>
    context.words.savedSources(
      wordsCaller(context),
      (input as { sourceIds?: unknown } | null)?.sourceIds
    ),
  'dictionaries.register': ({ engine, dictionaries }, input) =>
    dictionaries.register(engine.status.deviceId, input),
  'dictionaries.change': ({ engine, dictionaries }, input) =>
    dictionaries.change(engine.status.deviceId, input),
  'dictionaries.purge': ({ engine, dictionaries }, input) =>
    dictionaries.purge(engine.status.deviceId, input),
  'dictionaries.saveStyle': ({ engine, dictionaries }, input) =>
    dictionaries.saveStyle(engine.status.deviceId, input),
  async backup({ engine }, input) {
    if (
      !input ||
      typeof input !== 'object' ||
      !('directory' in input) ||
      !('keep' in input) ||
      typeof input.directory !== 'string' ||
      !path.isAbsolute(input.directory) ||
      !Number.isSafeInteger(input.keep) ||
      (input.keep as number) < 1 ||
      (input.keep as number) > 100
    )
      throw new DatabaseError('invalid_request')
    return { file: await engine.backup(input.directory, input.keep as number) }
  }
}

// Commands run strictly one after another: this thread is the only writer.
export function serveDatabase(
  port: ServerPort,
  engine: DatabaseEngine,
  folder?: Folder,
  daily?: () => Promise<null>,
  abandon?: () => void
): void {
  const context = { ...createContext(engine), folder, daily }
  let queue: Promise<void> = Promise.resolve()
  let closing = false
  port.on('message', (raw) => {
    const message = raw as HostMessage
    if (!message || typeof message !== 'object' || !Number.isSafeInteger(message.id)) return
    const fail = (error: unknown): void =>
      port.postMessage({ type: 'reply', id: message.id, ok: false, error: serializeError(error) })
    if (closing) return fail(new DatabaseError('database_closing'))
    if (message.type === 'close') {
      closing = true
      abandon?.()
      queue = queue.then(() => {
        try {
          engine.close()
          port.postMessage({ type: 'reply', id: message.id, ok: true, value: null })
        } catch (error) {
          fail(error)
        }
        port.close()
      })
      return
    }
    if (message.type !== 'call') return fail(new DatabaseError('invalid_request'))
    const execute = async () => {
      try {
        const handler = Object.hasOwn(handlers, message.command)
          ? handlers[message.command as keyof Handlers]
          : null
        if (!handler) throw new DatabaseError('unknown_command')
        const value = await handler(context, message.input)
        port.postMessage({ type: 'reply', id: message.id, ok: true, value })
      } catch (error) {
        fail(error)
      }
    }
    // The drive can wait forever. Only the synchronous store calls own the
    // connection. Queue ordinary commands, backups and close in delivery order.
    if (message.command === 'folder.pass' || message.command === 'folder.back')
      void queue.then(execute)
    else queue = queue.then(execute)
  })
}

export async function startDatabase(
  port: ServerPort,
  options: WorkerOptions,
  seams?: {
    files?: FolderFiles
    now?: () => Date
    elapsed?: () => number
    migrations?: readonly Migration[]
  }
): Promise<void> {
  const now = seams?.now ?? (() => new Date())
  let folder: Folder | undefined
  let abandoned = false
  // No continuation of an outstanding drive call can reach the store after close.
  function guarded<T extends unknown[], R>(operation: (...args: T) => Promise<R>) {
    return async (...args: T) => {
      if (abandoned) return new Promise<never>(() => {})
      try {
        const result = await operation(...args)
        if (!abandoned) return result
      } catch (error) {
        if (!abandoned) throw error
      }
      // The port is closed. A pending promise keeps no event loop handle alive.
      return new Promise<never>(() => {})
    }
  }
  let engine: DatabaseEngine
  try {
    engine = await openEngine({
      ...options,
      ...(seams?.migrations ? { migrations: seams.migrations } : {})
    })
    if (options.folderRoot) {
      try {
        const store = createFolderStore(engine, { newId: randomUUID, now })
        const disk = seams?.files ?? createDiskFiles(undefined, markChanged())
        const files: FolderFiles = {
          take: guarded(
            (file: string, may: Parameters<NonNullable<FolderFiles['take']>>[1]) =>
              disk.take?.(file, (value) => !abandoned && may(value)) ??
              Promise.resolve('busy' as const)
          ),
          carryNew: disk.carryNew && guarded(disk.carryNew),
          appended: disk.appended,
          names: guarded(disk.names),
          list: guarded(disk.list),
          read: guarded(disk.read),
          append: guarded(
            (file: string, bytes: Uint8Array, check: (value: Uint8Array) => boolean) =>
              disk.append(file, bytes, (value) => !abandoned && check(value))
          ),
          replace: guarded(
            (file: string, bytes: Uint8Array, check: Parameters<FolderFiles['replace']>[2]) =>
              disk.replace(
                file,
                bytes,
                Object.assign((value: Uint8Array | null) => !abandoned && check(value), {
                  imageComputer: check.imageComputer,
                  verified: check.verified,
                  validate: check.validate
                })
              )
          ),
          writeNew: guarded(disk.writeNew),
          remove: guarded((file: string, proof: Parameters<FolderFiles['remove']>[1]) =>
            disk.remove(
              file,
              'stillCurrent' in proof
                ? { ...proof, stillCurrent: () => !abandoned && proof.stillCurrent() }
                : proof
            )
          )
        }
        folder = createFolder({
          elapsed: seams?.elapsed,
          root: options.folderRoot,
          former: options.former,
          drive: windowsDrive(),
          speech: engine.status.formatVersion >= 20 ? options.speech : undefined,
          images: options.images,
          active: () => !abandoned,
          files,
          store,
          now
        })
      } catch (error) {
        engine.close()
        throw error
      }
    }
  } catch (error) {
    port.postMessage({ type: 'failed', error: serializeError(error) })
    port.close()
    return
  }
  port.postMessage({ type: 'ready', status: engine.status })
  serveDatabase(
    port,
    engine,
    folder,
    async () => {
      const names = await readdir(options.backupDirectory).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      const date = now()
      if (backupDue(names, date, 86400000)) await engine.backup(options.backupDirectory, 7, date)
      return null
    },
    () => {
      abandoned = true
    }
  )
}

const options = workerData as WorkerOptions | undefined
if (!isMainThread && parentPort && options?.kind === 'lingo-craft-database')
  void startDatabase(parentPort as unknown as ServerPort, options)
