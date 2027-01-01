export type MediaKind = 'pdf' | 'audio'
export const libraryChannels = { current: 'library:current' } as const
export interface LibraryFile {
  readonly assetId: string
  readonly name: string
  readonly kind: MediaKind
  readonly size: number
  readonly state: 'here' | 'missing' | 'other-size' | 'unknown'
}
export interface LibrarySnapshot {
  files: LibraryFile[]
}
export type LibraryResult = { ok: true; library: LibrarySnapshot | null } | { ok: false }
export interface LibraryApi {
  current(): Promise<LibraryResult>
}
