export type ImportProblem =
  | 'changed' // the source changed while it was copied
  | 'unreadable'
  | 'unsupported'
  | 'no-space'
  | 'path-too-long'
  | 'inside' // the source lies in the library
  | 'refused' // the library is not ours now, or must not be written
  | 'failed'
export interface Choice {
  readonly id: string
  readonly files: readonly {
    readonly name: string
    readonly folder: string
    readonly size: number
  }[]
  readonly directory?: boolean
  readonly truncated: boolean
}
export interface ImportEnd {
  readonly done: readonly { assetId: string; name: string }[]
  readonly problems: readonly { name: string; problem: ImportProblem | 'busy' | 'no_library' }[]
  readonly cancelled: boolean
}
export interface ImportState {
  readonly running: { readonly done: number; readonly of: number } | null
  /* rows with a temporary file alone */ readonly unfinished: readonly {
    readonly copy: string
    readonly name: string
    readonly whole: boolean
  }[]
  readonly unrecorded: readonly string[]
  readonly end: ImportEnd | null
}
export interface ResourcesApi {
  pick(what: 'files' | 'folder'): Promise<Choice | null>
  drop(files: File[]): Promise<Choice | null> // the preload asks Electron for the path of each (`webUtils.getPathForFile`); an object that the page has made has none and is left out
  begin(id: string, picked: readonly number[]): Promise<ImportEnd>
  keep(copy: string): Promise<ImportEnd>
  cancel(): Promise<void>
  state(): Promise<ImportState>
  onState(listener: (state: ImportState) => void): () => void
  closeEnd(): Promise<void>
}
export const resourcesChannels = {
  pick: 'resources:pick',
  drop: 'resources:drop',
  begin: 'resources:import',
  keep: 'resources:keep',
  cancel: 'resources:cancel',
  state: 'resources:state',
  closeEnd: 'resources:close-end',
  changed: 'resources:changed'
} as const
