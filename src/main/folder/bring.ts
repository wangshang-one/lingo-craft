import { createHash } from 'node:crypto'
import { lstat, readFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileVersion, ignored, uuid, type FolderFiles } from './disk'
import type { Skip } from './index'

export function matches(bytes: Uint8Array, digest: string) {
  return createHash('sha256').update(bytes).digest('hex') === digest
}
export function publisher(
  directory: string,
  listed: Set<string>,
  computer: string,
  files: FolderFiles,
  skipped: Skip[],
  mayChange: () => Promise<boolean>,
  active: () => boolean
) {
  if (!uuid.test(computer)) throw Error('Invalid computer')
  const attempted = new Set<string>()
  async function remove(name: string, before: number) {
    if (!active() || !(await mayChange()) || !active()) return false
    await files.remove(path.join(directory, name), { temporaryBefore: before, stillActive: active })
    listed.delete(name)
    return true
  }
  async function publish(name: string, bytes: Uint8Array, guard?: () => boolean) {
    const current = guard ?? active
    const target = path.join(directory, name)
    const temp = '.~' + name + '.' + computer + '.tmp'
    attempted.add(temp)
    try {
      if (listed.has(temp) && !(await remove(temp, Infinity))) return false
      if (!active() || !(await mayChange()) || !current()) return false
      let version: string | null = null
      const permit = Object.assign(() => current(), {
        imageComputer: computer, // Image writes already in flight may finish under the original library id.
        verified: guard
          ? (stamp: string) => {
              version = stamp
            }
          : undefined,
        validate: guard ? mayChange : undefined
      })
      if (!(await files.replace(target, bytes, permit))) throw Error('Not published')
      listed.add(name)
      if (!active() || !(await mayChange()) || !current()) return false
      // The drive can replace the file while the write result is on its way back.
      if (guard && version !== fileVersion(await lstat(target, { bigint: true })))
        throw Error('Destination changed')
      return current() ? { version } : false
    } catch {
      skipped.push({ file: target, reason: 'refused' })
      if (!listed.has(temp)) {
        listed.add(temp)
        try {
          await remove(temp, Infinity)
        } catch {
          /* Retry this one name next pass. */
        }
      }
      return false
    }
  }
  async function bring(
    source: string,
    name: string | null,
    digest: string,
    seen: (version: string | null) => void,
    current?: () => boolean,
    limit = Infinity,
    check?: (bytes: Uint8Array) => boolean
  ) {
    let bytes
    try {
      const info = await lstat(source)
      if (!info.isFile() || info.size > limit) throw Error('Invalid file')
      bytes = await readFile(source)
      if (!name || !matches(bytes, digest) || (check && !check(bytes)))
        throw Error('Invalid content')
    } catch (error) {
      if (name && (error as NodeJS.ErrnoException).code)
        skipped.push({ file: path.join(directory, name), reason: 'refused' })
      else skipped.push({ file: source, reason: 'damaged' })
      return false
    }
    const published = await publish(name, bytes, current)
    if (!published) return false
    seen(published.version)
    try {
      await unlink(source)
      return true
    } catch {
      skipped.push({ file: path.join(directory, name), reason: 'refused' })
      return false
    }
  }
  async function clean(valid: (name: string) => boolean, now: Date) {
    for (const name of listed) {
      if (
        !ignored(name) ||
        attempted.has(name) ||
        !valid(name.slice(2, -('.' + computer + '.tmp').length))
      )
        continue
      try {
        if (!(await remove(name, now.getTime() - 86400000))) return
      } catch {
        skipped.push({ file: path.join(directory, name), reason: 'refused' })
      }
    }
  }
  return { publish, bring, clean }
}
