import path from 'node:path'
import { lstat, realpath, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileVersion } from './disk'
import type { FolderStore } from '../database'

export function temporaryNumber(staged: string, file: string) {
  if (staged === file) return 1
  const stem = staged.slice(0, -7) + '.'
  if (!file.startsWith(stem) || !file.endsWith('.import')) return 0
  const number = file.slice(stem.length, -7)
  const n = Number(number)
  return n >= 2 && Number.isSafeInteger(n) && String(n) === number ? n : 0
}

export function presence(
  store: FolderStore,
  found: Map<string, number>,
  temporary: string[],
  unknown: Set<string>
) {
  const { assets, staged } = store.material()
  const result = {
    here: [] as string[],
    missing: [] as string[],
    unknown: [] as string[],
    size: [] as string[],
    unrecorded: temporary.filter((file) => !staged.some((name) => temporaryNumber(name, file)))
  }
  const remaining = new Set(found.keys())
  for (const asset of assets) {
    const file = String(asset.relative_path)
    remaining.delete(file)
    const parts = file.split('/')
    const unavailable =
      parts.some((_, index) => unknown.has(parts.slice(0, index + 1).join('/'))) || unknown.has('')
    const status = unavailable
      ? 'unknown'
      : !found.has(file)
        ? 'missing'
        : found.get(file) === asset.size
          ? 'here'
          : 'size'
    result[status].push(String(asset.id))
  }
  for (const file of remaining) result.unrecorded.push(file)
  return result
}

// A junction in any component must not redirect a library operation.
export async function localPath(root: string, relative: string) {
  if (
    relative.split('/').some((part) => !part || part === '..' || part === '.' || /[\\:]/.test(part))
  )
    throw Error('Invalid path')
  const base = await realpath(root)
  const file = path.join(root, relative)
  if (path.relative(base, await realpath(file)) !== relative.split('/').join(path.sep))
    throw Error('Redirected material')
  return file
}
export async function versionOf(file: string) {
  const info = await lstat(file, { bigint: true })
  if (!info.isFile() || !info.ino) throw Error('No file identity')
  return fileVersion(info)
}
export class FileChanged extends Error {}
export async function compareFile(file: string, limit = Infinity) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat({ bigint: true })
    const version = fileVersion(info)
    if (!info.isFile() || !info.ino) throw Error('Not a plain file')
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(256 * 1024)
    const size = Math.min(limit, Number(info.size))
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset
      )
      if (!bytesRead) throw new FileChanged()
      hash.update(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
    if (fileVersion(await handle.stat({ bigint: true })) !== version) throw new FileChanged()
    return { version, digest: hash.digest('hex'), size }
  } finally {
    await handle.close()
  }
}
