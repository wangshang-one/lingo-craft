// What a look for a new version ends with (docs/architecture/release.md, "Interface").
export type LookAnswer =
  | { kind: 'current' } // nothing higher
  | { kind: 'ready'; version: string } // unpacked now or before
  | { kind: 'failed'; reason: 'not-installed' | 'no-answer' | 'not-ours' | 'damaged' | 'disk' }

export interface UpdatesState {
  version: string // the running one
  installed: boolean // the preview gets no updates
  ready: string | null // the version that the next start uses
}

export interface UpdatesApi {
  state(): Promise<UpdatesState>
  look(): Promise<LookAnswer> // of the user: the answer is told, whatever it is
  restart(): Promise<void> // into the version that is ready; asked to save first, as at every closing
  onReady(listener: () => void): () => void // `ready` has changed
  open(what: 'source' | 'notices'): Promise<void> // two fixed places, never one that the page names
}

export const updatesChannels = {
  state: 'updates:state',
  look: 'updates:look',
  restart: 'updates:restart',
  ready: 'updates:ready',
  open: 'updates:open'
} as const
