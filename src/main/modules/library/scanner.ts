import type { BigIntStats } from 'node:fs'
import { opendir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { entryOf } from '../../cloud-entry'
interface Candidate {
  name: string
  relativePath: string
  kind: 'pdf' | 'audio'
  size: number
  info: BigIntStats
}

const audioExtensions = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'])
const ignoredDirectories = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])
const fileOrder = new Intl.Collator('zh-CN', { numeric: true })

// The file types the library shows (and may import), by extension.
export function mediaKind(name: string): 'pdf' | 'audio' | null {
  const extension = path.extname(name).toLowerCase()
  return extension === '.pdf' ? 'pdf' : audioExtensions.has(extension) ? 'audio' : null
}

export async function listCandidates(
  root: string,
  maxEntries = 100_000,
  allowed: (file: string) => boolean = () => true
): Promise<{ files: Candidate[]; truncated: boolean }> {
  if (!allowed(root)) throw Error('Private directory')
  const canonicalRoot = await realpath(root)
  if (!allowed(canonicalRoot) || !(await stat(canonicalRoot)).isDirectory())
    throw new Error('请选择文件夹，而不是文件。')
  const files: Candidate[] = []
  const pending = [canonicalRoot]
  let examined = 0
  let truncated = false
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
        if (!allowed(fullPath)) continue
        const found = await entryOf(directory, entry).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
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
          const info = await stat(fullPath, { bigint: true })
          files.push({
            name: entry.name,
            relativePath: path.relative(canonicalRoot, fullPath).split(path.sep).join('/'),
            kind,
            info,
            size: Number(info.size)
          })
        } catch {
          continue
        }
      }
    } catch {
      if (directory === canonicalRoot)
        throw new Error('无法读取资料库，请检查文件夹是否存在以及访问权限。')
    }
  }
  files.sort((a, b) => fileOrder.compare(a.relativePath, b.relativePath))
  return { files, truncated }
}
