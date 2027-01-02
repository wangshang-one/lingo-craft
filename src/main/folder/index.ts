import { presence } from './material'
import { libraryRoot, logFile, LOG_FOLDERS, isWritten, isHome } from './layout'
import { separate, locations, formerState, readableFormer, folderKey, type Place } from './places'
import { createCarry, type Source, type FormerReport } from './carry'
import type { System } from '../drive/look'
export type { Former } from './places'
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
  material: import('../../shared/contracts/folder').MaterialPresence | null
  former: readonly FormerReport[]
  foreign: number
  state: VaultState['kind']
  waiting: number
  notes: readonly string[]
  other: boolean
  copies: readonly { noteId: string; copyId: string }[]
  skipped: readonly Skip[]
}
export interface Folder {
  waitingFiles(): Promise<number | null>
  pass(options?: { release?: boolean; full?: boolean }): Promise<PassReport>
  putVaultBack(): Promise<boolean>
}
export interface Options {
  elapsed?: () => number
  former?: import('../folder/places').FormerPlaces
  drive?: System | null
  speech?: string
  images?: string
  active?: () => boolean
  files: FolderFiles
  root: string
  store: FolderStore
  now: () => Date
}
export interface ReadFile {
  former?: Place
  foreign?: boolean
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
  lineOffset = 0,
  inspecting = false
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
    const envelope: { library?: unknown } = {}
    const value = isUtf8(line) ? decode(rawItem, envelope) : undefined
    if (value && envelope.library !== store.library) {
      info.foreign = true
      continue
    }
    if (inspecting) continue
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
  { files, root, store, now, former = [] }: Options,
  previous: Cache,
  full: boolean,
  skipped: Skip[],
  changes: Changes,
  inspecting = false
) {
  const sources: Source[] = []
  const partial = new Set<Place>()
  // Former names only suppress loss notices. They never enter a live listing.
  const formerImages = new Set<string>()
  const formerRecordings = new Set<string>()
  const directories: { dir: string; location: Place; marked: boolean }[] = []
  const reports: FormerReport[] = []

  const cache: Cache = new Map()
  const found = new Map<string, number>()
  const temporary: string[] = []
  const unknown = new Set<string>()
  const stale: string[] = []
  let changed = full
  let formerComplete = true
  let allListed = true
  function unopened(file: string, fromFormer: boolean) {
    if (fromFormer) formerComplete = false
    else unknown.add(path.relative(libraryRoot(root), file).split(path.sep).join('/'))
    skipped.push({ file, reason: 'unopened' })
  }
  async function scan(file: string, entry: FileEntry, text: boolean, place?: Place) {
    const known = previous.get(file)
    if (!full && known && known.size === entry.size && known.modified === entry.modified) {
      cache.set(file, known)
      return
    }
    let bytes
    try {
      if (place && !['none', 'ours'].includes(await formerState(files, place)))
        throw Error('Former place changed')
      bytes = await files.read(file)
      if (place && !['none', 'ours'].includes(await formerState(files, place)))
        throw Error('Former place changed')
    } catch {
      previous.delete(file)
      unopened(file, !!place)
      return
    }
    changed = true
    previous.delete(file)
    const info: ReadFile = {
      former: place,
      fingerprint: fingerprint(bytes),
      size: entry.size,
      modified: entry.modified,
      items: [],
      skipped: []
    }
    cache.set(file, info)
    const batches = parseBatches(
      store,
      file,
      bytes,
      text,
      info.skipped,
      changes,
      info,
      undefined,
      0,
      inspecting
    )
    while (!batches.next().done) await yieldThread()
  }
  async function list(dir: string, fromFormer: boolean) {
    try {
      const entries = await files.list(dir)
      if (fromFormer && !entries) allListed = false
      return entries
    } catch {
      unopened(dir, fromFormer)
      return null
    }
  }
  async function walk(
    location: Place,
    relative: string,
    entries: readonly FileEntry[],
    report?: FormerReport,
    marked = true
  ) {
    const dir = path.join(location.base, relative)
    if (report && (relative || location.former?.moved)) directories.push({ dir, location, marked })
    const area = relative.split('/')
    const log = LOG_FOLDERS.includes(relative)
    const text = area[0] === 'notes' && area.length === 2 && area[1] !== 'index'
    // A note hold must be visible even while a later log directory is offline.
    const ordered = relative
      ? entries
      : [...entries].sort((a, b) => Number(b.name === 'notes') - Number(a.name === 'notes'))
    for (const entry of ordered) {
      const file = path.join(dir, entry.name)
      const name = relative ? relative + '/' + entry.name : entry.name
      if (entry.size < 0) {
        if (report) partial.add(location)
        unopened(file, !!report)
        continue
      }
      if (report && location.former?.moved && ignored(entry.name)) {
        report.left++
        continue
      }
      if (ignored(entry.name)) {
        // A material kind only contains id directories. No transfers stage here.
        if (area[0] === 'files' && area.length === 2 && !log) continue
        if (relative && !report && !entry.directory && now().getTime() - entry.modified > 86400000)
          stale.push(file)
        continue
      }
      if (entry.directory) {
        const records = LOG_FOLDERS.some((home) => home === name || home.startsWith(name + '/'))
        const notes = name === 'notes' || (relative === 'notes' && entry.name !== 'index')
        const content =
          report &&
          isHome(name) &&
          !name.endsWith('/index') &&
          !name.startsWith('learning') &&
          name !== 'settings'
        const transfers =
          !report && (area[0] === 'dictionaries' || area[0] === 'files') && isHome(name)
        if (records || notes || content || transfers || location.former?.moved) {
          if (report && (await formerState(files, location)) !== (marked ? 'ours' : 'none')) {
            partial.add(location)
            unopened(file, true)
            continue
          }
          const children = await list(file, !!report)
          if (report && !children) partial.add(location)
          await walk(location, name, children ?? [], report, marked)
        }
        continue
      }
      if (!report && area[0] === 'files' && !log) {
        if (isWritten(name)) found.set(name, entry.size)
        if (
          area.length === 2 &&
          entry.name.endsWith('.import') &&
          now().getTime() - entry.modified > 86400000
        )
          temporary.push(name)
      }
      const input = (log && entry.name.endsWith('.jsonl')) || (text && entry.name.endsWith('.json'))
      if (input) await scan(file, entry, text, report ? location : undefined)
      if (
        report &&
        (input ||
          (!log && !text && isWritten(name)) ||
          location.former?.moved ||
          name.endsWith('.import'))
      ) {
        if (!input && name.startsWith('images/')) formerImages.add(entry.name)
        if (!input && name.startsWith('recordings/')) formerRecordings.add(entry.name.split('.')[0])
        report.left++
        sources.push({
          file,
          version: entry.version,
          relative: name,
          report,
          marked,
          location,
          input
        })
      }
    }
  }
  for (const current of locations(root, former, store.library)) {
    const here = !current.former
    const state = here ? 'ours' : await formerState(files, current)
    if (state === 'unreadable' || state === 'arriving') unopened(current.base, true)
    if (!readableFormer(state)) {
      allListed = false
      continue
    }
    const entries = await list(current.base, !here)
    if (
      !entries ||
      (!current.former?.moved && entries.every((e) => e.name === 'vault.json' || ignored(e.name)))
    )
      continue
    if (!here && !(await separate(current.base, libraryRoot(root)))) {
      unopened(current.base, true)
      continue
    }
    const report = here ? undefined : { place: current.base, left: 0, waiting: 0 }
    if (report) reports.push(report)
    await walk(current, '', entries, report, state === 'ours')
  }
  const foreign = [...cache.values()].filter((info) => info.foreign).length
  for (const info of cache.values()) skipped.push(...info.skipped)
  const complete = !skipped.some((s) => s.reason === 'unopened')
  return {
    found,
    temporary,
    unknown,
    sources,
    partial,
    allListed,
    formerImages: formerComplete ? formerImages : null,
    formerRecordings: formerComplete ? formerRecordings : null,
    directories,
    reports,
    foreign,
    cache,
    complete,
    changed: changed || cache.size !== previous.size,
    stale
  }
}

export function createFolder(options: Options): Folder {
  const { files, root, store, now, elapsed = () => performance.now() } = options
  if (!uuid.test(store.library)) throw Error('Invalid library')
  const library = store.library
  const base = libraryRoot(root)
  const encode = (item: Item) => signed(item, library)
  const carry = createCarry(options)
  const images = createImagePass(options, base)
  const audio = createAudioPass(options, base)
  let cache: Cache = new Map()
  let bound = false
  let date = ''
  let retry = false

  let incomplete = false
  let tail = Promise.resolve()
  let ended = 0
  let duration = 0
  async function pass(
    full: boolean,
    release: boolean,
    attempt: { due: boolean; sources: Source[] }
  ): Promise<PassReport> {
    const waiting = carry.begin()
    let material: () => PassReport['material'] = () => null
    let foreign = 0
    let former: FormerReport[] = []
    let state = (await inspectVault(files, root, library)).kind
    const changes: Changes = { notes: new Set(), copies: [], other: false }
    const skipped: Skip[] = []
    const report = (): PassReport => ({
      state,
      material: material(),
      foreign,
      former: former.filter((r) => r.left),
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
    if (!bound) {
      store.resetRemovals(folderKey(base))
      bound = true
    }
    const day = now().toISOString().slice(0, 10)
    if (full || day !== date) cache.clear()

    const scan = await readFolder(options, cache, full || day !== date, skipped, changes)
    const { complete, stale, sources } = scan
    foreign = scan.foreign
    former = scan.reports
    attempt.sources = sources
    const previous = carry.retain(waiting, sources, scan.partial)
    const disk = scan.cache
    const carryNeeded =
      complete &&
      !scan.partial.size &&
      (release || elapsed() - ended >= duration * 10) &&
      !!(
        sources.length ||
        scan.directories.length ||
        (scan.allListed && store.completedImports().length)
      )
    attempt.due = carryNeeded
    const deferred = store.resume(changes)
    material = () => presence(store, scan.found, scan.temporary, scan.unknown)
    if (
      !carryNeeded &&
      !scan.changed &&
      !store.waiting() &&
      !retry &&
      !deferred.length &&
      !stale.length &&
      complete &&
      !incomplete
    ) {
      await images.pass(skipped, mayChange, scan.formerImages)
      if (state === 'ours') await audio.pass(skipped, mayChange, complete, scan.formerRecordings)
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
    const published = new Map<string, Item[]>()
    const changedPaths = new Set<string>()
    const failed = new Set<string>()
    const observed = new Set<string>()
    const remember = (item: Item, file: string) => {
      const raw = encode(item)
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
        if (info.former) {
          if ('counts' in item) {
            appendTo(texts, item.id, item)
            if (item.from) appendTo(parents, item.from, item.id)
          } else if (item.kind === DELETE && item.data.from)
            appendTo(parents, String(item.data.from), item.id)
        } else remember(item, file)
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
        const file = names.get(encode(item))
        for (const source of scan.sources)
          if (disk.get(source.file)?.items.some((value) => encode(value) === encode(item)))
            skipped.push({ file: source.file, reason: 'damaged' })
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
    const logPath = (line: Line) => path.join(base, logFile(line.kind, line.time, computer)!)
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
      const bytes = Buffer.from(lines.map(encode).join('\n') + '\n')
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
              : new Set(scanned?.items.filter((item) => keyKind(item) === 'note').map(encode))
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
                !presentBefore.has(encode(item))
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
      for (const line of lines) {
        remember(line, file)
        if (carryNeeded) appendTo(published, file, line)
      }
    }

    async function writeText(item: NoteFile) {
      const raw = encode(item)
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
      if (carryNeeded) published.set(file, [item])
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
    const rows: Item[] = []
    const until = store.upperBound()
    let cursor = 0
    do {
      const page = store.page(!complete, cursor, until)
      const due: Stored[] = []
      cursor = page.cursor
      const missing: Item[] = []
      for (const row of page.rows) {
        if (carryNeeded) rows.push(row.item)
        if (row.hidden) continue
        if (row.waiting) due.push(row)
        else if (
          complete &&
          !present.has(encode(row.item)) &&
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
            expected: Buffer.from(encode(text)),
            required: lines.map((line) => ({
              file: proof.get(encode(line))!,
              bytes: Buffer.from(encode(line))
            })),
            stillCurrent: guard(stillCurrent)
          })
        } catch (error) {
          if (error instanceof GuardFailure) throw error.error
          for (const line of lines) invalidate(proof.get(encode(line))!)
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
    await images.pass(skipped, mayChange, scan.formerImages)
    if (state === 'ours') await audio.pass(skipped, mayChange, complete, scan.formerRecordings)
    if (state === 'ours' && carryNeeded) {
      await carry.finish({
        published,
        scan,
        rows,
        skipped,
        release,
        previous,
        changedPaths,
        mayChange
      })
    }
    return report()
  }
  return {
    async waitingFiles() {
      const pictures = await images.waitingImages()
      const sound = await audio.waitingFiles()
      return pictures === null || sound === null ? null : pictures + sound
    },
    pass(input) {
      const work = tail.then(async () => {
        const start = elapsed()
        const attempt = { due: false, sources: [] as Source[] }
        try {
          const result = await pass(!!input?.full, !!input?.release, attempt)
          carry.count(attempt.sources)
          return result
        } finally {
          if (attempt.due) {
            ended = elapsed()
            duration = ended - start
          }
        }
      })
      tail = work.then(
        () => undefined,
        () => undefined
      )
      return work
    },
    async putVaultBack() {
      if (store.root() !== root) return false
      if ((await inspectVault(files, root, library)).kind === 'arriving') {
        const check = await readFolder(
          { ...options, former: [] },
          new Map(),
          true,
          [],
          { notes: new Set(), copies: [], other: false },
          true
        )
        if (!check.complete || check.foreign) return false
      }
      return marker(files, root, library, true)
    }
  }
}
const keyKind = (item: Item) => ('counts' in item || item.kind === DELETE ? 'note' : item.kind)

export { part, uuid } from './disk'
