import type {
  NoteRecord,
  NoteReconcileResult,
  NoteSaveResult,
  NotesApi
} from '../../../../shared/contracts/notes'
import type { OperationRequest } from '../../../../shared/contracts/operations'

export interface NoteDraft {
  readonly title: string
  readonly bodyJson: string
}

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'checking' | 'failed' | 'conflict'

export interface SessionSnapshot {
  readonly noteId: string | null
  readonly state: SaveState
  readonly reason?: string
}

type Api = Pick<NotesApi, 'save' | 'reconcile'>

interface Pending {
  readonly request: OperationRequest
  readonly draft: NoteDraft
  // The outcome is unknown (lost reply, stopped thread): check before resending.
  uncertain: boolean
}

export const EMPTY_BODY_JSON = JSON.stringify({
  schemaVersion: 1,
  document: { type: 'doc', content: [] }
})

const same = (a: NoteDraft, b: NoteDraft): boolean =>
  a.title === b.title && a.bodyJson === b.bodyJson

// One editing session of one note (M3). Only one save is in flight. Edits made
// while saving are saved right after it (version g, then g+1). A first save whose
// result is unknown is checked and resent with the SAME request, so continuing to
// type never creates a second note. Conflicts stop autosave and keep the draft.
export class NoteSession {
  private noteId: string | null
  private titleRevision: string | null
  private bodyRevision: string | null
  private saved: NoteDraft
  private draft: NoteDraft
  private pending: Pending | null = null
  private running: Promise<void> | null = null
  private rerun = false
  private state: SaveState = 'saved'
  private reason: string | undefined
  private readonly listeners = new Set<() => void>()
  private snapshotValue: SessionSnapshot

  constructor(
    private readonly api: Api,
    private readonly libraryId: string,
    initial: NoteRecord | null,
    private readonly newId: () => string = () => crypto.randomUUID(),
    private readonly onCommitted: (noteId: string) => void = () => undefined
  ) {
    this.noteId = initial?.noteId ?? null
    this.titleRevision = initial?.titleRevision ?? null
    this.bodyRevision = initial?.bodyRevision ?? null
    this.saved = initial
      ? { title: initial.title, bodyJson: initial.bodyJson }
      : { title: '', bodyJson: EMPTY_BODY_JSON }
    this.draft = this.saved
    this.snapshotValue = { noteId: this.noteId, state: this.state }
  }

  snapshot(): SessionSnapshot {
    return this.snapshotValue
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  current(): NoteDraft {
    return this.draft
  }

  update(draft: NoteDraft): void {
    this.draft = draft
    if (this.state === 'saved' || this.state === 'unsaved')
      this.set(same(draft, this.saved) ? 'saved' : 'unsaved')
  }

  canRetry(): boolean {
    return this.reason !== 'record_newer' && !(this.noteId && this.reason === 'note_not_found')
  }

  // Saves until the latest draft is stored, or stops at a failure or conflict.
  flush(): Promise<void> {
    if (!this.canRetry()) return Promise.resolve()
    if (this.running) {
      this.rerun = true
      return this.running
    }
    this.running = this.loop().finally(() => {
      this.running = null
      if (this.rerun) {
        this.rerun = false
        if (this.state !== 'conflict' && this.state !== 'failed') return this.flush()
      }
    })
    return this.running
  }

  // After a failure the user (or the next edit) may try again with the same request.
  retry(): Promise<void> {
    if (!this.canRetry()) return Promise.resolve()
    if (this.state === 'failed') this.set(this.pending?.uncertain ? 'checking' : 'unsaved')
    return this.flush()
  }

  private set(state: SaveState, reason?: string): void {
    this.state = state
    this.reason = reason
    this.snapshotValue = {
      noteId: this.noteId,
      state,
      ...(reason === undefined ? {} : { reason })
    }
    for (const listener of this.listeners) listener()
  }

  private request(draft: NoteDraft): OperationRequest {
    const base = {
      contractVersion: 1,
      libraryId: this.libraryId,
      requestId: this.newId(),
      useCaseVersion: 1
    } as const
    if (!this.noteId)
      return {
        ...base,
        useCase: 'notes.create',
        input: {
          contractVersion: 1,
          libraryId: this.libraryId,
          title: draft.title,
          bodyJson: draft.bodyJson
        }
      }
    const changes: Record<string, { expectedRevision: string; value?: string; json?: string }> = {}
    if (draft.title !== this.saved.title)
      changes.title = { expectedRevision: this.titleRevision!, value: draft.title }
    if (draft.bodyJson !== this.saved.bodyJson)
      changes.body = { expectedRevision: this.bodyRevision!, json: draft.bodyJson }
    return {
      ...base,
      useCase: 'notes.update',
      input: { contractVersion: 1, libraryId: this.libraryId, noteId: this.noteId, changes }
    }
  }

  private async loop(): Promise<void> {
    for (;;) {
      if (this.state === 'conflict') return
      if (!this.pending) {
        if (same(this.draft, this.saved)) return this.set('saved')
        this.pending = { request: this.request(this.draft), draft: this.draft, uncertain: false }
      }
      const pending = this.pending
      this.set(pending.uncertain ? 'checking' : 'saving')
      let result: NoteSaveResult | NoteReconcileResult
      try {
        result = pending.uncertain
          ? await this.api.reconcile(pending.request)
          : await this.api.save(pending.request)
        // Never committed: resending the very same request is safe.
        if (result.kind === 'not_found') result = await this.api.save(pending.request)
      } catch {
        result = { kind: 'unresolved', reason: 'connection' }
      }
      if (result.kind === 'committed') {
        const creating = !this.noteId
        this.noteId = result.noteId
        if (creating || pending.draft.title !== this.saved.title)
          this.titleRevision = result.titleRevision
        if (creating || pending.draft.bodyJson !== this.saved.bodyJson)
          this.bodyRevision = result.bodyRevision
        this.saved = pending.draft
        this.pending = null
        this.onCommitted(result.noteId)
        continue
      }
      if (result.kind === 'unresolved') {
        pending.uncertain = true
        return this.set('failed', result.reason)
      }
      this.pending = null
      if (result.kind === 'not_committed' && result.reason === 'revision_conflict')
        return this.set('conflict', result.reason)
      return this.set('failed', result.reason)
    }
  }
}
