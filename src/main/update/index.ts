import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { lstat, mkdir, read, readdir, readdirSync, rename, useFile, writeFile } from './disk'
import { Failure } from './failure'
import { deleteFolder, flushFolder, isHigher, programOf, versionOf } from './folders'
import { createReleases } from './releases'
import { unpackWithTar } from './tar'

export { liesIn, programOf } from './folders'
export { mayAsk } from './releases'
export { unpackWithTar } from './tar'

// Finding, fetching and unpacking a new version, and deleting old ones
// (docs/architecture/release.md). Nothing of Electron: the program hands it in.
export interface UpdateParts {
  program: string // the folder with Update.exe, the starter and app-<version>
  executable: string // name of the program's file inside app-<version>
  version: string // the running one
  feed: string // address of the releases, without a slash at the end
  name: string // of the package: <name>-<version>.zip
  ask(address: string, signal: AbortSignal): Promise<Reply> // one request; follows no redirection
  unpack?(archive: string, folder: string, signal: AbortSignal): Promise<void> // unpackWithTar when left out
  step?(step: UpdateStep): Promise<void> // for tests: awaited; a rejection is a failure there
  silence?: number // milliseconds without a byte after which a request has failed; 30 000
}
export interface Reply {
  status: number
  location: string | null
  body: AsyncIterable<Uint8Array>
}
export type UpdateStep =
  | 'before-fetch' // the list is accepted, the folder of this look is there
  | 'fetched' // the package is written and not compared yet
  | 'compared' // directly before the unpacking
  | 'unpacked' // whole, and nothing is flushed yet
  | 'flushing' // after the first file
  | 'flushed' // directly before the renaming
  | 'renamed'
export type LookAnswer =
  | { kind: 'current' } // nothing higher
  | { kind: 'ready'; version: string } // unpacked now or before
  | { kind: 'failed'; reason: 'not-installed' | 'no-answer' | 'not-ours' | 'damaged' | 'disk' }
export interface Updater {
  look(): Promise<LookAnswer> // never rejects; calls that come together share one
  ready(): string | null // the highest version unpacked that is higher than the running one
  watch(listener: () => void): () => void // after ready() has changed
  cleanUp(): Promise<void> // never rejects, and never beside a look
  stop(): void // ends requests and tar.exe; waits for nothing
}

// Of the bytes that lie on the disk.
function digestOf(file: string, ended: AbortSignal) {
  return useFile(file, 'r', ended, async (opened) => {
    const hash = createHash('sha512')
    const buffer = Buffer.alloc(256 * 1024)
    let size = 0
    for (;;) {
      ended.throwIfAborted()
      const { bytesRead } = await read(opened, buffer, 0, buffer.length, null)
      if (!bytesRead) return { size, sha512: hash.digest('hex') }
      hash.update(buffer.subarray(0, bytesRead))
      size += bytesRead
    }
  })
}

export function createUpdater(parts: UpdateParts): Updater {
  const { program, executable } = parts
  const stopping = new AbortController()
  const ended = stopping.signal
  const releases = createReleases(parts, ended)
  const listeners = new Set<() => void>()
  let unpacked: string | null = null
  let looking: Promise<LookAnswer> | undefined
  let last: Promise<unknown> = Promise.resolve()

  const installed = () => programOf(path.join(program, 'app-' + parts.version, executable)) !== null
  function highest(): string | null {
    let found: string | null = null
    try {
      if (!installed()) return null
      for (const entry of readdirSync(program, { withFileTypes: true })) {
        const version = entry.isDirectory() ? versionOf(entry.name) : null
        if (version && isHigher(version, found ?? parts.version)) found = version
      }
    } catch (error) {
      console.error('The folder of the program cannot be read', error)
    }
    return found
  }
  function refresh() {
    const now = highest()
    if (now === unpacked) return
    unpacked = now
    for (const listener of [...listeners])
      try {
        listener()
      } catch (error) {
        console.error('Telling of an update has failed', error)
      }
  }
  // Looks and cleaning up, one after another.
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work)
    last = result.catch(() => undefined)
    return result
  }
  async function step(at: UpdateStep) {
    await parts.step?.(at)
    ended.throwIfAborted()
  }

  async function fetchPackage(version: string, size: number, archive: string) {
    const { pieces, end } = await releases.package(version)
    try {
      await useFile(archive, 'wx', ended, async (opened) => {
        let length = 0
        for await (const piece of pieces()) {
          length += piece.length
          if (length > size) throw new Failure('damaged')
          await writeFile(opened, piece)
        }
      })
    } finally {
      end()
    }
  }
  // Ended at any moment before the renaming, the starter does not see anything of it.
  async function publish(
    version: string,
    wanted: { size: number; sha512: string },
    folder: string
  ) {
    await mkdir(folder)
    await step('before-fetch')
    const archive = path.join(folder, 'package.zip')
    await fetchPackage(version, wanted.size, archive)
    await step('fetched')
    const written = await digestOf(archive, ended)
    if (written.size !== wanted.size || written.sha512 !== wanted.sha512)
      throw new Failure('damaged')
    const whole = path.join(folder, 'program')
    await mkdir(whole)
    await step('compared')
    await (parts.unpack ?? unpackWithTar)(archive, whole, ended)
    ended.throwIfAborted()
    const started = await lstat(path.join(whole, executable)).catch(() => null)
    if (!started?.isFile()) throw new Failure('damaged')
    await step('unpacked')
    let first = true
    await flushFolder(whole, ended, async () => {
      if (!first) return
      first = false
      await step('flushing')
    })
    await step('flushed')
    const target = path.join(program, 'app-' + version)
    // Whatever has the name already is not replaced.
    const taken = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (taken) throw new Failure('disk')
    await rename(whole, target)
    refresh()
    await step('renamed')
  }
  async function lookOnce(): Promise<LookAnswer> {
    if (!installed()) return { kind: 'failed', reason: 'not-installed' }
    const update = path.join(program, 'update')
    let folder: string | undefined
    try {
      const version = await releases.newest()
      refresh()
      if (unpacked && !isHigher(version, unpacked)) return { kind: 'ready', version: unpacked }
      if (!isHigher(version, parts.version)) return { kind: 'current' }
      const wanted = await releases.list(version)
      await mkdir(update).catch(() => undefined) // it is there already, or the next line says so
      if (!(await lstat(update)).isDirectory()) throw new Failure('disk')
      folder = path.join(update, randomUUID())
      await publish(version, wanted, folder)
      return { kind: 'ready', version }
    } catch (error) {
      if (ended.aborted) return { kind: 'failed', reason: 'no-answer' }
      if (error instanceof Failure) return { kind: 'failed', reason: error.reason }
      console.error('The update could not be written', error)
      return { kind: 'failed', reason: 'disk' }
    } finally {
      if (folder) await deleteFolder(folder, ended)
    }
  }
  async function cleanOnce() {
    if (ended.aborted || !installed()) return
    for (const name of await readdir(program)) {
      const version = versionOf(name)
      if (name === 'update' || (version && isHigher(parts.version, version)))
        await deleteFolder(path.join(program, name), ended)
    }
  }

  unpacked = highest()
  return {
    look() {
      looking ??= inTurn(lookOnce).finally(() => {
        looking = undefined
      })
      return looking
    },
    ready: () => unpacked,
    watch(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    cleanUp: () =>
      inTurn(cleanOnce).catch((error) => {
        if (!ended.aborted) console.error('Cleaning up old versions has failed', error)
      }),
    stop: () => stopping.abort()
  }
}
