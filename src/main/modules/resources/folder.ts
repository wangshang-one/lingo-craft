export type ResourceKind = 'pdf' | 'audio'
export interface RegisteredAsset {
  readonly format: number
  readonly fingerprint: string
  readonly copy: string
  readonly assetId: string
  readonly resourceId: string
  readonly resourceName: string
  readonly kind: ResourceKind
  readonly relativePath: string
  readonly originalName: string
  readonly size: number
}

// Paths are stored relative to the source folder, '/'-separated and Unicode NFC
// (macOS file names arrive decomposed), so every computer finds the same file.
export function normalizeRelativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const path = value.normalize('NFC')
  if (!path || path.length > 1024 || /[\\\0:]/.test(path) || path.startsWith('/')) return null
  const parts = path.split('/')
  // Hidden entries (including the app's own .lingo-craft folder) are never registered.
  if (
    parts.some(
      (part) =>
        !part ||
        part.toLowerCase() === 'lingo craft' ||
        part === '..' ||
        part.startsWith('.') ||
        part.length > 255
    )
  )
    return null
  return path
}

export const nameKey = (name: string) => name.normalize('NFC').toLocaleLowerCase('en')
export const isEdition = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
