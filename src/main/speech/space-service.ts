import { libraryRoot } from '../folder/layout'
import path from 'node:path'
import { lstat, readFile, unlink, readdir } from 'node:fs/promises'
import type { DatabaseClient, RecordingInfo } from '../database'
import type { RecordingFile, SpeechSpaceApi } from '../../shared/contracts/speech-space'
import { audioName, recordingId, removalRefused } from '../folder'
import { folderRead } from '../folder-read'
import { entryOf } from '../cloud-entry'
import { absent, digestOf } from './audio'

export interface AudioHost {
  database: Promise<DatabaseClient | null>
  speech: (db: DatabaseClient) => string
  former?: () => Promise<import('../folder/places').FormerPlaces>
  root?: () => Promise<string | null>
  mayWrite?: () => Promise<string | null>
  requestPass?: () => void
  isClosing?: () => boolean
}
type Sizes = Map<string, number>
async function sizes(
  directory: string,
  accept: (name: string) => boolean,
  current = () => true,
  measure = true
) {
  const result: Sizes = new Map()
  try {
    const info = await lstat(directory).catch(absent)
    if (!info) return result
    if (!info.isDirectory() || !current()) return null
    const entries = await readdir(directory, { withFileTypes: true })
    for (const e of entries) {
      if (!current()) return null
      if (accept(e.name) && (await entryOf(directory, e)).isFile())
        result.set(e.name, measure ? (await lstat(path.join(directory, e.name))).size : 0)
    }
    return result
  } catch {
    return null
  }
}
function total(files: Sizes | null) {
  if (!files) return null
  let bytes = 0
  for (const size of files.values()) bytes += size
  return { count: files.size, bytes }
}
function state(info: RecordingInfo, waiting: boolean, plain: Sizes | null, kept: Sizes | null) {
  // Keep the playback address until a complete listing proves absence.
  const available =
    waiting ||
    (info.removed === 'missing' && (!plain || !kept)) ||
    [...(plain?.keys() ?? []), ...(kept?.keys() ?? [])].some((name) =>
      name.startsWith(info.id + '.')
    )
  return {
    recordingState: available ? ('available' as const) : info.removed,
    keep: !info.kept
      ? ('no' as const)
      : info.verified && kept?.has(path.posix.basename(info.current))
        ? ('yes' as const)
        : ('copying' as const),
    keepChange: info.change
  }
}
export function createSpeechSpace(deps: AudioHost) {
  const local = (db: DatabaseClient) => path.join(deps.speech(db), 'recordings')
  const get = (db: DatabaseClient, id: string) => db.call('recording.get', { id })
  async function catalog(db: DatabaseClient, all: boolean) {
    return folderRead(async (current) => {
      const root = await deps.root?.()
      if (!root || !current()) return null
      const base = libraryRoot(root)
      if (!(await lstat(root)).isDirectory() || !current()) return null
      const directory = path.join(base, 'recordings')
      const plain = await sizes(directory, (n) => !!recordingId(n), current, all)
      const kept = current()
        ? await sizes(path.join(directory, 'kept'), (n) => !!recordingId(n, true), current, all)
        : null
      const audio =
        all && current()
          ? await sizes(path.join(base, 'read-aloud'), (n) => audioName.test(n), current)
          : null
      return { plain, kept, audio }
    }, null)
  }
  // Concurrent rows of a practice history share the same directory listing.
  let listing: ReturnType<typeof catalog> | undefined
  async function view(id: string) {
    const db = await deps.database
    const info = db && (await get(db, id))
    if (!db || !info?.digest)
      return { recordingState: 'missing', keep: 'no', keepChange: null } as const
    const waiting =
      (await lstat(path.join(local(db), id + '.wav')).catch(absent))?.isFile() ?? false
    if (waiting && !info.verified) return state(info, true, null, null)
    listing ??= catalog(db, false).finally(() => {
      listing = undefined
    })
    const files = await listing
    return state(info, waiting, files?.plain ?? null, files?.kept ?? null)
  }
  const failed = { ok: false, code: 'failed' } as const
  const space: SpeechSpaceApi = {
    async list(after) {
      try {
        const db = await deps.database
        if (!db) return failed
        const ids = await db.call('recording.ids', null)
        const start = after ? ids.indexOf(after) + 1 : 0
        if (after && !start) return failed
        const known = new Set(ids.map((id) => id + '.wav'))
        const wav = await sizes(local(db), (n) => known.has(n))
        const mp3 = await sizes(path.join(deps.speech(db), 'audio'), (n) => audioName.test(n))
        const remote = await catalog(db, true)
        const plain = remote?.plain ?? null
        const kept = remote?.kept ?? null
        const files: RecordingFile[] = []
        for (const id of ids.slice(start, start + 50)) {
          const info = await get(db, id)
          if (!info?.digest) continue
          const waiting = !!wav?.has(id + '.wav')
          const bytes =
            wav?.get(id + '.wav') ??
            (info.kept ? kept : plain)?.get(path.posix.basename(info.current)) ??
            [...(plain ?? []), ...(kept ?? [])].find(([name]) => name.startsWith(id + '.'))?.[1] ??
            null
          files.push({
            id,
            text: info.text,
            status: info.status,
            createdAt: info.createdAt,
            digest: info.digest,
            waiting,
            bytes,
            ...state(info, waiting, plain, kept)
          })
        }
        return {
          ok: true,
          value: {
            files,
            next: ids.length > start + 50 ? ids[start + 49] : null,
            recordings: total(plain),
            kept: total(kept),
            audio: total(remote?.audio ?? null),
            waiting: total(wav && mp3 ? new Map([...wav, ...mp3]) : null)
          }
        }
      } catch {
        return failed
      }
    },
    async keep(id, kept, change) {
      try {
        const db = await deps.database
        if (!db) return failed
        const result = await db.call('recording.keep', { id, kept, change })
        if (result.kind === 'rejected') return { ok: false, code: result.reason }
        deps.requestPass?.()
        return { ok: true }
      } catch {
        return failed
      }
    },
    async remove(id, confirmation) {
      try {
        const db = await deps.database
        if (!db) return failed
        const info = await db.call('recording.deletion', { id, confirmation })
        if (!info) return failed
        if (typeof info === 'string') return { ok: false, code: info }
        const waits = async () => !!(await lstat(path.join(local(db), id + '.wav')).catch(absent))
        if (await waits()) return { ok: false, code: 'waiting' }
        const root = await deps.mayWrite?.()
        if (!root) return failed
        const directory = path.join(libraryRoot(root), 'recordings')
        const plain = await sizes(directory, (name) => recordingId(name) === id, undefined, false)
        if (!plain) return failed
        let removed = false
        for (const name of info.known) {
          if (recordingId(name) !== id) return failed
          const file = path.join(directory, name)
          const entry = await lstat(file).catch(absent)
          if (!entry) continue
          if (!entry.isFile() || !plain.has(name)) return failed
          const protectedFiles = await sizes(
            path.join(directory, 'kept'),
            (n) => recordingId(n, true) === id
          )
          if (!protectedFiles || protectedFiles.size) return { ok: false, code: 'kept' }
          if (digestOf(await readFile(file)) !== confirmation.digest) return failed
          if (await waits()) return { ok: false, code: 'waiting' }
          if ((await deps.mayWrite?.()) !== root) return failed
          if (deps.isClosing?.()) return failed
          const latest = await db.call('recording.deletion', { id, name, confirmation })
          if (typeof latest === 'string') return { ok: false, code: latest }
          if (!latest) return failed
          try {
            if (deps.isClosing?.()) throw Error('Closing')
            await unlink(file)
          } catch (error) {
            if (await removalRefused(file, error))
              await db.call('recording.deletion', { id, name, cancel: true })
            return failed
          }
          removed = true
        }
        return removed ? { ok: true } : failed
      } catch {
        return failed
      }
    }
  }
  return { space, view }
}
