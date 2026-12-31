import type { BigIntStats } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import {
  copyFile,
  constants,
  open,
  readFile,
  readdir,
  lstat,
  mkdir,
  rename,
  link,
  unlink
} from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { entryOf } from '../cloud-entry'
export function fileVersion(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}
type ReplaceGuard = ((actual: Uint8Array | null) => boolean) & {
  verified?: (version: string) => void
  imageComputer?: string
  validate?: () => Promise<boolean>
}
export interface FolderFiles {
  names(directory: string): Promise<readonly { name: string; file: boolean }[] | null>
  list(directory: string): Promise<readonly FileEntry[] | null>
  read(file: string): Promise<Uint8Array>
  append(file: string, bytes: Uint8Array, inspect: (actual: Uint8Array) => boolean): Promise<number>
  writeNew(file: string, bytes: Uint8Array): Promise<void>
  replace(file: string, bytes: Uint8Array, may: ReplaceGuard): Promise<boolean>
  remove(
    file: string,
    proof:
      | {
          expected: Uint8Array
          required: readonly { file: string; bytes: Uint8Array }[]
          validate?: () => Promise<boolean>
          stillCurrent: () => boolean
        }
      | { temporaryBefore: number; stillActive?: () => boolean }
  ): Promise<void>
}
export interface FileEntry {
  name: string
  directory: boolean
  size: number
  modified: number
}
export type DiskStep =
  | 'temporary-written'
  | 'flushed'
  | 'renamed'
  | 'appended'
  | 'append-flushed'
  | 'copied'
  | 'destination-flushed'
  | 'verified'
export const ignored = (name: string) =>
  /^\.~.+\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/.test(name)
function missing(error: NodeJS.ErrnoException) {
  if (error.code === 'ENOENT') return null
  throw error
}
// `appended` hears of each flushed append, with the number of the file in the file system.
export function createDiskFiles(
  step?: (step: DiskStep, file: string) => void,
  appended?: (file: string, id: bigint) => Promise<void>
): FolderFiles {
  async function verify(
    file: string,
    handle: Awaited<ReturnType<typeof open>>,
    expected: Uint8Array
  ) {
    const actual = Buffer.alloc(expected.length)
    let offset = 0
    while (offset < actual.length) {
      const { bytesRead } = await handle.read(actual, offset, actual.length - offset, offset)
      if (!bytesRead) throw Error('Short read')
      offset += bytesRead
    }
    const here = await handle.stat({ bigint: true })
    const named = await lstat(file, { bigint: true })
    if (
      !actual.equals(expected) ||
      here.size !== BigInt(expected.length) ||
      !here.ino ||
      here.ino !== named.ino ||
      here.dev !== named.dev ||
      !named.isFile()
    )
      throw Error('Destination changed')
    step?.('verified', file)
    return fileVersion(here)
  }
  async function write(file: string, bytes: Uint8Array, may?: ReplaceGuard) {
    const dir = path.dirname(file)
    await mkdir(dir, { recursive: true })
    const owner = may?.imageComputer
    const temp = path.join(dir, '.~' + path.basename(file) + '.' + (owner ?? randomUUID()) + '.tmp')
    async function stage() {
      const handle = await open(temp, 'wx')
      try {
        await handle.writeFile(bytes)
        step?.('temporary-written', file)
        await handle.sync()
        step?.('flushed', file)
      } finally {
        await handle.close()
      }
    }
    // Images and audio have a content digest. A whole destination needs no temporary,
    // but it must pass exactly the same flush and readback as a new file.
    if (!owner) await stage()
    if (may) {
      const destination = async () => {
        if (owner) {
          const info = await lstat(file).catch(missing)
          if (!info) return null
          if (!info.isFile()) throw Error('Not a plain file')
        }
        return readFile(file).catch(missing)
      }
      const actual = await destination()
      if (!may(actual)) {
        if (!owner) await unlink(temp)
        return false
      }
      if (!actual?.equals(bytes)) {
        if (owner) {
          await stage()
          if (may.validate && !(await may.validate())) return false
          if (!may(await destination())) return false
        }
        await rename(temp, file)
        step?.('renamed', file)
      } else if (!owner) await unlink(temp)
    } else {
      let copied = false
      try {
        await link(temp, file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
        await copyFile(temp, file, constants.COPYFILE_EXCL)
        copied = true
      }
      step?.(copied ? 'copied' : 'renamed', file)
      await unlink(temp)
    }
    const target = await open(file, 'r+')
    try {
      await target.sync()
      step?.('destination-flushed', file)
      const version = await verify(file, target, bytes)
      may?.verified?.(version)
    } finally {
      await target.close()
    }
    return true
  }
  return {
    async names(directory) {
      const info = await lstat(directory).catch(missing)
      if (!info) return null
      if (!info.isDirectory()) throw Error('Not a directory')
      const entries = await readdir(directory, { withFileTypes: true })
      return Promise.all(
        entries.map(async (entry) => {
          const found = await entryOf(directory, entry).catch(missing)
          // One that has just gone is listed, like any other that goes after the listing.
          return { name: entry.name, file: found?.isFile() ?? true }
        })
      )
    },
    async list(directory) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        }
      )
      if (!entries) return null
      const result: FileEntry[] = []
      for (const entry of entries) {
        const found = await entryOf(directory, entry).catch(missing)
        if (found?.isSymbolicLink()) {
          if (entry.name === 'vault.json' || entry.name === part) throw Error('Unexpected link')
          continue
        }
        if (found?.isDirectory()) {
          result.push({ name: entry.name, directory: true, size: 0, modified: 0 })
          continue
        }
        const info = await lstat(path.join(directory, entry.name)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          }
        )
        if (!info) {
          result.push({ name: entry.name, directory: false, size: -1, modified: -1 })
          continue
        }
        result.push({
          name: entry.name,
          directory: false,
          size: info.size,
          modified: info.mtimeMs
        })
      }
      return result
    },
    read: (file) => readFile(file),
    async append(file, bytes, inspect) {
      await mkdir(path.dirname(file), { recursive: true })
      const handle = await open(file, 'a+')
      try {
        // A failed sync can leave whole lines visible. Check and flush the same handle.
        const content = await handle.readFile()
        if (!inspect(content)) throw Error('Stale batch')
        // Latin-1 maps bytes one to one, even in a damaged UTF-8 line.
        const whole = new Set(content.toString('latin1').split('\n'))
        const batch = Buffer.from(bytes).toString('latin1').split('\n')
        const missing = batch.filter((line) => line && !whole.has(line))
        const finish = content.length && content.at(-1) !== 10 ? '\n' : ''
        const addition = Buffer.from(
          finish + missing.join('\n') + (missing.length && batch.at(-1) === '' ? '\n' : ''),
          'latin1'
        )
        if (addition.length) await handle.writeFile(addition)
        step?.('appended', file)
        await handle.sync()
        step?.('append-flushed', file)
        await appended?.(file, (await handle.stat({ bigint: true })).ino)
        const expected = Buffer.concat([content, addition])
        await verify(file, handle, expected)
        return expected.length
      } finally {
        await handle.close()
      }
    },
    writeNew: async (file, bytes) => {
      await write(file, bytes)
    },
    replace: write,
    async remove(file, proof) {
      if ('temporaryBefore' in proof) {
        const info = await lstat(file).catch(missing)
        if (
          proof.stillActive?.() === false ||
          !info?.isFile() ||
          !ignored(path.basename(file)) ||
          info.mtimeMs >= proof.temporaryBefore
        )
          return
      } else {
        if (proof.validate && !(await lstat(file)).isFile()) throw Error('Not a plain file')
        if (
          (!proof.validate || proof.required.length) &&
          !(await readFile(file)).equals(proof.expected)
        )
          throw Error('Changed note')

        const logs = new Map<string, Set<string>>()
        for (const line of proof.required) {
          let lines = logs.get(line.file)
          if (!lines) {
            lines = new Set((await readFile(line.file)).toString('latin1').split('\n'))
            logs.set(line.file, lines)
          }
          if (!lines.has(Buffer.from(line.bytes).toString('latin1')))
            throw Error('Missing deletion evidence')
        }
        if (
          !(await readFile(file)).equals(proof.expected) ||
          (proof.validate && !(await proof.validate())) ||
          !proof.stillCurrent()
        )
          throw Error('Stale proof')
      }
      await unlink(file)
    }
  }
}
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const part = 'Lingo Craft'
export type VaultState =
  | { kind: 'ours' | 'none' | 'arriving' | 'missing' | 'unreadable' }
  | { kind: 'newer'; libraryId?: string }
  | { kind: 'other'; libraryId: string }
export async function inspectVault(
  files: FolderFiles,
  root: string,
  libraryId: string
): Promise<VaultState> {
  try {
    if (!(await files.list(root))) return { kind: 'missing' }
    const base = path.join(root, part)
    const entries = await files.list(base)
    if (!entries || entries.every((e) => ignored(e.name))) return { kind: 'none' }
    if (entries.some((e) => e.name === 'vault.json')) {
      const bytes = await files.read(path.join(base, 'vault.json'))
      if (!isUtf8(bytes)) return { kind: 'arriving' }
      try {
        const vault = JSON.parse(Buffer.from(bytes).toString())
        if (vault?.layout > 1)
          return typeof vault.library === 'string' && uuid.test(vault.library)
            ? { kind: 'newer', libraryId: vault.library }
            : { kind: 'newer' }
        if (vault?.layout === 1 && typeof vault.library === 'string' && vault.library)
          return vault.library === libraryId
            ? { kind: 'ours' }
            : { kind: 'other', libraryId: vault.library }
      } catch {
        return { kind: 'arriving' }
      }
    }
    return { kind: 'arriving' }
  } catch {
    return { kind: 'unreadable' }
  }
}
export async function marker(files: FolderFiles, root: string, library: string, restore: boolean) {
  const state = await inspectVault(files, root, library)
  if (restore && state.kind === 'arriving') {
    try {
      if (
        (await files.list(path.join(root, part)))?.some(
          (entry) =>
            entry.name === 'vault.json' ||
            (entry.directory && uuid.test(entry.name) && entry.name !== library)
        )
      )
        return false
    } catch {
      return false
    }
  }
  if (state.kind !== 'none' && !(restore && state.kind === 'arriving')) return false
  const file = path.join(root, part, 'vault.json')
  const bytes = Buffer.from(JSON.stringify({ layout: 1, library }))
  try {
    await files.writeNew(file, bytes)
    return (await inspectVault(files, root, library)).kind === 'ours'
  } catch {
    return false
  }
}
export const startVault = (files: FolderFiles, root: string, library: string) =>
  marker(files, root, library, false)
