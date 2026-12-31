// Application-owned note data, independent of editor plugins and storage tables.
// Runtime validation belongs to the notes module; the bridge below only moves data.
import type { OperationRequest } from './operations'
export type NoteObjectType =
  'note' | 'resource' | 'entry' | 'grammar' | 'excerpt' | 'exercise' | 'course' | 'dictionary-entry'

export type NoteObjectReference = {
  readonly libraryId: string
  readonly objectType: NoteObjectType
  readonly objectId: string
  readonly blockId?: string
} & ({ readonly mode: 'current' } | { readonly mode: 'fixed'; readonly revision: string })

export interface NoteAssetReference {
  readonly libraryId: string
  readonly assetId: string
  readonly revision: string
}

export interface NoteQuote {
  readonly exact: string
  readonly prefix: string
  readonly suffix: string
}

export type NoteLocator =
  | {
      readonly kind: 'pdf'
      readonly pageIndex: number
      readonly rotation: 0 | 90 | 180 | 270
      readonly coordinateSpace: 'normalized-unrotated-page'
      readonly rectangles: readonly {
        readonly x: number
        readonly y: number
        readonly width: number
        readonly height: number
      }[]
      readonly quote?: NoteQuote
    }
  | {
      readonly kind: 'media'
      readonly trackId: string
      readonly startMs: number
      readonly endMs: number
      readonly quote?: NoteQuote
    }
  | {
      readonly kind: 'web'
      readonly captureRevision: string
      readonly quote: NoteQuote
      readonly selector?: string
    }
  | {
      readonly kind: 'epub'
      readonly documentId: string
      readonly cfi: string
      readonly quote?: NoteQuote
    }
  | {
      readonly kind: 'note-block'
      readonly blockId: string
      readonly startOffset: number
      readonly endOffset: number
      readonly offsetUnit: 'utf16'
    }
  | {
      readonly kind: 'image'
      readonly originalWidth: number
      readonly originalHeight: number
      readonly rectangle: {
        readonly x: number
        readonly y: number
        readonly width: number
        readonly height: number
      }
    }

export interface NoteSourceReference {
  readonly target: Omit<Extract<NoteObjectReference, { readonly mode: 'fixed' }>, 'blockId'>
  readonly carrierRevision: string
  readonly locator: NoteLocator
}

export type NoteMark =
  | { readonly type: 'bold' | 'italic' | 'underline' | 'strike' | 'code' }
  | { readonly type: 'link'; readonly attrs: { readonly href: string; readonly title?: string } }
  | { readonly type: 'language'; readonly attrs: { readonly tag: string } }

export type NoteInline =
  | { readonly type: 'text'; readonly text: string; readonly marks?: readonly NoteMark[] }
  | { readonly type: 'hardBreak'; readonly marks?: readonly NoteMark[] }
  | {
      readonly type: 'objectLink'
      readonly marks?: readonly NoteMark[]
      readonly attrs: {
        readonly refId: string
        readonly label: string
        readonly target: NoteObjectReference
      }
    }
  | {
      readonly type: 'sourceReference'
      readonly marks?: readonly NoteMark[]
      readonly attrs: {
        readonly refId: string
        readonly label: string
        readonly source: NoteSourceReference
      }
    }

export interface NoteParagraph {
  readonly type: 'paragraph'
  readonly attrs: { readonly blockId: string }
  readonly content: readonly NoteInline[]
}

export interface NoteTableCell {
  readonly type: 'tableCell' | 'tableHeader'
  readonly attrs: {
    readonly blockId: string
    readonly colspan: number
    readonly rowspan: number
    readonly colwidth: readonly number[] | null
  }
  readonly content: readonly NoteBlock[]
}

export interface NoteTableRow {
  readonly type: 'tableRow'
  readonly attrs: { readonly blockId: string }
  readonly content: readonly NoteTableCell[]
}

export interface NoteListItem {
  readonly type: 'listItem'
  readonly attrs: { readonly blockId: string }
  readonly content: readonly [NoteParagraph, ...NoteBlock[]]
}

export type NoteBlock =
  | NoteParagraph
  | {
      readonly type: 'heading'
      readonly attrs: { readonly blockId: string; readonly level: 1 | 2 | 3 | 4 | 5 | 6 }
      readonly content: readonly NoteInline[]
    }
  | {
      readonly type: 'blockquote'
      readonly attrs: { readonly blockId: string }
      readonly content: readonly NoteBlock[]
    }
  | {
      readonly type: 'bulletList'
      readonly attrs: { readonly blockId: string }
      readonly content: readonly NoteListItem[]
    }
  | {
      readonly type: 'orderedList'
      readonly attrs: { readonly blockId: string; readonly start: number }
      readonly content: readonly NoteListItem[]
    }
  | {
      readonly type: 'codeBlock'
      readonly attrs: { readonly blockId: string; readonly language: string | null }
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    }
  | { readonly type: 'horizontalRule'; readonly attrs: { readonly blockId: string } }
  | {
      readonly type: 'table'
      readonly attrs: { readonly blockId: string }
      readonly content: readonly NoteTableRow[]
    }
  | {
      readonly type: 'managedMedia'
      readonly attrs: {
        readonly blockId: string
        readonly mediaKind: 'image' | 'audio' | 'video' | 'file'
        readonly asset: NoteAssetReference
        readonly alt: string
        readonly title: string
        readonly width?: number
        readonly height?: number
      }
    }

export interface NoteBody {
  readonly schemaVersion: 1
  readonly document: { readonly type: 'doc'; readonly content: readonly NoteBlock[] }
}

// Aggregate, title and body revisions have distinct scopes. Library/Note identity
// and these revisions are assigned by the trusted commit owner, never the UI.
export interface NoteRecord {
  readonly libraryId: string
  readonly noteId: string
  readonly revision: string
  readonly titleRevision: string
  readonly bodyRevision: string
  readonly title: string
  readonly bodyJson: string
}

export interface CreateNoteInput {
  readonly contractVersion: 1
  readonly libraryId: string
  readonly title: string
  readonly bodyJson: string
}

// Where a change came from (0075). Permissions for AI/MCP are checked at their
// entry adapters; the local UI calls use cases directly.
export type NoteChangeSource = 'ui' | 'ai' | 'mcp'

export interface NoteRevisionConflict {
  readonly part: 'title' | 'body'
  readonly expected: string
  readonly current: string
}

// One-transaction save result (0075). `unresolved` only reports a storage error;
// the same requestId can then be reconciled or safely retried.
export type NoteSaveResult =
  | {
      readonly kind: 'committed'
      readonly requestId: string
      readonly noteId: string
      readonly revision: string
      readonly titleRevision: string
      readonly bodyRevision: string
      readonly changeCursor: number
    }
  | {
      readonly kind: 'not_committed'
      readonly requestId: string
      readonly reason: string
      readonly conflicts?: readonly NoteRevisionConflict[]
    }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'unresolved'; readonly reason: string }

// not_found: the request never committed; resending the same requestId is safe.
export type NoteReconcileResult =
  NoteSaveResult | { readonly kind: 'not_found'; readonly requestId: string }

// `editable` is false when the body uses a format this app version cannot edit
// (for example a newer schema); the page then shows it read-only.
export type NoteReadResult =
  | {
      readonly kind: 'found'
      readonly note: NoteRecord
      readonly editable: boolean
      readonly changeCursor: number
    }
  | { readonly kind: 'missing'; readonly changeCursor: number }
  | { readonly kind: 'rejected' | 'unresolved'; readonly reason: string }

export interface NoteSummary {
  readonly noteId: string
  readonly title: string
  readonly revision: string
  readonly updatedAt: string
  readonly deleted?: boolean
  readonly conflicts?: number
}
export interface NoteBrowse {
  readonly query?: string
  readonly trash?: boolean
  readonly cursor?: { readonly updatedAt: string; readonly noteId: string }
}
export type NoteBrowseResult =
  | {
      readonly kind: 'found'
      readonly notes: readonly NoteSummary[]
      readonly next: NoteBrowse['cursor'] | null
    }
  | { readonly kind: 'rejected' | 'unresolved'; readonly reason: string }
export interface NoteLifeRequest {
  readonly requestId: string
  readonly noteId: string
  readonly revision: string
  readonly deleted: boolean
  readonly sessionId?: string
}
export type NoteLifeResult =
  | { readonly ok: true; readonly noteId: string; readonly revision: string }
  | {
      readonly ok: false
      readonly code:
        'invalid_request' | 'conflict' | 'editing' | 'missing' | 'storage_error' | 'record_newer'
    }
// A11: the stored answer of an earlier trash or restore request (this computer's
// receipt). `not_found`: no receipt, either never done or removed with the note.
export type NoteLifeOutcome =
  | { readonly kind: 'found'; readonly result: NoteLifeResult }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'rejected' | 'unresolved'; readonly reason: string }
// 0115: delete a note in the trash forever (on every computer, with its history).
export interface NotePurgeRequest {
  readonly requestId: string
  readonly noteId: string
  readonly revision: string
}
export type NotePurgeResult =
  | { readonly ok: true; readonly noteId: string }
  | {
      readonly ok: false
      readonly code:
        | 'invalid_request'
        | 'missing'
        | 'not_in_trash'
        | 'conflict'
        | 'editing'
        | 'storage_error'
        | 'record_newer'
    }
export type NoteDetailsResult =
  | {
      readonly kind: 'found'
      readonly note: NoteRecord
      readonly deleted: boolean
      readonly backlinks: readonly NoteSummary[]
      readonly conflicts: readonly {
        readonly id: string
        readonly noteId: string
        readonly copyId: string
        readonly createdAt: string
        readonly unread: boolean
      }[]
    }
  | { readonly kind: 'missing' | 'unresolved'; readonly reason?: string }

export type NoteListResult =
  | {
      readonly kind: 'found'
      readonly notes: readonly NoteSummary[]
      readonly truncated: boolean
      readonly changeCursor: number
    }
  | { readonly kind: 'rejected' | 'unresolved'; readonly reason: string }

// Renderer-facing bridge (M3). The host always records these changes as source 'ui'.
export const notesChannels = {
  status: 'notes:status',
  list: 'notes:list',
  read: 'notes:read',
  save: 'notes:save',
  editing: 'notes:editing',
  reconcile: 'notes:reconcile',
  requestOutcome: 'notes:request-outcome',
  lifeOutcome: 'notes:life-outcome',
  browse: 'notes:browse',
  details: 'notes:details',
  life: 'notes:life',
  purge: 'notes:purge',
  seen: 'notes:seen'
} as const

export type NotesStatus =
  | { readonly available: true; readonly libraryId: string }
  | { readonly available: false; readonly reason: 'database_unavailable' }

export interface NotesApi {
  browse(options?: NoteBrowse): Promise<NoteBrowseResult>
  details(noteId: string): Promise<NoteDetailsResult>
  life(request: NoteLifeRequest): Promise<NoteLifeResult>
  purge(request: NotePurgeRequest): Promise<NotePurgeResult>
  seen(conflictId: string): Promise<void>
  status(): Promise<NotesStatus>
  list(query?: string): Promise<NoteListResult>
  // An editor holds this session until its final autosave has settled.
  editing(sessionId: string, noteId: string | null): Promise<void>
  read(noteId: string, revision?: string): Promise<NoteReadResult>
  save(request: OperationRequest): Promise<NoteSaveResult>
  reconcile(request: OperationRequest): Promise<NoteReconcileResult>
  // A11: the stored result of an earlier request found by its use case and fixed
  // request ID alone (no payload). Read only. `not_found`: no receipt, either
  // never committed or removed with a note deleted forever.
  requestOutcome(useCase: NoteOperationUseCase, requestId: string): Promise<NoteReconcileResult>
  // A11: a trash request's receipt by its request ID. Read only.
  lifeOutcome(requestId: string): Promise<NoteLifeOutcome>
}

export type NoteOperationUseCase = 'notes.create' | 'notes.update' | 'notes.append'

export interface UpdateNoteInput {
  readonly contractVersion: 1
  readonly libraryId: string
  readonly noteId: string
  readonly changes: {
    readonly title?: { readonly expectedRevision: string; readonly value: string }
    readonly body?: { readonly expectedRevision: string; readonly json: string }
  }
}
