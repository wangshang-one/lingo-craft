// What one imported dictionary consists of (0085): exactly one MDX, optional MDD
// resource files and CSS files. Files are stored in the source folder under their
// content digest, so the record names them by digest; the original file name is
// kept for display and for resolving the CSS and resource names the entries use.

export type DictionaryFileRole = 'mdx' | 'mdd' | 'css'

export interface DictionaryFile {
  readonly role: DictionaryFileRole
  readonly digest: string
  readonly size: number
  readonly name: string
}

export const PACKAGE_LIMITS = { mdd: 20, css: 10, nameLength: 255, titleLength: 200 } as const
const DIGEST = /^[0-9a-f]{64}$/

export function roleOf(name: string): DictionaryFileRole | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.mdx')) return 'mdx'
  if (lower.endsWith('.mdd')) return 'mdd'
  if (lower.endsWith('.css')) return 'css'
  return null
}

// The stored copy of a file: `<digest>.<role>`, inside Lingo Craft/<library>/dictionaries/<dictionary>/.
export const storedName = (file: Pick<DictionaryFile, 'digest' | 'role'>) =>
  `${file.digest}.${file.role}`

export function parseFiles(value: unknown): DictionaryFile[] | null {
  if (!Array.isArray(value)) return null
  const files: DictionaryFile[] = []
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object') return null
    const { role, digest, size, name } = item as Record<string, unknown>
    if (role !== 'mdx' && role !== 'mdd' && role !== 'css') return null
    if (typeof digest !== 'string' || !DIGEST.test(digest)) return null
    if (!Number.isSafeInteger(size) || (size as number) < 0) return null
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > PACKAGE_LIMITS.nameLength ||
      /[\\/\0:]/.test(name) ||
      name.startsWith('.') ||
      roleOf(name) !== role
    )
      return null
    files.push({ role, digest, size: size as number, name: name.normalize('NFC') })
  }
  const count = (role: DictionaryFileRole) => files.filter((file) => file.role === role).length
  if (count('mdx') !== 1 || count('mdd') > PACKAGE_LIMITS.mdd || count('css') > PACKAGE_LIMITS.css)
    return null
  if (new Set(files.map((file) => file.name.toLowerCase())).size !== files.length) return null
  return files
}

export function parseTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const title = value.normalize('NFC').trim()
  return title && title.length <= PACKAGE_LIMITS.titleLength ? title : null
}

// Same-folder files that belong with an MDX: "<base>.mdd", "<base>.1.mdd", … and
// any CSS file. They are only offered; the user confirms what is imported.
export function companionNames(mdxName: string, folderNames: readonly string[]): string[] {
  const base = mdxName.replace(/\.mdx$/i, '').toLowerCase()
  return folderNames
    .filter((name) => {
      const lower = name.toLowerCase()
      if (lower.endsWith('.css')) return true
      if (!lower.endsWith('.mdd')) return false
      const stem = lower.slice(0, -4)
      return (
        stem === base ||
        new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d{1,2}$`).test(stem)
      )
    })
    .sort((a, b) => a.localeCompare(b))
}
