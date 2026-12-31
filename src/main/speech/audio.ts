import { folderRead } from '../folder-read'
import { part, recordingId, audioName, createDiskFiles } from '../folder'
import type { AudioHost } from './space-service'
import { serveBytes, textResponse, assetMethod } from '../asset-files'

import path from 'node:path'
import { createHash } from 'node:crypto'
import { mkdir, rename, writeFile, readFile, lstat, unlink } from 'node:fs/promises'
import { whenFree } from '../json-file'

export const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export function absent(error: NodeJS.ErrnoException) {
  if (error.code === 'ENOENT') return null
  throw error
}
export async function saveAudio(file: string, bytes: Uint8Array) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = file + '.tmp'
  await unlink(temp).catch(absent)
  try {
    await writeFile(temp, bytes, { flag: 'wx', flush: true })
    await whenFree(() => rename(temp, file))
    if (!(await readFile(file)).equals(bytes)) throw Error('Audio readback failed')
  } finally {
    await unlink(temp).catch(absent)
  }
}
export async function waitingDigest(file: string) {
  const info = await lstat(file).catch(absent)
  if (!info) return null
  if (!info.isFile()) throw Error('Not a recording')
  return digestOf(await readFile(file))
}

type Sound = Buffer | 404 | 422 | 503
async function checked(file: string, digest: string, current = () => true): Promise<Sound> {
  try {
    const info = await lstat(file).catch(absent)
    if (!info) return 404
    if (!current() || !info.isFile()) return 503
    const bytes = await readFile(file)
    return digestOf(bytes) === digest ? bytes : 422
  } catch {
    return 503
  }
}
function worse(first: Sound, second: Sound): Sound {
  if (typeof second !== 'number') return second
  if (typeof first !== 'number') return first
  return Math.max(first, second) as Sound
}
const disk = createDiskFiles()
export function createAudio(deps: AudioHost) {
  async function remote(work: (base: string, current: () => boolean) => Promise<Sound>) {
    return folderRead<Sound>(async (current) => {
      const db = await deps.database
      const root = await deps.root?.()
      if (!db || !root || !current()) return 503
      const marker = JSON.parse(await readFile(path.join(root, part, 'vault.json'), 'utf8'))
      if (marker?.layout !== 1 || marker.library !== db.status.libraryId || !current()) return 503
      const result = await work(path.join(root, part, db.status.libraryId), current)
      if (result === 404) {
        if (!current()) return 503
        const after = JSON.parse(await readFile(path.join(root, part, 'vault.json'), 'utf8'))
        if (after?.layout !== 1 || after.library !== db.status.libraryId) return 503
      }
      return result
    }, 503)
  }
  async function recording(id: string): Promise<Sound> {
    const db = await deps.database
    const info = await db?.call('recording.get', { id })
    const digest = info?.digest
    if (!db || !info || !digest) return 404
    const local = await checked(path.join(deps.speech(db), 'recordings', id + '.wav'), digest)
    if (typeof local !== 'number') return local
    return worse(
      local,
      await remote(async (base, current) => {
        const dir = path.join(base, 'recordings')
        let result = await checked(path.join(dir, info.current), digest, current)
        if (typeof result !== 'number') return result
        for (const kept of [false, true]) {
          if (!current()) return 503
          const folder = kept ? path.join(dir, 'kept') : dir
          try {
            for (const entry of (await disk.names(folder)) ?? []) {
              if (!current()) return 503
              if (
                !entry.file ||
                recordingId(entry.name, kept) !== id ||
                (kept ? 'kept/' : '') + entry.name === info.current
              )
                continue
              result = worse(result, await checked(path.join(folder, entry.name), digest, current))
              if (typeof result !== 'number') return result
            }
          } catch {
            result = 503
          }
        }
        return result
      })
    )
  }
  async function lookup(request: string): Promise<Sound> {
    async function find(directory: string, current = () => true): Promise<Sound> {
      let result: Sound = 404
      try {
        const entries = await disk.names(directory)
        for (const entry of entries ?? []) {
          if (!current()) return 503
          if (!entry.name.startsWith(request + '.')) continue
          const digest = audioName.exec(entry.name)?.[1]
          if (!digest) continue
          const answer = entry.file
            ? await checked(path.join(directory, entry.name), digest, current)
            : 503
          if (typeof answer !== 'number') return answer
          result = worse(result, answer === 404 ? 503 : answer)
        }
        return result
      } catch {
        return 503
      }
    }
    const db = await deps.database
    if (!db) return 503
    const local = await find(path.join(deps.speech(db), 'audio'))
    if (typeof local !== 'number') return local
    return worse(local, await remote((base, current) => find(path.join(base, 'speech'), current)))
  }
  return {
    recording,
    async has(request: string) {
      const found = await lookup(request)
      return typeof found !== 'number' ? true : found === 404 ? false : ('unreadable' as const)
    },
    async put(request: string, bytes: Uint8Array) {
      const db = await deps.database
      if (!db) throw Error('No library')
      await saveAudio(
        path.join(deps.speech(db), 'audio', request + '.' + digestOf(bytes) + '.mp3'),
        bytes
      )
    },
    async serve(request: Request) {
      const file = new URL(request.url).pathname
      const refusal = assetMethod(request)
      if (refusal) return refusal
      const name = file.slice('/recordings/'.length)
      const id = file.startsWith('/recordings/') && recordingId(name)
      try {
        const result =
          id && name === id + '.wav'
            ? await recording(id)
            : /^\/[0-9a-f]{64}\.mp3$/.test(file)
              ? await lookup(file.slice(1, -4))
              : 404
        return typeof result === 'number'
          ? textResponse(result)
          : serveBytes(request, file, result.length, result)
      } catch {
        return textResponse(503)
      }
    }
  }
}
