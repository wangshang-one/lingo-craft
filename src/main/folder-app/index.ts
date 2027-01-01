import {
  absent,
  offerMove,
  movePlace,
  validMove,
  identity,
  partialPath,
  partialName
} from '../folder/move-offer'
import { advanceMove, type Move, type MoveEnd } from '../folder/move'
import { numberOf, folderOf, type FormerRoot } from '../folder/places'
import { windowsDrive } from '../drive/windows'
import { libraryRoot } from '../folder/layout'
import type { MoveOffer, FolderApi, MoveAnswer, MoveQuestion } from '../../shared/contracts/folder'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  realpath,
  readFile,
  readdir,
  opendir,
  rename,
  writeFile,
  rm,
  mkdir,
  lstat,
  unlink
} from 'node:fs/promises'
import { readFolderBinding, startDatabase, loadDeviceId, type DatabaseClient } from '../database'
import { createDiskFiles, inspectVault, startVault, part, uuid, type PassReport } from '../folder'
import { outsideOldDatabases } from '../folder/layout'
import { olderLibrary } from '../folder/disk'
import { liesIn } from '../update'

import type {
  Moment,
  DriveStatus,
  FolderStatus,
  FolderMessage,
  Offer
} from '../../shared/contracts/folder'
export type { Moment, FolderStatus, FolderMessage, Offer } from '../../shared/contracts/folder'
export type Step =
  | 'marker' // a new library has its marker
  | 'saved' // the pages have confirmed their last edits
  | 'choice' // the record is written
  | 'opened' // the database is open, its id compared
  | 'stopped' // the thread has ended, or is held
export interface Clock {
  now(): Date
  after(ms: number, run: () => void): () => void // returns what cancels it
}
export interface Host {
  readonly userData: string
  readonly workerFile: string
  readonly clock: Clock
  readonly programFolders?: readonly string[] // where updating and removing the program delete: no choice lies there
  pick(): Promise<string | null>
  pauseSending?(): void
  resumeSending?(): void
  endWriters?(): Promise<unknown> // the services that write into the folder begin nothing more and finish what is under way
  drive?(): DriveStatus // what the cloud drive has confirmed
  savePages(): Promise<boolean> // the pages take no more typing, then save; true: the database has every last edit
  resumePages(): void // they take typing again; called after every end but the closing and the restart
  beforeChoiceRename?(): Promise<void> // tests: the record is written under its temporary name
  relaunch(held: boolean): void // starts the program anew and ends this one; held: the process must be killed, a call to the disk holds the thread (decision 8)
  changed(message: FolderMessage): void // once at the end of every pass, also of one that changed nothing or failed (one message, with the state it found), and when the state changes between passes
  step?(at: Step): Promise<void>
}
export interface FolderApp extends Pick<FolderApi, 'move' | 'moveAnswer' | 'lookMove'> {
  formerPlaces(): Promise<readonly FormerRoot[]>
  start(): Promise<void>
  look(waiting?: true, find?: true): Promise<Offer | null> // asks for a folder and looks at it, or at the one that is waited for; null: cancelled. Changes nothing
  // 'open' answers 'open' and 'recover'. Looks again first: 'refused' if the offer does not hold any more. 'failed': the record or the marker could not be written.
  // `lose`: the user has read that the unsaved edit is lost.
  cancel(): boolean
  choose(
    offer: Offer,
    answer: 'open' | 'start' | 'wait',
    lose?: true
  ): Promise<'done' | 'not-saved' | 'refused' | 'failed'>
  former(): Promise<readonly string[]>
  release(report?: number): Promise<'done' | 'refused' | 'failed'>
  putBack(): Promise<boolean> // the marker of the open library, only by an act of its own of the user
  request(moment: Moment): void
  status(): Promise<FolderStatus>
  noted(upTo: number): Promise<void>
  whose(): Promise<'this' | 'other' | 'unknown'>
  mayWrite(): Promise<string | null> // decision 13: the folder, or null. The services of material and dictionaries get it in place of the `current()` of the library and ask before each file
  // One closing for all who ask. A change of the folder that has begun to save is waited for, 10
  // seconds at most; an earlier one is retired at once.
  close(lose?: true): Promise<'closed' | 'held' | 'not-saved'> // held: what was committed survives a kill, and the process must be killed
  // Once `close` has said 'closed': whether the drive may be looked at. What writes ended in its time, and
  // nothing is known that still waits for the folder. No proof that every record lies there.
  complete(): boolean
  database(): DatabaseClient | null
}

const files = createDiskFiles()
const samePath = (a: string, b: string) => path.relative(path.resolve(a), path.resolve(b)) === ''
function expired(history: FormerRoot[]): FormerRoot[] {
  return history.map(({ root, library, partial, moved }) => ({
    root,
    library,
    ...(partial ? { partial } : {}),
    ...(moved ? { moved: 'copy' } : {})
  }))
}
async function partial(root: string, mustResolve = false) {
  return (
    partialPath(root) ||
    partialPath(mustResolve ? await realpath(root) : await realpath(root).catch(() => root))
  )
}
interface Choice {
  format: 2
  move?: Move
  former: FormerRoot[]
  root: string
  library: string | null
}
const oldSyncFiles = new Set([
  'settings.json',
  'session.json',
  'sync.json',
  'images.json',
  'library-switch.json',
  'replaced-libraries.json'
])
async function removeOldSyncFiles(userData: string) {
  const directory = path.join(userData, 'cloud')
  try {
    const original = await lstat(directory)
    if (!original.isDirectory()) return
    // Match actual names even on a case-insensitive drive.
    for await (const entry of await opendir(directory)) {
      if (!oldSyncFiles.has(entry.name) || !entry.isFile()) continue
      const current = await lstat(directory)
      if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
        return
      try {
        await unlink(path.join(directory, entry.name))
      } catch {
        // A locked file can wait until the next start.
      }
    }
  } catch {
    // The old directory may be absent or unavailable.
  }
}
// A damaged history cannot keep a valid current choice from starting.
// Never infer an owner for a path without a library id.
function formerRoots(entries: unknown, root: string, library: string | null): FormerRoot[] {
  const result: FormerRoot[] = []
  if (!Array.isArray(entries)) return result
  for (const entry of entries) {
    const dir = entry?.root
    const id = entry?.library
    if (
      typeof dir !== 'string' ||
      !path.isAbsolute(dir) ||
      dir.includes('\0') ||
      typeof id !== 'string' ||
      !uuid.test(id)
    )
      continue
    const value: FormerRoot = { root: dir, library: id }
    if (entry.partial !== undefined) {
      const item = entry.partial
      if (
        typeof item?.folder !== 'string' ||
        !uuid.test(item.folder.slice(part.length + 1, -8)) ||
        item.folder !== partialName(item.folder.slice(part.length + 1, -8)) ||
        !identity(item.place) ||
        entry.moved !== 'copy'
      )
        continue
      value.partial = { folder: item.folder, place: item.place }
    } else if (id === library && samePath(dir, root)) continue
    if (entry.moved === 'copy' || identity(entry.moved)) value.moved = entry.moved
    if (!value.partial && value.moved === 'copy' && entry.release === true) value.release = true
    if (!result.some((p) => p.library === id && samePath(folderOf(p), folderOf(value))))
      result.push(value)
  }
  return result
}
async function record(file: string): Promise<Choice | null> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    if (
      value?.format === 2 &&
      typeof value.root === 'string' &&
      path.isAbsolute(value.root) &&
      !value.root.includes('\0') &&
      (value.library === null || (typeof value.library === 'string' && uuid.test(value.library)))
    )
      return {
        ...(value.library && validMove(value.move, value.root) ? { move: value.move } : {}),
        root: value.root,
        library: value.library,
        format: 2,
        former: formerRoots(value.former, value.root, value.library)
      }
  } catch {
    /* Ask for the folder again. */
  }
  return null
}
// False: `mayRename` has refused, and the record is as it was.
async function publish(file: string, choice: Choice, mayRename: () => Promise<boolean>) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(choice), { flag: 'wx', flush: true })
    if (!(await mayRename())) {
      await rm(temp, { force: true })
      return false
    }
    await rename(temp, file)
    return true
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
async function inspect(root: string, library = '') {
  const vault = await inspectVault(files, root, library)
  if (vault.kind === 'other' && !uuid.test(vault.libraryId)) return { kind: 'damaged' } as const
  if (vault.kind === 'arriving') {
    try {
      if ((await files.list(path.join(root, part)))?.some((entry) => entry.name === 'vault.json'))
        return { kind: 'damaged' } as const
    } catch {
      return { kind: 'unreadable' } as const
    }
  }
  return vault
}
// A change of the folder under way. A closing that cannot wait for it any longer retires it: its
// page gets "refused", and whatever still comes from it does nothing.
class Change {
  saving = false // the pages were asked
  unsaved = false // and could not save everything
  renaming = false // the new record may be on the disk
  retired = false
  private settle!: (ends: boolean) => void
  private refuse!: () => void
  readonly ended = new Promise<boolean>((resolve) => (this.settle = resolve)) // true: it ends the program
  readonly refused = new Promise<'refused'>((resolve) => (this.refuse = () => resolve('refused')))
  end(ends: boolean) {
    this.settle(ends)
  }
  retire() {
    this.retired = true
    this.settle(false)
    this.refuse()
  }
}
export function createFolderApp(host: Host): FolderApp {
  const { userData, clock } = host
  const file = path.join(userData, 'folder.json')
  const vaults = path.join(userData, 'data', 'vaults')
  const databaseOf = (id: string) => path.join(vaults, id, 'library.sqlite')
  let db: DatabaseClient | null = null
  let history: FormerRoot[] = []
  const blocked = new Set<FormerRoot>()
  const formerPlaces = () =>
    history
      .filter((p) => p.library === library)
      .map((p) => (blocked.has(p) ? { ...p, blocked: true as const } : p))
  let moving: FolderStatus['move']
  let moved: FolderStatus['moved']
  let without = false
  let respond: ((answer: MoveAnswer) => void) | undefined
  let cancelled = false
  const system = windowsDrive()
  let remaining: PassReport['former'] = []
  let foreign = 0
  let revision = 0
  let root: string | null = null
  let library: string | null = null
  let state: FolderStatus['state'] = null
  let running = false
  let startedAt = 0
  let failed = false
  let checkedAt: string | null = null
  let waiting: number | null = 0
  let gone: FolderStatus['gone'] = null
  let held = 0
  let skipped: PassReport['skipped'] = []
  let ended = false
  let ending = false
  let writersEnded = false
  let complete = false
  let generation = 0
  let choosing = false
  let change: Change | null = null
  let closing: ReturnType<FolderApp['close']> | undefined
  let cancelTimer = () => {}
  let active: Promise<void> | null = null
  let queued: Moment | null = null
  let first = true
  // The answer of the drive after which the numbers were asked for. The drive does not know what
  // still waits, so another "confirmed" is told only with numbers of its own.
  let counted: DriveStatus | undefined
  const driveNow = (): DriveStatus => {
    const drive = host.drive?.() ?? { state: 'unknown' }
    return drive.state === 'confirmed' && drive !== counted ? { state: 'unknown' } : drive
  }
  let material: PassReport['material'] = null
  const snapshot = (): FolderStatus => ({
    ...(moving ? { move: moving } : {}),
    ...(moved && db ? { moved } : {}),
    drive: driveNow(),
    material,
    former: remaining,
    foreign,
    report: revision,
    root,
    library,
    state,
    running,
    ...(running ? { startedAt } : {}),
    failed,
    checkedAt,
    waiting,
    gone,
    held,
    skipped
  })
  const empty = { notes: [], copies: [], other: false }
  async function counts() {
    if (!db || ending) return
    const drive = host.drive?.()
    const totals = await db.call('folder.counts', null)
    if (!ending) counted = drive
    gone = totals.gone
    waiting = totals.waiting
    held = totals.held
  }
  // Null: the disk does not say where the folder really lies.
  async function inProgram(at: string): Promise<boolean | null> {
    try {
      for (const program of host.programFolders ?? []) if (await liesIn(at, program)) return true
      return false
    } catch {
      return null
    }
  }
  // A missing marker is ambiguous until every library has answered. Never
  // repair a binding or run a migration as a side effect of looking.
  function forOpenLibrary(offer: Offer): Offer {
    if (offer.kind === 'refused') return offer
    if (offer.kind === 'start-or-wait') return { kind: 'refused', path: offer.path, state: 'none' }
    if (offer.library !== library) return { kind: 'refused', path: offer.path, state: 'other' }
    return { ...offer, find: true }
  }
  async function offerFor(pathname: string): Promise<Offer> {
    const at = path.resolve(pathname)
    const refuse = (state: Extract<Offer, { kind: 'refused' }>['state']): Offer => ({
      kind: 'refused',
      path: at,
      state
    })
    try {
      if (!outsideOldDatabases(userData, at) || (await partial(at))) return refuse('program')
      if (await olderLibrary(at)) return refuse('older')
    } catch {
      return refuse('unreadable')
    }
    const program = await inProgram(at)
    if (program) return refuse('program')
    const found = await inspect(at)
    if (program === null && found.kind !== 'missing') return refuse('unreadable')
    if (found.kind === 'other') return { kind: 'open', path: at, library: found.libraryId }
    if (found.kind !== 'none' && found.kind !== 'arriving') return refuse(found.kind)
    let known: string | undefined
    try {
      const names = await readdir(vaults).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const id of names) {
        if (!uuid.test(id)) continue
        const bound = readFolderBinding(databaseOf(id), id)
        if (bound && samePath(bound, at)) {
          if (known) return refuse('unclear')
          known = id
        }
      }
    } catch {
      return refuse('unclear')
    }
    if (known) return { kind: 'recover', path: at, library: known }
    return found.kind === 'none' ? { kind: 'start-or-wait', path: at } : refuse(found.kind)
  }
  // The user can pick the program's own folder and mean the one above. Only a pick is taken so:
  // every other look is at a path that the user has seen or that is in use.
  async function offerForPick(pathname: string): Promise<Offer> {
    const offer = await offerFor(pathname)
    if (
      path.basename(offer.path).toLowerCase() !== part.toLowerCase() ||
      !(offer.kind === 'start-or-wait' || (offer.kind === 'refused' && offer.state === 'arriving'))
    )
      return offer
    const entries = await files.list(offer.path).catch(() => undefined)
    if (!entries) return { kind: 'refused', path: offer.path, state: 'unreadable' }
    return entries.some((entry) => entry.name === 'vault.json')
      ? offerFor(path.dirname(offer.path))
      : offer
  }
  let copying = false
  async function daily() {
    if (ending || !db || copying) return
    copying = true
    try {
      await db.call('folder.daily', null)
    } catch (error) {
      if (!ending) console.error('Daily backup', error)
    } finally {
      copying = false
    }
  }
  async function run(moment: Moment, release = false) {
    running = true
    startedAt = clock.now().getTime()
    let changes: Pick<PassReport, 'notes' | 'other' | 'copies'> = empty
    try {
      if (db && root && library) {
        const report = await db.call('folder.pass', {
          full: moment === 'full',
          ...(release ? { release: true } : {})
        })
        if (ended) return
        material = report.material
        remaining = report.former
        foreign = report.foreign
        revision++
        changes = report
        state = report.state
        if (state === 'arriving' || state === 'other') {
          const verdict = await inspect(root, library)
          if (verdict.kind === 'damaged') state = 'damaged'
        }
        skipped = report.skipped
        if (state === 'ours' && !skipped.some((entry) => entry.reason === 'unopened'))
          checkedAt = clock.now().toISOString()
        await counts()
      } else if (root && !library) state = (await inspect(root)).kind
      failed = false
    } catch (error) {
      if (ended) return
      failed = true
      console.error('Folder pass failed', error)
    } finally {
      running = false
      if (!ended) {
        host.changed({
          status: snapshot(),
          notes: changes.notes,
          copies: changes.copies,
          other: changes.other
        })
        if (first) {
          first = false
          void daily()
        }
      }
    }
  }
  function begin(moment: Moment, release = false) {
    active = run(moment, release).then(() => {
      active = null
      const next = queued
      queued = null
      if (next && !ending) begin(next)
    })
  }
  function request(moment: Moment) {
    if (without || moving || ending || !root || (!db && library)) return
    if (!active) begin(moment)
    else if (queued !== 'full') queued = moment
  }
  function tick() {
    if (ending) return
    void daily()
    request('timer')
    cancelTimer = clock.after(30000, tick)
  }

  async function protectedTarget(at: string) {
    if (!outsideOldDatabases(userData, at) || (await partial(at, true))) return 'program'
    const program = await inProgram(at)
    if (program !== false) return program ? 'program' : 'unreadable'
    if (await olderLibrary(at)) return 'older'
    return null
  }
  async function preflight(at: string): Promise<MoveOffer> {
    const refuse = (state: Extract<MoveOffer, { kind: 'refused' }>['state']): MoveOffer => ({
      kind: 'refused',
      path: at,
      state
    })
    if (!db || !root || !library || without || ending) return refuse('not-here')
    const refused = await protectedTarget(at)
    if (refused) return refuse(refused)
    return offerMove(root, library, at, files, system)
  }
  const announce = () => host.changed({ ...empty, status: snapshot() })
  async function resolveMove(choice: Choice, first: Move, id: string): Promise<Choice> {
    let move = first
    moving = { to: move.to, way: move.way, done: 0, of: 0 }
    announce()
    let answer: Exclude<MoveAnswer, 'again' | 'without' | 'cancel'> | undefined
    let queued: MoveAnswer | undefined
    let wake: (() => void) | undefined
    // An answer counts for the question that it was given to, never for the one that came meanwhile.
    // "Cancel" is meant for the move and holds at every one.
    const answers = (input: MoveAnswer, { what, places }: MoveQuestion) =>
      typeof input === 'object'
        ? what === 'both'
        : input === 'out' || input === 'back'
          ? what === 'answer'
          : input === 'cancel' || what === 'neither' || (what === 'both' && !places.length)
    respond = (input) => {
      if (input === 'cancel') cancelled = true
      if (moving?.ask && answers(input, moving.ask)) {
        queued = input
        // The question is answered: until the next look has ended there is none. The drive's stays,
        // because its answer can have been wrong.
        if (input !== 'out' && input !== 'back') {
          moving = { to: moving.to, way: moving.way, done: 0, of: 0 }
          announce()
        }
        wake?.()
      }
    }
    async function checkTarget() {
      const expected =
        move.step === 'tried' ? move.source : move.step === 'publishing' ? move.place : undefined
      if (expected && (await numberOf(libraryRoot(move.to)).catch(absent)) === expected) return null
      return protectedTarget(move.to).catch(absent)
    }
    for (;;) {
      const refused = await checkTarget().catch(() => 'unreadable')
      let result: MoveEnd
      if (refused) {
        result =
          refused === 'unreadable' || (await movePlace(files, move.from, id)).number !== move.source
            ? { kind: 'ask', what: 'neither', places: [] }
            : { kind: 'kept', why: 'failed', ...(move.place ? { rest: partialName(move.id) } : {}) }
      } else
        result = await advanceMove(move, id, {
          files,
          drive: system,
          answer,
          cancelled: () => cancelled,
          async note(next) {
            await publish(file, { ...choice, move: next }, async () => true)
            move = next
          },
          progress(done, of) {
            moving = { to: move.to, way: move.way, done, of }
            announce()
          }
        })
      if (typeof answer === 'object') answer = undefined
      if (result.kind !== 'ask') {
        const changed = result.kind === 'moved'
        const next = changed ? move.to : move.from
        const prior = changed ? expired(choice.former) : [...choice.former]
        const ended = refused ? undefined : move.ended
        const picked = ended?.why === 'picked' || ended?.why === 'cancelled-pick'
        if (changed)
          prior.push({
            root: move.from,
            library: id,
            ...(picked
              ? {}
              : {
                  moved: move.way === 'copy' ? 'copy' : move.source,
                  ...(move.release ? { release: true } : {})
                })
          })
        else if (picked) prior.unshift({ root: move.to, library: id })
        if (result.rest && move.place)
          prior.push({
            root: move.to,
            library: id,
            moved: 'copy',
            partial: { folder: result.rest, place: move.place }
          })
        const final: Choice = {
          format: 2,
          root: next,
          library: id,
          former: formerRoots(prior, next, id)
        }
        const pickedPlace = ended?.place
        if (
          !(await publish(
            file,
            final,
            async () => !pickedPlace || (await movePlace(files, next, id)).number === pickedPlace
          ))
        )
          continue
        moved = result
        return final
      }
      if (queued && !answers(queued, result)) queued = undefined
      if (!queued) {
        moving = {
          ...moving,
          ask: { what: result.what, places: result.places, drive: move.leaves }
        }
        announce()
        await new Promise<void>((resolve) => {
          const cancel =
            move.leaves !== null && move.way === 'rename' ? clock.after(1000, resolve) : undefined
          wake = () => {
            cancel?.()
            resolve()
          }
        })
        wake = undefined
      }
      const input = queued
      queued = undefined
      if (input === 'without') {
        without = true
        return choice
      }
      if (input === 'out' || input === 'back' || typeof input === 'object') answer = input
    }
  }
  async function restore(choice: Choice, id: string) {
    const previous = choice.former.find((p) => p.library === id && identity(p.moved))
    if (!previous) return choice
    const here = await movePlace(files, choice.root, id)
    if (
      here.pending ||
      here.number ||
      (await movePlace(files, previous.root, id)).number !== previous.moved
    )
      return choice
    const next: Choice = {
      format: 2,
      root: previous.root,
      library: id,
      former: formerRoots(
        [...expired(choice.former), { root: choice.root, library: id }],
        previous.root,
        id
      )
    }
    await publish(file, next, async () => true)
    moved = { kind: 'kept', why: 'back' }
    return next
  }
  async function start() {
    void removeOldSyncFiles(userData)
    let choice = await record(file)
    if (!choice || !outsideOldDatabases(userData, choice.root)) return
    if (await partial(choice.root)) return
    choice.former = choice.former.filter(
      (p) => outsideOldDatabases(userData, p.root) && !partialPath(p.root)
    )
    if (choice.library) {
      if (choice.move) {
        choice = await resolveMove(choice, choice.move, choice.library)
        respond = undefined
        moving = undefined
      } else choice = await restore(choice, choice.library)
    }
    try {
      if (!without && (await olderLibrary(choice.root))) {
        state = 'older'
        return
      }
    } catch {
      state = 'unreadable'
      return
    }
    history = choice.former
    for (const entry of history)
      if (entry.partial && (await inProgram(entry.root)) !== false) blocked.add(entry)
    root = choice.root
    library = choice.library
    if (library) {
      const directory = path.dirname(databaseOf(library))
      try {
        db = await startDatabase({
          workerFile: host.workerFile,
          databaseFile: databaseOf(library),
          deviceId: await loadDeviceId(path.join(userData, 'device.json')),
          libraryId: library,
          folderRoot: without ? undefined : root,
          former: formerPlaces(),
          speech: path.join(userData, 'data', 'speech', library),
          images: path.join(userData, 'data', 'attachments', library, 'objects'),
          backupDirectory: path.join(directory, 'backups')
        })
      } catch (error) {
        failed = true
        console.error('Library unavailable', error)
        return
      }
      await host.step?.('opened')
    }
    if (without) {
      announce()
      return
    }
    cancelTimer = clock.after(30000, tick)
    request('start')
    if (moved) announce()
  }
  async function limit<T>(work: Promise<T>, ms: number, late: T) {
    let cancel: (() => void) | undefined
    const deadline = new Promise<T>((resolve) => {
      cancel = clock.after(ms, () => resolve(late))
    })
    try {
      return await Promise.race([work, deadline])
    } finally {
      cancel?.()
    }
  }
  async function saved(lose?: true) {
    const checkReplies = db?.saving?.()
    const save = async () => {
      if (!(await host.savePages())) return false
      return lose || !checkReplies || (await checkReplies())
    }
    const ok = await limit(
      save().catch(() => false),
      5000,
      false
    )
    if (!ok && !lose) return false
    await host.step?.('saved')
    return true
  }
  let stopping: Promise<'held' | 'closed'> | undefined
  const stop = () => (stopping ??= stopOnce())
  async function stopOnce() {
    // They may still write: until `ending` the folder is theirs.
    writersEnded =
      !host.endWriters ||
      (await limit(
        host.endWriters().then(
          () => true,
          () => false
        ),
        5000,
        false
      ))
    ending = true
    counted = undefined // nothing is asked for any more
    cancelTimer()
    const client = db
    let result: 'held' | 'closed' = 'closed'
    if (client) {
      // The count command is also a fence behind every edit already sent.
      const last = async () => {
        if (active) await active
        if (ended) return
        let counts = await client.call('folder.counts', null)
        if (ended) return
        if (counts.waiting && !without) {
          await run('leave')
          if (ended) return
          counts = await client.call('folder.counts', null)
        }
        return !ended && !failed && state === 'ours' && counts.waiting === 0
      }
      const passed = await limit(
        last().catch(() => false),
        5000,
        false
      )
      ended = true
      complete = writersEnded && !!passed
      void client.finish?.().catch(() => {})
      result = await limit(
        client.stopped.then(() => 'closed' as const),
        1000,
        'held' as const
      )
      db = null
    } else ended = true
    await host.step?.('stopped')
    return result
  }
  async function close(lose?: true) {
    const before = change
    if (before) {
      if (before.saving && (await limit(before.ended, 10_000, false))) return 'closed' as const
      retire(before)
      if (before.renaming) {
        // The next start may already read the new choice: no way back to editing.
        await stop()
        return 'held' as const
      }
    }
    host.pauseSending?.()
    // Told to discard: the pages have tried in this closing, and have been locked since. What a
    // change could not save is this closing's: an answer refused for good would not fail twice.
    if (!lose && (before?.unsaved || !(await saved()))) {
      host.resumePages()
      host.resumeSending?.()
      closing = undefined
      return 'not-saved' as const
    }
    return stop()
  }
  function retire(old: Change) {
    old.retire()
    if (change !== old) return
    change = null
    choosing = false
  }
  // Starting writes the new folder's identity before the pages save. A
  // discard confirmation must still identify that exact newly created library.
  let started: { path: string; library: string } | undefined
  const choose = async (
    offer: Offer | MoveOffer,
    answer: 'open' | 'start' | 'wait',
    lose?: true,
    synced?: boolean
  ): ReturnType<FolderApp['choose']> => {
    if (
      moving ||
      without ||
      choosing ||
      closing ||
      ending ||
      offer.kind === 'refused' ||
      (offer.kind === 'start-or-wait' ? answer === 'open' : answer !== 'open') ||
      (answer === 'wait' && library)
    )
      return 'refused'
    const own = new Change()
    change = own
    const work = carryOut(own, offer, answer, lose, synced)
    void work.then(
      (result) => own.end(result === 'done'),
      () => own.end(false)
    )
    const result = await Promise.race([work, own.refused])
    // The closing that waited for it takes over, and it alone asks the user.
    return result !== 'done' && closing ? 'refused' : result
  }
  async function carryOut(
    own: Change,
    offer: Offer | MoveOffer,
    answer: 'open' | 'start' | 'wait',
    lose?: true,
    synced?: boolean
  ): ReturnType<FolderApp['choose']> {
    const attempt = ++generation
    const over = () => own.retired || attempt !== generation
    try {
      if (offer.kind === 'move') {
        if (!root || !library || typeof synced !== 'boolean') return 'refused'
        const checked = await preflight(offer.path).catch(() => null)
        if (over() || JSON.stringify(checked) !== JSON.stringify(offer)) return 'refused'
        const source = await numberOf(libraryRoot(root)).catch(() => null)
        if (!source) return 'refused'
        if (over()) return 'refused'
        choosing = true
        host.pauseSending?.()
        own.saving = true
        own.unsaved = !(await saved())
        if (over()) return 'refused'
        if (own.unsaved) {
          if (!closing) host.resumePages()
          return 'not-saved'
        }
        const move: Move = {
          id: randomUUID(),
          from: root,
          to: offer.path,
          step: 'begun',
          way: offer.way,
          leaves: offer.leaves,
          source,
          release: offer.way === 'copy' && offer.enters === null && !synced
        }
        const stopped = await stop()
        try {
          if (over()) return 'refused'
          if (!writersEnded || stopped === 'held') return 'failed'
          const written = await publish(
            file,
            { format: 2, root, library, former: history, move },
            async () => {
              if (
                over() ||
                (await movePlace(files, move.from, library!)).number !== source ||
                over()
              )
                return false
              own.renaming = true
              return true
            }
          )
          return written ? 'done' : 'refused'
        } catch {
          return 'failed'
        } finally {
          if (!over()) host.relaunch(stopped === 'held')
        }
      }
      const inspected = await offerFor(offer.path).catch((error) => {
        if (over()) return null
        throw error
      })
      if (!inspected || over()) return 'refused'
      const current = 'find' in offer && offer.find ? forOpenLibrary(inspected) : inspected
      const retry =
        lose &&
        answer === 'start' &&
        current.kind === 'open' &&
        started?.path === current.path &&
        started.library === current.library
      if (lose && answer === 'start' && !retry) return 'refused'
      started = undefined
      if (
        !retry &&
        (current.kind !== offer.kind ||
          ('library' in current && (!('library' in offer) || offer.library !== current.library)))
      )
        return 'refused'
      choosing = true
      host.pauseSending?.()
      let target = 'library' in current ? current.library : null
      if (answer === 'start' && !retry) {
        target = randomUUID()
        if (!(await startVault(files, current.path, target))) return 'failed'
        await host.step?.('marker')
      }
      if (own.retired) return 'refused'
      own.saving = true
      const kept = await saved(lose)
      own.unsaved = !kept
      if (own.retired) return 'refused'
      if (!kept) {
        if (!closing) host.resumePages()
        if (answer === 'start' && target) started = { path: current.path, library: target }
        return 'not-saved'
      }
      try {
        const prior = root && library ? [...history, { root, library }] : history
        const choice: Choice = {
          format: 2,
          root: current.path,
          library: target,
          former: formerRoots(
            root && (!samePath(root, current.path) || library !== target) ? expired(prior) : prior,
            current.path,
            target
          )
        }
        const written = await publish(file, choice, async () => {
          await host.beforeChoiceRename?.()
          if (own.retired) return false
          own.renaming = true
          return true
        })
        if (!written) return 'refused'
      } catch {
        if (own.retired) return 'refused'
        own.renaming = false
        if (!closing) host.resumePages()
        return 'failed'
      }
      if (own.retired) return 'refused'
      await host.step?.('choice')
      if (own.retired) return 'refused'
      const result = await stop()
      if (own.retired) return 'refused'
      host.relaunch(result === 'held')
      return 'done'
    } finally {
      if (change === own) {
        if (choosing && !ending && !closing) host.resumeSending?.()
        change = null
        choosing = false
      }
    }
  }
  return {
    start,
    cancel() {
      if (choosing || closing || ending) return false
      generation++
      return true
    },
    choose,
    async lookMove() {
      const picked = await host.pick()
      if (!picked) return null
      return preflight(path.resolve(picked)).catch(() => ({
        kind: 'refused' as const,
        state: 'unreadable' as const,
        path: picked
      }))
    },
    move: (offer, synced) =>
      offer.kind === 'move' ? choose(offer, 'open', undefined, synced) : Promise.resolve('refused'),
    async moveAnswer(answer) {
      respond?.(answer)
    },
    request,
    complete: () => complete,
    database: () => db,
    async look(waiting, find) {
      generation++
      if (waiting) return root && !library ? offerFor(root) : null
      const picked = await host.pick()
      if (!picked) return null
      const offer = await offerForPick(picked)
      return find ? forOpenLibrary(offer) : offer
    },
    async status() {
      // Counts run on the database queue even while folder I/O is suspended.
      await counts()
      return snapshot()
    },
    async noted(upTo) {
      if (!db || ending) return
      await db.call('folder.noted', upTo)
      await counts()
      if (!ending) host.changed({ ...empty, status: snapshot() })
    },
    async whose() {
      if (without || moving) return 'unknown'
      if (!root || !library) return 'this'
      try {
        const marker = JSON.parse(await readFile(path.join(root, part, 'vault.json'), 'utf8'))
        if (marker?.layout === 1) return 'other'
        if (
          marker?.layout > 1 &&
          typeof marker.library === 'string' &&
          uuid.test(marker.library) &&
          marker.library !== library
        )
          return 'other'
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT')
          return 'unknown'
      }
      try {
        const directory = await opendir(root)
        await directory.close()
        return 'this'
      } catch {
        return 'unknown'
      }
    },
    async mayWrite() {
      if (without || ending || !db || !library || !root) return null
      const current = await inspect(root, library)
      return !ending && current.kind === 'ours' ? root : null
    },
    former: async () =>
      formerPlaces()
        .filter((p) => !p.partial)
        .map((p) => p.root),
    formerPlaces: async () => formerPlaces(),
    async release(report) {
      if (
        !db ||
        ending ||
        closing ||
        choosing ||
        active ||
        failed ||
        state !== 'ours' ||
        (report !== undefined && report !== revision) ||
        !remaining.some((place) => place.waiting)
      )
        return 'refused'
      begin('full', true)
      await active
      return failed ? 'failed' : 'done'
    },
    async putBack() {
      if (without || !db || ending || !root) return false
      const offer = await offerFor(root)
      if (
        ending ||
        offer.kind !== 'recover' ||
        offer.library !== library ||
        !(await db.call('folder.back', null))
      )
        return false
      request('full')
      return true
    },
    close(lose) {
      if (ending && !closing && !change) return Promise.resolve('closed')
      return (closing ??= close(lose))
    }
  }
}
