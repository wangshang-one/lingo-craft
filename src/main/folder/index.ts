import { createAudioPass } from './audio'
export { recordingId, audioName, removalRefused } from './audio'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { setImmediate as yieldThread } from 'node:timers/promises'
import type { FolderStore, Changes, Item, Stored } from '../database'
import {
  type FolderFiles,
  type FileEntry,
  type VaultState,
  inspectVault,
  part,
  marker,
  ignored,
  uuid
} from './disk'
import { decode, validTime, signed, same, covers, type Line, type NoteFile } from './forms'
import { createImagePass } from './images'
import { deletionCounts } from './settle'
export {
  createDiskFiles,
  inspectVault,
  startVault,
  type FolderFiles,
  type FileEntry,
  type VaultState,
  type DiskStep
} from './disk'

const fingerprint = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export type Skip = {
  file: string
  line?: number
  reason: 'unopened' | 'newer' | 'damaged' | 'refused'
}
export interface PassReport {
  state: VaultState['kind']
  waiting: number
  notes: readonly string[]
  other: boolean
  copies: readonly { noteId: string; copyId: string }[]
  skipped: readonly Skip[]
}
export interface Folder {
  waitingFiles(): Promise<number | null>
  pass(options?: { full?: boolean }): Promise<PassReport>
  putVaultBack(): Promise<boolean>
}
interface Options {
  speech?: string
  images?: string
  active?: () => boolean
  files: FolderFiles
  root: string
  store: FolderStore
  now: () => Date
}
interface ReadFile {
  fingerprint?: string
  lines?: number
  size: number
  modified: number
  items: Item[]
  skipped: Skip[]
}
type Cache = Map<string, ReadFile>
const TEXT = 'note-file'
const DELETE = 'note-deletion'

const appendTo = <T>(groups: Map<string, T[]>, key: string, item: T) => {
  let group = groups.get(key)
  if (!group) groups.set(key, (group = []))
  group.push(item)
}
const safe = (id: string) => /^[a-zA-Z0-9_-]+$/.test(id) && id.length <= 200
function* parseBatches(
  store: FolderStore,
  file: string,
  bytes: Uint8Array,
  text: boolean,
  skipped: Skip[],
  changes: Changes,
  info: ReadFile = { size: bytes.length, modified: 0, items: [], skipped },
  known?: Set<string>,
  lineOffset = 0
) {
  let last = ''
  const seen = (time: string) => {
    if (validTime(time) && time > last) last = time
  }
  const batch: { item: Item; raw: string; source: string; newer: boolean; text: boolean }[] = []
  function checkpoint() {
    if (last || batch.length) store.intake(batch, last, changes)
    batch.length = 0
    last = ''
  }
  const input = Buffer.from(bytes)
  let start = 0
  for (let i = 0; start <= input.length; i++) {
    // Never hand a decoded timestamp to the event loop before committing it.
    if (i && i % 32 === 0) {
      checkpoint()
      yield
    }
    const newline = text ? -1 : input.indexOf(10, start)
    const line = input.subarray(start, newline < 0 ? input.length : newline)
    start += line.length + 1
    if (!text && (line.length || newline >= 0)) info.lines = i + 1
    if (!text && !line.length) continue
    const rawItem = line.toString('utf8')
    const value = isUtf8(line) ? decode(rawItem) : undefined
    if (value) {
      seen(text ? value.savedAt : value.time)
      if (text) seen(value.createdAt)
      else {
        seen(value.data?.savedAt)
        seen(value.data?.createdAt)
      }
    }
    let reason: Skip['reason'] | null = 'damaged'
    if (
      value &&
      typeof value.id === 'string' &&
      value.id.length &&
      (!text || value.id === path.basename(path.dirname(file))) &&
      typeof value.format === 'number' &&
      typeof value.v === 'number' &&
      (text
        ? safe(value.id) && ('counts' in value || value.v > 1 || value.format > 1)
        : typeof value.kind === 'string' && value.kind !== TEXT && !('counts' in value))
    ) {
      reason = store.validate(value, text)
      if (!reason) info.items.push(value)
    }
    if (reason !== 'damaged' && !known?.has(rawItem))
      batch.push({ item: value, raw: rawItem, source: file, newer: reason === 'newer', text })
    if (reason) {
      info.skipped.push({ file, ...(text ? {} : { line: lineOffset + i + 1 }), reason })
    }
  }
  checkpoint()
  return info.items
}
// An open file guard must inspect the actual bytes synchronously.
function parseInput(...args: Parameters<typeof parseBatches>) {
  const batches = parseBatches(...args)
  let batch = batches.next()
  while (!batch.done) batch = batches.next()
  return batch.value
}
async function readFolder(
  { files, root, store, now }: Options,
  previous: Cache,
  full: boolean,
  skipped: Skip[],
  changes: Changes
) {
  const base = path.join(root, part, store.library)
  const cache: Cache = new Map()
  const stale: string[] = []
  let changed = full
  function unopened(file: string) {
    skipped.push({ file, reason: 'unopened' })
  }
  async function scan(file: string, entry: FileEntry, text: boolean) {
    const known = previous.get(file)
    if (!full && known && known.size === entry.size && known.modified === entry.modified) {
      cache.set(file, known)
      return
    }
    let bytes
    try {
      bytes = await files.read(file)
    } catch {
      previous.delete(file)
      unopened(file)
      return
    }
    changed = true
    previous.delete(file)
    const info: ReadFile = {
      ...(!text ? { fingerprint: fingerprint(bytes) } : {}),
      size: entry.size,
      modified: entry.modified,
      items: [],
      skipped: []
    }
    cache.set(file, info)
    const batches = parseBatches(store, file, bytes, text, info.skipped, changes, info)
    while (!batches.next().done) await yieldThread()
  }
  async function walk(dir: string, area: string) {
    let entries
    try {
      entries = await files.list(dir)
    } catch {
      unopened(dir)
      return
    }
    for (const entry of entries ?? []) {
      const file = path.join(dir, entry.name)
      if (entry.size < 0) unopened(file)
      else if (ignored(entry.name)) {
        if (!entry.directory && now().getTime() - entry.modified > 86400000) stale.push(file)
      } else if (entry.directory) {
        if (!area && ['notes', 'records'].includes(entry.name)) await walk(file, entry.name)
        else if (area === 'records' || area === 'notes')
          await walk(file, area === 'notes' ? 'text' : area)
      } else if (area === 'records' && entry.name.endsWith('.jsonl')) await scan(file, entry, false)
      else if (area === 'text' && entry.name.endsWith('.json')) await scan(file, entry, true)
    }
  }
  await walk(base, '')
  for (const info of cache.values()) skipped.push(...info.skipped)
  const complete = !skipped.some((s) => s.reason === 'unopened')
  return { cache, complete, changed: changed || cache.size !== previous.size, stale }
}

export function createFolder(options: Options): Folder {
  const { files, root, store, now } = options
  if (!uuid.test(store.library)) throw Error('Invalid library')
  const library = store.library
  const base = path.join(root, part, library)
  const images = createImagePass(options, base)
  const audio = createAudioPass(options, base)
  let cache: Cache = new Map()
  let date = ''
  let retry = false

  let incomplete = false
  let tail = Promise.resolve()
  async function pass(full: boolean): Promise<PassReport> {
    let state = (await inspectVault(files, root, library)).kind
    const changes: Changes = { notes: new Set(), copies: [], other: false }
    const skipped: Skip[] = []
    const report = (): PassReport => ({
      state,
      waiting: store.waiting(),
      notes: [...changes.notes],
      copies: changes.copies,
      other: changes.other,
      skipped
    })
    if (state !== 'ours') {
      cache.clear()
      date = ''
      return report()
    }
    async function mayChange() {
      state = (await inspectVault(files, root, library)).kind
      return state === 'ours'
    }
    store.bind(root)
    const day = now().toISOString().slice(0, 10)
    if (full || day !== date) cache.clear()

    const scan = await readFolder(options, cache, full || day !== date, skipped, changes)
    const { complete, stale } = scan
    const disk = scan.cache
    const deferred = store.resume(changes)
    if (
      !scan.changed &&
      !store.waiting() &&
      !retry &&
      !deferred.length &&
      !stale.length &&
      complete &&
      !incomplete
    ) {
      await images.pass(skipped, mayChange)
      if (state === 'ours') await audio.pass(skipped, mayChange, complete)
      return report()
    }
    incomplete = !complete
    retry = true
    const texts = new Map<string, NoteFile[]>()
    const parents = new Map<string, string[]>()
    const proof = new Map<string, string>()
    const present = new Set<string>()
    const names = new Map<string, string>()
    const logs = new Map<string, Line[]>()
    const damagedNames = new Set(
      [...disk]
        .filter(([, entry]) => entry.skipped.some((skip) => skip.reason === 'damaged'))
        .map(([file]) => file)
    )
    const changedPaths = new Set<string>()
    const failed = new Set<string>()
    const observed = new Set<string>()
    const remember = (item: Item, file: string) => {
      const raw = signed(item)
      present.add(raw)
      if ('counts' in item) {
        appendTo(texts, item.id, item)
        if (item.from) appendTo(parents, item.from, item.id)
        names.set(raw, file)
        observed.add(raw)
      } else if (item.kind === DELETE) {
        proof.set(raw, file)
        if (item.data.from) appendTo(parents, String(item.data.from), item.id)
      }
    }
    let indexed = 0
    for (const [file, info] of disk)
      for (const item of info.items) {
        remember(item, file)
        if (++indexed % 512 === 0) await yieldThread()
      }
    // Finish every child before using its branch as evidence for a parent.
    const groups = new Set(texts.keys())
    for (const { id, parent } of deferred) {
      groups.add(String(id))
      if (parent) appendTo(parents, String(parent), String(id))
    }
    for (const id of parents.keys()) groups.add(id)
    const done = new Set<string>()
    function settleGroup(id: string) {
      if (done.has(id)) return
      done.add(id)
      for (const child of parents.get(id) ?? []) settleGroup(child)
      const damage = store.settle(id, texts.get(id) ?? [], changes)
      for (const item of damage ?? []) {
        const file = names.get(signed(item))
        if (file) skipped.push({ file, reason: 'damaged' })
      }
    }
    for (const id of groups) {
      settleGroup(id)
      if (done.size % 16 === 0) await yieldThread()
    }
    function refused(file: string) {
      failed.add(file)
      skipped.push({ file, reason: 'unopened' })
    }
    const unavailable = (file: string) =>
      failed.has(file) ||
      skipped.some(
        (s) => s.reason === 'unopened' && (file === s.file || file.startsWith(s.file + path.sep))
      )
    function invalidate(file: string) {
      cache.delete(file)
      disk.delete(file)
      changedPaths.add(file)
    }
    const computer = store.computer()
    const logPath = (line: Line) =>
      path.join(base, 'records', computer, line.time.slice(0, 7) + '.jsonl')
    // The disk can reject a path. A transaction failure inside its guard ends the pass.
    class GuardFailure {
      constructor(readonly error: unknown) {}
    }
    function guard<T extends unknown[]>(check: (...args: T) => boolean) {
      return (...args: T) => {
        try {
          return check(...args)
        } catch (error) {
          throw new GuardFailure(error)
        }
      }
    }
    // Several pages can append to the same monthly log during one pass.
    // Keep only the digest and length of the input actually read. Never
    // synthesize the result of an append, nor carry this proof to another pass.
    const readLogs = new Map<string, { size: number; fingerprint: string; lines: number }>()
    async function writeLines(file: string, lines: Line[]) {
      if (unavailable(file) || !store.active(lines)) return
      if (!(await mayChange())) return
      const scanned = disk.get(file)
      if (scanned?.fingerprint && !scanned.skipped.length)
        readLogs.set(file, {
          size: scanned.size,
          fingerprint: scanned.fingerprint,
          lines: scanned.lines ?? 0
        })
      invalidate(file)
      const bytes = Buffer.from(lines.map(signed).join('\n') + '\n')
      try {
        await files.append(
          file,
          bytes,
          guard((actual) => {
            const read = readLogs.get(file)
            const size = read?.size ?? 0
            const match =
              read &&
              size <= actual.length &&
              (actual.length === size || actual[size - 1] === 10 || actual[size] === 10) &&
              read.fingerprint === fingerprint(actual.subarray(0, size))
            if (match && actual.length === size) return store.active(lines)
            // A different input is taken in whole. Under the open handle
            // every byte not proved identical is inspected synchronously.
            const presentBefore = match
              ? present
              : new Set(scanned?.items.filter((item) => keyKind(item) === 'note').map(signed))
            const found = parseInput(
              store,
              file,
              match
                ? actual.subarray(size + (actual[size - 1] !== 10 && actual[size] === 10 ? 1 : 0))
                : actual,
              false,
              skipped,
              changes,
              undefined,
              present,
              match ? read.lines : 0
            )
            if (!match) for (const [raw, source] of proof) if (source === file) proof.delete(raw)
            const changedNote = found.some(
              (item) =>
                keyKind(item) === 'note' &&
                lines.some((l) => l.id === item.id) &&
                !presentBefore.has(signed(item))
            )
            for (const line of found) remember(line, file)
            return !changedNote && store.active(lines)
          })
        )
      } catch (error) {
        if (error instanceof GuardFailure) throw error.error
        refused(file)
        return
      } finally {
        invalidate(file)
      }
      store.written(lines)
      for (const line of lines) remember(line, file)
    }

    async function writeText(item: NoteFile) {
      const raw = signed(item)
      const exact = names.get(raw)
      const branch = exact ? undefined : store.reserve(item)
      if (!exact && !branch) return
      const file = exact ?? path.join(base, 'notes', item.id, branch + '.json')
      if (unavailable(file) || !store.active([item])) return
      if (!(await mayChange())) return
      const bytes = Buffer.from(raw)
      invalidate(file)
      try {
        const success = await files.replace(
          file,
          bytes,
          guard((actual) => {
            if (!store.active([item])) return false
            if (!actual) return !exact
            if (bytes.equals(actual)) return true
            const [old] = parseInput(
              store,
              file,
              actual,
              true,
              skipped,
              changes,
              undefined,
              observed
            )
            if (exact) return false
            const content = Buffer.from(actual).toString()
            if (old && !observed.has(content)) return false
            if (
              !old ||
              !('counts' in old) ||
              !covers(item.counts, old.counts) ||
              (covers(old.counts, item.counts) && !same(item, old))
            ) {
              if (!store.blocked('note', item.id)) store.retire(item.id, branch!)
              return false
            }
            return observed.has(content) && store.active([item])
          })
        )
        if (!success) return
      } catch (error) {
        if (error instanceof GuardFailure) throw error.error
        refused(file)
        return
      } finally {
        invalidate(file)
      }
      store.written([item])
      remember(item, file)
    }
    async function output(rows: Stored[]) {
      const notes: NoteFile[] = []
      logs.clear()
      for (const { item, hidden } of rows) {
        if (store.blocked(keyKind(item), item.id)) continue
        if (hidden) continue
        if ('counts' in item) notes.push(item)
        else appendTo(logs, logPath(item), item)
      }
      for (const [file, lines] of logs) {
        await writeLines(file, lines)
        if (state !== 'ours') return
      }
      for (const note of notes) {
        await writeText(note)
        if (state !== 'ours') return
      }
    }
    // Capture the upper bound before dispatch. A later edit stays due for the next pass.
    const until = store.upperBound()
    let cursor = 0
    do {
      const page = store.page(!complete, cursor, until)
      const due: Stored[] = []
      cursor = page.cursor
      const missing: Item[] = []
      for (const row of page.rows) {
        if (row.hidden) continue
        if (row.waiting) due.push(row)
        else if (
          complete &&
          !present.has(signed(row.item)) &&
          !store.blocked(keyKind(row.item), row.item.id)
        ) {
          missing.push(row.item)
          due.push(row)
        }
      }
      if (missing.length) store.mark(missing)
      if (due.length) await output(due)
      if (state !== 'ours') return report()
      if (cursor) await yieldThread()
    } while (cursor)

    // A partial observation can still prove an owned name is damaged.
    const keys = store.keys()
    for (const { id, branch, current } of keys) {
      const file = path.join(base, 'notes', id, branch + '.json')
      if (current && damagedNames.has(file) && !store.blocked('note', id)) store.retire(id, branch)
    }
    if (complete) {
      const deletions = new Map<string, Line[]>()
      for (const raw of proof.keys()) {
        const line = decode(raw) as Line
        appendTo(deletions, line.id, line)
      }
      for (const key of keys) {
        const { id, branch, counts } = key
        const file = path.join(base, 'notes', id, branch + '.json')
        const info = disk.get(file)
        const text = info?.items[0]
        if (!text || !('counts' in text) || changedPaths.has(file)) continue
        const lines = deletions.get(id)
        if (!lines) continue
        const covered = deletionCounts(lines)
        if (!covers(covered, counts) || !covers(covered, text.counts)) continue
        const stillCurrent = () => store.canRemove(key, lines)
        if (!stillCurrent()) continue
        if (!(await mayChange())) return report()
        invalidate(file)
        try {
          await files.remove(file, {
            expected: Buffer.from(signed(text)),
            required: lines.map((line) => ({
              file: proof.get(signed(line))!,
              bytes: Buffer.from(signed(line))
            })),
            stillCurrent: guard(stillCurrent)
          })
        } catch (error) {
          if (error instanceof GuardFailure) throw error.error
          for (const line of lines) invalidate(proof.get(signed(line))!)
          refused(file)
          continue
        }
        store.removed(key)
      }
    }
    for (const file of stale)
      try {
        if (!(await mayChange())) return report()
        await files.remove(file, { temporaryBefore: now().getTime() - 86400000 })
      } catch {
        refused(file)
      }
    if (!complete)
      for (const [file, known] of cache)
        if (!disk.has(file) && !changedPaths.has(file) && !skipped.some((s) => s.file === file))
          disk.set(file, known)
    cache = disk
    date = day
    retry = !!failed.size || !!changedPaths.size
    await images.pass(skipped, mayChange)
    if (state === 'ours') await audio.pass(skipped, mayChange, complete)
    return report()
  }
  return {
    async waitingFiles() {
      const pictures = await images.waitingImages()
      const sound = await audio.waitingFiles()
      return pictures === null || sound === null ? null : pictures + sound
    },
    pass(input) {
      const work = tail.then(() => pass(!!input?.full))
      tail = work.then(
        () => undefined,
        () => undefined
      )
      return work
    },
    putVaultBack: async () => store.root() === root && (await marker(files, root, library, true))
  }
}
const keyKind = (item: Item) => ('counts' in item || item.kind === DELETE ? 'note' : item.kind)

export { part, uuid } from './disk'
