export type Moment = 'start' | 'focus' | 'timer' | 'saved-note' | 'leave' | 'full'
type VaultState =
  | { kind: 'older' | 'ours' | 'none' | 'arriving' | 'newer' | 'missing' | 'unreadable' }
  | { kind: 'other'; libraryId: string }
type Skip = { file: string; line?: number; reason: 'unopened' | 'newer' | 'damaged' | 'refused' }
export interface MaterialPresence {
  readonly here: readonly string[]
  readonly missing: readonly string[]
  readonly size: readonly string[]
  readonly unknown: readonly string[]
  readonly unrecorded: readonly string[]
}
export interface PassReport {
  readonly material: MaterialPresence | null
  readonly former: readonly { place: string; left: number; waiting: number; returned?: number }[]
  readonly foreign: number
  state: VaultState['kind']
  waiting: number
  notes: readonly string[]
  other: boolean
  copies: readonly { noteId: string; copyId: string }[]
  skipped: readonly Skip[]
}
// What the cloud drive has confirmed (0136, package 4b), by the last finished look. `name` is
// the one that the drive has given to Windows.
export type DriveStatus =
  | { readonly state: 'unknown' }
  | { readonly state: 'confirmed'; readonly name: string | null }
  | { readonly state: 'unconfirmed'; readonly name: string | null; readonly files: number }
// `saved`: false when the user has discarded something in this closing.
export interface DriveWaiting {
  readonly status: DriveStatus
  readonly saved: boolean
}

export type MoveOffer =
  | {
      readonly kind: 'move'
      readonly path: string
      readonly way: 'rename' | 'copy'
      readonly files: number
      readonly bytes: number
      readonly leaves: string | null
      readonly enters: string | null
      readonly online: number
    }
  | {
      readonly kind: 'refused'
      readonly path: string
      readonly state:
        | 'same'
        | 'taken'
        | 'inside'
        | 'program'
        | 'older'
        | 'no-room'
        | 'read-only'
        | 'unreadable'
        | 'not-here'
    }
export type MoveAnswer = 'out' | 'back' | 'again' | 'without' | 'cancel' | { readonly root: string }
export interface MoveQuestion {
  readonly what: 'both' | 'neither' | 'answer'
  readonly places: readonly { root: string; changed: string | null }[]
}
export type MoveEnd =
  | { readonly kind: 'moved'; readonly rest?: string }
  | {
      readonly kind: 'kept'
      readonly why: 'cancelled' | 'back' | 'no-room' | 'unreadable' | 'busy' | 'changing' | 'failed'
      readonly file?: string
      readonly rest?: string
    }
  | ({ readonly kind: 'ask' } & MoveQuestion)
export interface FolderStatus {
  readonly move?: {
    readonly to: string
    readonly way: 'rename' | 'copy'
    readonly done: number
    readonly of: number
    readonly ask?: MoveQuestion & { drive: string | null }
  }
  readonly moved?: MoveEnd
  readonly material?: PassReport['material']
  readonly former?: PassReport['former']
  readonly foreign?: number
  readonly report?: number
  readonly drive: DriveStatus
  readonly root: string | null
  readonly library: string | null // null with a root: the first choice waits
  readonly state: VaultState['kind'] | 'damaged' | null // of the last look
  readonly running: boolean
  readonly startedAt?: number // milliseconds, while running, for the two-minute notice
  readonly failed: boolean // the last pass ended by an error of the program
  readonly checkedAt: string | null // the last pass that read everything it met
  readonly waiting: number | null
  readonly gone: { count: number; recordings: number; upTo: number } | null
  readonly held: number // notes and records held for a newer program, from the database
  readonly skipped: PassReport['skipped']
}
export type FolderMessage = Pick<PassReport, 'notes' | 'other' | 'copies'> & {
  readonly status: FolderStatus
}
// What the folder at `path` allows.
export type Offer =
  | {
      readonly kind: 'open' | 'recover'
      readonly path: string
      readonly library: string
      readonly find?: true
    } // recover: known here, its marker is lost
  | { readonly kind: 'start-or-wait'; readonly path: string }
  | {
      readonly kind: 'refused'
      readonly path: string
      readonly state: VaultState['kind'] | 'damaged' | 'unclear' | 'program' // program: in the folder of the program, which is emptied
    }

export interface FolderApi {
  lookMove(): Promise<MoveOffer | null>
  move(offer: MoveOffer, synced: boolean): Promise<'done' | 'not-saved' | 'refused' | 'failed'>
  moveAnswer(answer: MoveAnswer): Promise<void>
  language(locale: import('./preferences').UiLocale): Promise<void>
  status(): Promise<FolderStatus>
  noted(upTo: number): Promise<void>
  look(waiting?: true, find?: true): Promise<Offer | null>
  cancel(): Promise<boolean>
  choose(
    offer: Offer,
    answer: 'open' | 'start' | 'wait',
    lose?: true
  ): Promise<'done' | 'not-saved' | 'refused' | 'failed'>
  release(report?: number): Promise<'done' | 'refused' | 'failed'>
  putBack(): Promise<boolean>
  request(moment: 'full' | 'saved-note' | 'leave'): Promise<void>
  onChooseRequested(listener: () => void): () => void
  onPicked(listener: () => void): () => void
  onChanged(listener: (message: FolderMessage) => void): () => void
  onSave(listener: (id: string) => void): () => void
  saved(id: string, ok: boolean): Promise<void>
  onResume(listener: () => void): () => void
  // At once, whatever the database does. "Confirmed" comes with onChanged, after its numbers.
  onDrive(listener: (drive: DriveStatus) => void): () => void
  // The closing waits for the drive; null: no longer.
  onDriveWaiting(listener: (waiting: DriveWaiting | null) => void): () => void
  closeNow(): Promise<void>
}
