import type { UiLocale } from './preferences'

export type MediaKind = 'pdf' | 'audio'
export const libraryChannels = {
  current: 'library:current',
  choose: 'library:choose',
  refresh: 'library:refresh'
} as const
export interface LibraryFile {
  relativePath: string
  name: string
  kind: MediaKind
  size: number
  modifiedAt: string
}
export interface LibrarySnapshot {
  name: string
  root: string
  files: LibraryFile[]
  warnings: string[]
  warningDetails?: { code: 'file-unreadable' | 'directory-unreadable'; path: string }[]
  truncated: boolean
}
export type LibraryErrorCode =
  | 'settings-unreadable'
  | 'library-unavailable'
  | 'busy'
  | 'read-failed'
  | 'invalid-request'
  // M5 (0074): the folder is bound to another library (its .lingo-craft marker).
  | 'library-other'
export type LibraryResult =
  | { ok: true; library: LibrarySnapshot | null }
  | { ok: false; message: string; code?: LibraryErrorCode }
export interface LibraryApi {
  current(): Promise<LibraryResult>
  choose(locale?: UiLocale): Promise<LibraryResult>
  refresh(): Promise<LibraryResult>
}
