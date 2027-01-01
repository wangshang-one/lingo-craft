export interface FormerRoot {
  root: string
  library: string
  moved?: string
  release?: true
  partial?: { folder: string; place: string }
  blocked?: true // runtime only, inside the program
}
// Internal messages between the host and the single database thread (0075).
// Never exposed to the renderer, AI or MCP: those reach use cases through IPC.
import type {
  NoteChangeSource,
  NoteListResult,
  NoteReadResult,
  NoteReconcileResult,
  NoteSaveResult
} from '../../shared/contracts/notes'
import type { changeMaterial, materialState } from './material'
import type { LibrarySettings, SetSettingResult } from '../../shared/contracts/settings'
import type { RegisteredAsset } from '../modules/resources'
import type { ReaderAnchor } from '../../shared/contracts/reader'
import type { TaskRecord } from '../use-cases/tasks'
import type {
  createDictionaryOperations,
  DictionaryChange,
  DictionaryChangeOutcome,
  DictionaryPurgeOutcome,
  DictionaryRecord
} from '../use-cases/dictionaries'
import type { createWordOperations } from '../use-cases/words'
import type { createReviewOperations } from '../use-cases/review'
import type { createSpeakingOperations, SpeakingOutcome } from '../use-cases/speaking'

type Words = ReturnType<typeof createWordOperations>
type Dictionaries = ReturnType<typeof createDictionaryOperations>
type Review = ReturnType<typeof createReviewOperations>
type Recordings = ReturnType<typeof import('./recordings').recordingStore>
type Speaking = ReturnType<typeof createSpeakingOperations>

export interface DatabaseStatus {
  readonly libraryId: string
  readonly formatVersion: number
  readonly deviceId: string
  readonly file: string
}

export interface DatabaseCommands {
  'folder.pass': {
    input: { full: boolean; release?: boolean }
    output: import('../../shared/contracts/folder').PassReport
  }
  'folder.back': { input: null; output: boolean }
  'folder.counts': {
    input: null
    output: Pick<import('../../shared/contracts/folder').FolderStatus, 'held' | 'waiting' | 'gone'>
  }
  'folder.noted': { input: number; output: void }
  'folder.daily': { input: null; output: null }
  status: { input: null; output: DatabaseStatus }
  'attachments.list': {
    input: null
    output: readonly import('../../shared/contracts/attachments').ImageAsset[]
  }
  'attachments.get': {
    input: { id: string }
    output: import('../../shared/contracts/attachments').ImageAsset | null
  }
  'attachments.register': {
    input: import('../../shared/contracts/attachments').ImageAsset
    output: import('../../shared/contracts/attachments').ImageAsset
  }
  backup: { input: { directory: string; keep: number }; output: { file: string } }
  // The host sets `source` from the entry it serves (UI IPC = 'ui'); never the renderer.
  'notes.submit': {
    input: { source: NoteChangeSource; request: unknown }
    output: NoteSaveResult
  }
  'notes.reconcile': {
    input: { source: NoteChangeSource; request: unknown }
    output: NoteReconcileResult
  }
  // A11: a receipt by use case and request ID alone; read only.
  'notes.outcome': {
    input: { source: NoteChangeSource; request: unknown }
    output: NoteReconcileResult
  }
  'notes.read': { input: { noteId: string; revision?: string }; output: NoteReadResult }
  'notes.list': { input: null | { query: string }; output: NoteListResult }
  'notes.browse': {
    input: import('../../shared/contracts/notes').NoteBrowse
    output: import('../../shared/contracts/notes').NoteBrowseResult
  }
  'notes.details': {
    input: { noteId: string }
    output: import('../../shared/contracts/notes').NoteDetailsResult
  }
  'notes.life': {
    input: import('../../shared/contracts/notes').NoteLifeRequest
    output: import('../../shared/contracts/notes').NoteLifeResult
  }
  // A11: read only.
  'notes.lifeOutcome': {
    input: { requestId: string }
    output: import('../../shared/contracts/notes').NoteLifeOutcome
  }
  'notes.purge': {
    input: import('../../shared/contracts/notes').NotePurgeRequest
    output: import('../../shared/contracts/notes').NotePurgeResult
  }
  'notes.seen': { input: { conflictId: string }; output: void }
  'notes.editing': { input: { sessionId: string; noteId: string | null }; output: null }
  'notes.clearEditors': { input: null; output: null }
  'resources.list': { input: null; output: readonly RegisteredAsset[] }
  'material.state': { input: null; output: ReturnType<typeof materialState> }
  'material.change': {
    input: Parameters<typeof changeMaterial>[1]
    output: ReturnType<typeof changeMaterial>
  }
  // Reading (0083): the host resolves a registered asset before serving its file.
  'resources.find': { input: { assetId: string }; output: RegisteredAsset | null }
  'reader.position': {
    input: { resourceId: string }
    output: { position: ReaderAnchor | null; edition: string | null }
  }
  'reader.savePosition': {
    input: { resourceId: string; position: unknown; edition: string }
    output: { kind: 'saved' | 'unchanged' } | { kind: 'rejected' | 'unresolved'; reason: string }
  }
  // Long tasks (0075 rule 8): records on this computer only.
  'tasks.begin': {
    input: { kind: string; input: unknown; stage: string }
    output:
      { kind: 'started' | 'existing'; task: TaskRecord } | { kind: 'rejected'; reason: string }
  }
  'tasks.advance': {
    input: { id: string; stage: string; checkpoint: unknown }
    output: { kind: 'updated' } | { kind: 'rejected'; reason: string }
  }
  'tasks.finish': {
    input: { id: string; outcome: 'succeeded' | 'failed'; detail: unknown }
    output: { kind: 'finished' } | { kind: 'rejected'; reason: string }
  }
  'tasks.unfinished': { input: null; output: readonly TaskRecord[] }
  // Imported dictionaries (0085).
  'dictionaries.list': { input: null; output: readonly DictionaryRecord[] }
  'dictionaries.lookup': {
    input: Parameters<Dictionaries['lookup']>[0]
    output: ReturnType<Dictionaries['lookup']>
  }
  'dictionaries.register': {
    input: { id?: string; taskId?: string; title: string; files: unknown }
    output:
      | { kind: 'registered'; record: DictionaryRecord }
      | { kind: 'duplicate'; id: string; trashed: boolean }
      | { kind: 'rejected'; reason: string }
  }
  // D2 (0108): name, enabled, order, recycle bin; permanent deletion.
  'dictionaries.change': { input: DictionaryChange; output: DictionaryChangeOutcome }
  'dictionaries.purge': { input: { id: string }; output: DictionaryPurgeOutcome }
  'dictionaries.status': { input: string; output: ReturnType<Dictionaries['status']> }
  // Display styles (0108).
  'dictionaries.styles': { input: null; output: ReturnType<Dictionaries['styles']> }
  'dictionaries.style': { input: { id: string }; output: ReturnType<Dictionaries['styleOf']> }
  'dictionaries.styleVersion': {
    input: { id: string; revision: string }
    output: ReturnType<Dictionaries['styleVersion']>
  }
  'dictionaries.saveStyle': {
    input: { id: string; style: unknown; expectedRevision: string | null }
    output: ReturnType<Dictionaries['saveStyle']>
  }
  // Saved words and excerpts (0086).
  'words.save': { input: unknown; output: ReturnType<Words['save']> }
  'words.exampleTarget': { input: unknown; output: ReturnType<Words['exampleTarget']> }
  'words.saveExamples': { input: unknown; output: ReturnType<Words['saveExamples']> }
  'words.deleteExample': { input: { id: string }; output: ReturnType<Words['deleteExample']> }
  // A11: read only.
  'words.requestOutcome': { input: unknown; output: ReturnType<Words['requestOutcome']> }
  'words.unsave': { input: { entryId: string }; output: ReturnType<Words['unsave']> }
  'words.restore': { input: { entryId: string }; output: ReturnType<Words['restore']> }
  'words.saveExcerpt': {
    input: { requestId: string; excerpt: unknown }
    output: ReturnType<Words['saveExcerpt']>
  }
  'words.list': { input: null | { query: string }; output: ReturnType<Words['list']> }
  'words.detail': { input: { entryId: string }; output: ReturnType<Words['detail']> }
  'words.excerpts': { input: null; output: ReturnType<Words['excerpts']> }
  // Review (0087).
  'settings.all': { input: null; output: LibrarySettings }
  'settings.set': { input: { key: string; value: string }; output: SetSettingResult }
  'review.queue': {
    input: {
      dayStart: string
      dayEnd?: string
      scan?: boolean
      restoreEntryId?: string
      newLimit?: number
      kind?: import('../../shared/contracts/review').ReviewKind
    }
    output: ReturnType<Review['queue']>
  }
  'review.answer': { input: unknown; output: ReturnType<Review['answer']> }
  'review.undo': { input: unknown; output: ReturnType<Review['undo']> }
  'review.settings': { input: { newLimit: number }; output: ReturnType<Review['settings']> }
  'review.stats': { input: Parameters<Review['stats']>[0]; output: ReturnType<Review['stats']> }
  'review.weak': { input: { limit: number }; output: ReturnType<Review['weak']> }
  // Speaking practice (0089).
  'speaking.begin': { input: unknown; output: ReturnType<Speaking['begin']> }
  'speaking.finish': {
    input: { id: string; outcome: SpeakingOutcome }
    output: ReturnType<Speaking['finish']>
  }
  'speaking.held': { input: { id: string }; output: boolean }
  'speaking.get': { input: { id: string }; output: ReturnType<Speaking['get']> }
  'recording.keep': { input: import('./recordings').Wish; output: ReturnType<Recordings['keep']> }
  'recording.get': { input: { id: string }; output: ReturnType<Recordings['get']> }
  'recording.ids': { input: null; output: string[] }
  'recording.deletion': {
    input: import('./recordings').Deletion
    output: ReturnType<Recordings['deletion']>
  }
  'speaking.list': {
    input: { text: string; language: string }
    output: ReturnType<Speaking['list']>
  }
  'words.savedSources': {
    input: { sourceIds: readonly number[] }
    output: { sourceId: number; entryId: string }[]
  }
}
export type DatabaseCommand = keyof DatabaseCommands

export type DatabaseErrorCode =
  | 'newer_format'
  | 'wrong_library'
  | 'record_newer'
  | 'not_lingo_craft_database'
  | 'unrecognized_database'
  | 'invalid_request'
  | 'unknown_command'
  | 'database_closing'
  | 'database_stopped'
  | 'backup_failed'
  | 'internal'

export class DatabaseError extends Error {
  constructor(
    readonly code: DatabaseErrorCode,
    message: string = code
  ) {
    super(message)
    this.name = 'DatabaseError'
  }
}

export interface WorkerOptions {
  readonly kind: 'lingo-craft-database'
  readonly file: string
  readonly deviceId: string
  readonly backupDirectory: string
  readonly libraryId?: string
  readonly former?: readonly (string | FormerRoot)[]
  readonly folderRoot?: string
  readonly speech?: string
  readonly images?: string
}

export type HostMessage =
  | {
      readonly type: 'call'
      readonly id: number
      readonly command: string
      readonly input: unknown
    }
  | { readonly type: 'close'; readonly id: number }

export type ThreadMessage =
  | { readonly type: 'ready'; readonly status: DatabaseStatus }
  | { readonly type: 'failed'; readonly error: SerializedError }
  | { readonly type: 'reply'; readonly id: number; readonly ok: true; readonly value: unknown }
  | {
      readonly type: 'reply'
      readonly id: number
      readonly ok: false
      readonly error: SerializedError
    }

export interface SerializedError {
  readonly code: DatabaseErrorCode
  readonly message: string
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof DatabaseError) return { code: error.code, message: error.message }
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) }
}
