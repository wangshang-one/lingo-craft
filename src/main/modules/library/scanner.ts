import { opendir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { entryOf } from '../../cloud-entry'
import type { LibraryFile, LibrarySnapshot } from '../../../shared/contracts/library'

const audioExtensions = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'])
const ignoredDirectories = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])
const fileOrder = new Intl.Collator('zh-CN', { numeric: true })

// The file types the library shows (and may import), by extension.
export function mediaKind(name: string): 'pdf' | 'audio' | null {
  const extension = path.extname(name).toLowerCase()
  return extension === '.pdf' ? 'pdf' : audioExtensions.has(extension) ? 'audio' : null
}

export async function scanLibrary(root: string, maxEntries = 100_000): Promise<LibrarySnapshot> {
  const canonicalRoot = await realpath(root)
  if (!(await stat(canonicalRoot)).isDirectory()) throw new Error('请选择文件夹，而不是文件。')
  const files: LibraryFile[] = []
  const warnings: string[] = []
  const warningDetails: NonNullable<LibrarySnapshot['warningDetails']> = []
  const pending = [canonicalRoot]
  let examined = 0
  let truncated = false
  const warn = (code: 'file-unreadable' | 'directory-unreadable', relativePath: string): void => {
    if (warnings.length < 30) {
      warnings.push(
        `${code === 'file-unreadable' ? '无法读取：' : '跳过无法访问的文件夹：'}${relativePath}`
      )
      warningDetails.push({ code, path: relativePath })
    }
  }

  while (pending.length && !truncated) {
    const directory = pending.pop()!
    try {
      const entries = await opendir(directory)
      for await (const entry of entries) {
        if (++examined > maxEntries) {
          truncated = true
          break
        }
        // Do not follow symlinks/junctions outside the selected library or into cycles.
        if (entry.name.startsWith('.')) continue
        const fullPath = path.join(directory, entry.name)
        const found = await entryOf(directory, entry).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          if (mediaKind(entry.name)) warn('file-unreadable', path.relative(canonicalRoot, fullPath))
        })
        if (found?.isDirectory()) {
          if (entry.name.toLowerCase() !== 'lingo craft' && !ignoredDirectories.has(entry.name))
            pending.push(fullPath)
          continue
        }
        if (!found?.isFile()) continue
        const kind = mediaKind(entry.name)
        if (!kind) continue
        try {
          const info = await stat(fullPath)
          files.push({
            name: entry.name,
            relativePath: path.relative(canonicalRoot, fullPath).split(path.sep).join('/'),
            kind,
            size: info.size,
            modifiedAt: info.mtime.toISOString()
          })
        } catch {
          warn('file-unreadable', path.relative(canonicalRoot, fullPath))
        }
      }
    } catch {
      if (directory === canonicalRoot)
        throw new Error('无法读取资料库，请检查文件夹是否存在以及访问权限。')
      warn('directory-unreadable', path.relative(canonicalRoot, directory))
    }
  }
  files.sort((a, b) => fileOrder.compare(a.relativePath, b.relativePath))
  return {
    name: path.basename(canonicalRoot) || canonicalRoot,
    root: canonicalRoot,
    files,
    warnings,
    warningDetails,
    truncated
  }
}
