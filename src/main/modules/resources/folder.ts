// Rules for files registered in place inside the source folder (0074). Pure: the
// host scans the folder and stores registrations; nothing here touches files.

export type ResourceKind = 'pdf' | 'audio'
const KINDS: readonly string[] = ['pdf', 'audio']

export interface PresentFile {
  readonly relativePath: string
  readonly name: string
  readonly kind: ResourceKind
  readonly size: number
}

export interface RegisteredAsset {
  readonly assetId: string
  readonly resourceId: string
  readonly resourceName: string
  readonly kind: ResourceKind
  readonly relativePath: string
  readonly originalName: string
  readonly size: number
}

export interface FolderReport {
  readonly present: readonly { readonly asset: RegisteredAsset; readonly sizeChanged: boolean }[]
  // Registered but not at their path; candidates share name and size (a likely move).
  readonly missing: readonly {
    readonly asset: RegisteredAsset
    readonly candidates: readonly PresentFile[]
  }[]
  readonly unregistered: readonly PresentFile[]
}

export const MAX_FILES_PER_REQUEST = 1000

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

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

// Validates files offered for registration (from the host's scan of the folder).
export function parsePresentFiles(
  value: unknown,
  limit = MAX_FILES_PER_REQUEST
): PresentFile[] | null {
  if (!Array.isArray(value) || value.length > limit) return null
  const files: PresentFile[] = []
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object') return null
    const file = item as Record<string, unknown>
    const relativePath = normalizeRelativePath(file.relativePath)
    if (
      !relativePath ||
      typeof file.name !== 'string' ||
      file.name.normalize('NFC') !== baseName(relativePath) ||
      !KINDS.includes(file.kind as string) ||
      !Number.isSafeInteger(file.size) ||
      (file.size as number) < 0
    )
      return null
    files.push({
      relativePath,
      name: baseName(relativePath),
      kind: file.kind as ResourceKind,
      size: file.size as number
    })
  }
  return files
}

const sameName = (a: string, b: string) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en')

export function reconcileFolder(
  registered: readonly RegisteredAsset[],
  present: readonly PresentFile[]
): FolderReport {
  const byPath = new Map(present.map((file) => [file.relativePath.normalize('NFC'), file]))
  const registeredPaths = new Set(registered.map((asset) => asset.relativePath))
  const unregistered = present.filter((file) => !registeredPaths.has(file.relativePath))
  const result: {
    present: { asset: RegisteredAsset; sizeChanged: boolean }[]
    missing: { asset: RegisteredAsset; candidates: PresentFile[] }[]
  } = { present: [], missing: [] }
  for (const asset of registered) {
    const file = byPath.get(asset.relativePath)
    if (file) result.present.push({ asset, sizeChanged: file.size !== asset.size })
    else
      result.missing.push({
        asset,
        candidates: unregistered.filter(
          (candidate) =>
            candidate.size === asset.size && sameName(candidate.name, asset.originalName)
        )
      })
  }
  return { ...result, unregistered }
}
