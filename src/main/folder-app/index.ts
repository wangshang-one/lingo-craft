import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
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
export interface FolderApp {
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
interface FormerRoot {
  root: string
  library: string
}
interface Choice {
  format: 2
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
    if (id === library && samePath(dir, root)) continue
    if (!result.some((p) => p.library === id && samePath(p.root, dir)))
      result.push({ root: dir, library: id })
  }
  return result
}
async function record(file: string): Promise<Choice | null> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    if (
      value?.format === 2 &&
      !value.move &&
      typeof value.root === 'string' &&
      path.isAbsolute(value.root) &&
      !value.root.includes('\0') &&
      (value.library === null || (typeof value.library === 'string' && uuid.test(value.library)))
    )
      return {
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
  const formerRootsOfLibrary = () => history.filter((p) => p.library === library).map((p) => p.root)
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
      if (!outsideOldDatabases(userData, at)) return refuse('program')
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
    if (ending || !root || (!db && library)) return
    if (!active) begin(moment)
    else if (queued !== 'full') queued = moment
  }
  function tick() {
    if (ending) return
    void daily()
    request('timer')
    cancelTimer = clock.after(30000, tick)
  }
  async function start() {
    void removeOldSyncFiles(userData)
    const choice = await record(file)
    if (!choice || !outsideOldDatabases(userData, choice.root)) return
    try {
      if (await olderLibrary(choice.root)) {
        state = 'older'
        return
      }
    } catch {
      state = 'unreadable'
      return
    }
    history = choice.former.filter(({ root }) => outsideOldDatabases(userData, root))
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
          folderRoot: root,
          former: formerRootsOfLibrary(),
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
    cancelTimer = clock.after(30000, tick)
    request('start')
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
    const written =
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
        if (counts.waiting) {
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
      complete = written && !!passed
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
  const choose: FolderApp['choose'] = async (offer, answer, lose) => {
    if (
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
    const work = carryOut(own, offer, answer, lose)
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
    offer: Offer,
    answer: 'open' | 'start' | 'wait',
    lose?: true
  ): ReturnType<FolderApp['choose']> {
    const attempt = ++generation
    const over = () => own.retired || attempt !== generation
    try {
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
          former: formerRoots(prior, current.path, target)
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
      if (ending || !db || !library || !root) return null
      const current = await inspect(root, library)
      return !ending && current.kind === 'ours' ? root : null
    },
    former: async () => formerRootsOfLibrary(),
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
      if (!db || ending || !root) return false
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
