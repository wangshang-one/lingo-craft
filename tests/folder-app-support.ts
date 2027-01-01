import { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setEnvironmentData } from 'node:worker_threads'
import type { DatabaseClient } from '../src/main/database'
import type { DriveStatus } from '../src/shared/contracts/folder'
import { openEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import {
  createFolderApp,
  type Clock,
  type FolderApp,
  type FolderMessage,
  type Host,
  type Moment,
  type Offer,
  type Step
} from '../src/main/folder-app'
import {
  Board,
  KEY,
  type Call,
  type Creation,
  type Order,
  type Orders,
  type Seen
} from './folder-app-board'
import {
  PART,
  bodyOf,
  placeOf,
  printOf,
  put,
  readPart,
  standing,
  textOf,
  treeOf,
  type Tree
} from './folder-support'

// One folder (0136), package 1b: what the tests folder-app-*.test.ts share. A `Program` is one
// profile of the app with the real database thread, SQLite and the real disk. Stand-ins are the
// choice of the folder, the clock, the restart, the pages that are asked to save, and the drive
// where a test says so. Whatever a test does, at its end these are the same as before, byte for
// byte: the old test database with its copies (F3), and the user's own files in every folder.

const START = Date.parse('2026-12-28T09:17:00.000Z')
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const LIMIT = 5000
export const MOMENTS = 30_000
// After its 5 seconds a pass is given up; a thread that has not ended this much later is held.
export const HELD = 1000

// --- waiting --------------------------------------------------------------------

// Lets what is ready run on: messages of the thread, promises, callbacks of the disk.
export const breathe = async (rounds = 5) => {
  for (let round = 0; round < rounds; round++) await new Promise((next) => setTimeout(next, 1))
}
// Waits for something that must come. The bound only ends a hung test.
export async function until(
  what: string,
  condition: () => boolean | Promise<boolean>,
  bound = 20_000
): Promise<void> {
  const end = performance.now() + bound
  while (!(await condition())) {
    if (performance.now() > end) assert.fail(`This never came: ${what}`)
    await new Promise((next) => setTimeout(next, 2))
  }
}
export async function within<T>(what: string, promise: Promise<T>, bound = 20_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: what })), bound)
  })
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}
export function watch<T>(promise: Promise<T>): { readonly promise: Promise<T>; done: boolean } {
  const seen = { promise, done: false }
  const end = () => void (seen.done = true)
  promise.then(end, end)
  return seen
}

// A thread that nobody ended must not keep the process of the tests for ever.
if (!process.argv[1]?.includes('folder-app-program'))
  after(() => {
    setTimeout(() => {
      console.error('Something of the program still runs after the tests')
      process.exit(1)
    }, 15_000).unref()
  })

// --- the clock --------------------------------------------------------------------

interface Timer {
  readonly number: number
  readonly ms: number
  readonly at: number
  readonly run: () => void
}
// Time passes only when a test lets it.
export class TestClock implements Clock {
  private readonly timers = new Map<number, Timer>()
  private made = 0
  constructor(readonly board: Board) {
    board.time = START
  }
  readonly now = () => new Date(this.board.time)
  readonly after = (ms: number, run: () => void) => {
    const number = ++this.made
    this.timers.set(number, { number, ms, at: this.board.time + ms, run })
    return () => void this.timers.delete(number)
  }
  // An act of the user takes a second. What is due by then runs when a test lets time pass.
  tick(ms = 1000) {
    this.board.time += ms
  }
  async pass(ms: number) {
    const end = this.board.time + ms
    for (;;) {
      const [next] = [...this.timers.values()]
        .filter((timer) => timer.at <= end)
        .sort((a, b) => a.at - b.at || a.number - b.number)
      if (!next) break
      this.timers.delete(next.number)
      this.board.time = Math.max(this.board.time, next.at)
      next.run()
      await breathe()
    }
    this.board.time = end
    await breathe()
  }
  mark() {
    return this.made
  }
  // The program has set itself a limit since the mark: the 5 seconds of the page.
  limitSince(mark: number, what: string) {
    return until(`${what}: a limit of 5 seconds by the clock that was given`, () =>
      [...this.timers.values()].some(({ number, ms }) => number > mark && ms > 0 && ms <= LIMIT)
    )
  }
}

// --- the temporary folder -----------------------------------------------------------

export async function withTemp<T>(run: (directory: string) => Promise<T>): Promise<T> {
  // The long name: Windows gives a short one for a user whose name has a space.
  const system = realpathSync.native(os.tmpdir())
  const directory = await mkdtemp(path.join(system, 'lingo-craft-folder-app-'))
  // Tried again here: the tries of `rm` itself multiply with the depth of the folders.
  const remove = async () => {
    for (let round = 0; ; round++)
      try {
        return await rm(directory, { recursive: true, force: true })
      } catch (error) {
        if (round === 20) throw error
        await new Promise((next) => setTimeout(next, 100))
      }
  }
  let result: T
  try {
    result = await run(directory)
  } catch (error) {
    // What went wrong first is what the test says.
    await remove().catch((left) => console.error('Not removed:', String(left)))
    throw error
  }
  await remove()
  return result
}

// Reads a database file with SQL, on a copy: looking must leave nothing beside the file.
export async function query<T = Record<string, unknown>>(
  file: string,
  sql: string,
  ...params: (string | number)[]
): Promise<T[]> {
  return withTemp(async (directory) => {
    const copy = path.join(directory, 'copy.sqlite')
    await copyFile(file, copy)
    if (existsSync(`${file}-wal`)) await copyFile(`${file}-wal`, `${copy}-wal`)
    const db = new DatabaseSync(copy)
    try {
      return db
        .prepare(sql)
        .all(...params)
        .map((row) => ({ ...row })) as T[]
    } finally {
      db.close()
    }
  })
}

// The bytes of a file in a form that can be compared. Never the bytes themselves: when two large
// arrays differ, `assert` makes a picture of the difference that takes some 40 GB for 64 KB.
export async function digestOf(file: string): Promise<string | null> {
  try {
    const bytes = await readFile(file)
    return `${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// Every row of every table as another connection sees it: what is committed.
export async function rowsOf(file: string): Promise<Record<string, string[]>> {
  return withTemp(async (directory) => {
    const copy = path.join(directory, 'copy.sqlite')
    await sharing(file, copy)
    const db = new DatabaseSync(copy)
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND sql NOT LIKE '%VIRTUAL%'")
        .all()
        .map((row) => String(row.name))
      assert.ok(tables.length > 25)
      const plainly = (_: string, value: unknown) =>
        value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value
      return Object.fromEntries(
        tables.map((table) => [
          table,
          db
            .prepare(`SELECT * FROM "${table}"`)
            .all()
            .map((row) => JSON.stringify(row, plainly))
            .sort()
        ])
      )
    } finally {
      db.close()
    }
  })
}

const sharing = async (from: string, to: string) => {
  for (const suffix of ['', '-wal', '-shm'])
    if (existsSync(from + suffix)) await copyFile(from + suffix, to + suffix)
}
// The old test database as a killed program left it: with changes in its log beside it, so that
// opening it even once would change its bytes.
async function plantOldDatabase(data: string, format: number) {
  await mkdir(path.join(data, 'backups'), { recursive: true })
  await withTemp(async (directory) => {
    const file = path.join(directory, 'old.sqlite')
    const old = await openEngine({
      file,
      deviceId: randomUUID(),
      backupDirectory: path.join(directory, 'backups'),
      migrations: migrations.slice(0, format)
    })
    try {
      const id = randomUUID()
      const at = '2026-11-20T09:00:00.000Z'
      old.transaction((db) =>
        db
          .prepare(
            `INSERT INTO notes (id,revision,title_revision,body_revision,title,body_json,created_at,
             format_version,device_id,change_id,updated_at,deleted,dirty)
             VALUES (?,?,?,?,?,?,?,1,?,?,?,0,1)`
          )
          .run(id, id, id, id, OLD_TITLE, bodyOf('古い本文'), at, id, id, at)
      )
      await sharing(file, path.join(data, 'library.sqlite'))
    } finally {
      old.close()
    }
    for (const name of [
      'lingo-craft-20261101T000000Z-0a1b2c3d.sqlite',
      'before-format-17-20261101T000000Z-0a1b2c3d.sqlite'
    ])
      await copyFile(file, path.join(data, 'backups', name))
  })
}
export const OLD_TITLE = '古いノート'
const isOld = (name: string) => /^data\/(library\.sqlite|backups\/)/.test(name)

// --- another process, to be killed -----------------------------------------------------

export type Task =
  | {
      readonly do: 'change'
      readonly userData: string
      readonly time: number
      readonly folder: string
      readonly answer: 'open' | 'start'
      // Typed on the open page `note` and not saved before the pages are asked to.
      readonly typed?: { readonly note: string; readonly text: string }
      readonly stopAt: Step | Creation
    }
  // Closes, or changes to `folder`, while a real call to the disk does not come back, and then
  // kills itself, as the host does.
  | {
      readonly do: 'held'
      readonly userData: string
      readonly time: number
      readonly folder: string | null
      readonly pipe: string
      readonly typed: { readonly note: string; readonly text: string }
      readonly stopAt: 'its own end'
    }
  | {
      readonly do: 'image'
      readonly userData: string
      readonly time: number
      readonly stopAt: string
      readonly request: string
      readonly note: string
      readonly picture: string
      readonly arrival?: string
    }
  | {
      readonly do: 'recording'
      readonly userData: string
      readonly time: number
      readonly request: string
      readonly sound: number
      readonly stopAt: string
      readonly work: 'save' | 'pass' | 'remove'
    }
  | {
      readonly do: 'recording-wish'
      readonly userData: string
      readonly time: number
      readonly request: string
      readonly prior: string | null
      readonly stopAt: NonNullable<Orders['recordingWish']>['phase']
    }
  | {
      readonly do: 'restore'
      readonly directory: string
      readonly destination: string
      readonly stopAt: string
    }
// Runs the task in a process of its own until it says that it stands at the step, then kills it.
export const killedAt = (task: Exclude<Task, { do: 'held' }>) =>
  inProcess(task, async (said, over) => {
    const stands = `standing at ${task.stopAt}\n`
    await until(`the program stands at "${task.stopAt}"`, () => said().includes(stands) || over())
    assert.ok(said().includes(stands), `It ended before it came to "${task.stopAt}": ${said()}`)
    if (task.do === 'recording') assert.ok(!said().includes('Azure was called'), said())
  })
// Runs the task in a process of its own that ends itself. Returns what it said.
export async function gone(task: Extract<Task, { do: 'held' }>): Promise<string> {
  let all = ''
  await inProcess(task, async (said, over) => {
    await until('the program is gone', over, 60_000).catch((error) =>
      assert.fail(`${String(error)}; it said: ${said()}`)
    )
    all = said()
  })
  return all
}
async function inProcess(
  task: Task,
  run: (said: () => string, over: () => boolean) => Promise<void>
): Promise<void> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', path.join('tests', 'folder-app-program.ts'), JSON.stringify(task)],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  )
  let said = ''
  child.stdout.on('data', (data) => (said += String(data)))
  child.stderr.on('data', (data) => (said += String(data)))
  const ended = new Promise<void>((resolve) => child.once('close', () => resolve()))
  const over = watch(ended)
  try {
    await run(
      () => said,
      () => over.done
    )
  } finally {
    child.kill('SIGKILL')
    await ended
  }
}

// A pipe of Windows that is opened and gives nothing until it is told to: a real call to the
// disk that does not come back. Node ends neither a thread nor the process before it has.
export async function withPipe(
  run: (pipe: {
    readonly name: string
    reached(): Promise<void>
    end(): void
    count(): number
  }) => Promise<void>
): Promise<void> {
  const sockets: net.Socket[] = []
  const name = `\\\\.\\pipe\\lingo-craft-test-${randomUUID()}`
  const server = net.createServer((socket) => void sockets.push(socket.on('error', () => {})))
  await new Promise<void>((resolve) => server.listen(name, resolve))
  const end = () => sockets.forEach((socket) => socket.destroy())
  try {
    await run({
      name,
      count: () => sockets.length,
      reached: () => until('the call has reached the pipe', () => sockets.length > 0),
      end
    })
  } finally {
    end()
    server.close()
  }
}

// --- the program ---------------------------------------------------------------------

export interface Page {
  readonly id: string
  readonly title: string
  readonly text: string
  readonly trashed: boolean
}

export class Program {
  readonly board = new Board()
  readonly clock = new TestClock(this.board)
  app!: FolderApp
  picked: string | null = null
  programFolders?: readonly string[]
  endWriters?: () => Promise<unknown>
  onChanged?: (message: FolderMessage) => void
  driveStatus: DriveStatus = { state: 'unknown' }
  readonly messages: FolderMessage[] = []
  readonly steps: Step[] = []
  relaunched = 0
  pauseSending?: () => void
  resumeSending?: () => void
  // What each restart was told: the thread is held.
  readonly held: boolean[] = []
  onRelaunch: ((held: boolean) => void) | null = null
  // How often the pages were asked to save, and were told to take typing again.
  asked = 0
  resumed = 0
  // The mark of the clock when the pages had answered.
  savedAt = Infinity
  // What the pages do when they are asked.
  save: () => Promise<boolean> = async () => true
  onStep: ((step: Step) => void | Promise<void>) | null = null
  // The thread of the last start, and whether it has ended.
  client: DatabaseClient | null = null
  private threads: { readonly promise: Promise<void>; done: boolean }[] = []
  // At each restart: how many threads had not ended by then.
  readonly aliveAtRelaunch: number[] = []
  private orders: Orders = { rules: [], clockFails: false, end: false }
  private rules = 0
  private readonly roots = new Map<string, Record<string, string>>()
  private readonly allowed: RegExp[] = []
  private old: Record<string, string> = {}

  constructor(
    readonly directory: string,
    readonly userData = path.join(directory, 'userData')
  ) {
    this.board.write(this.orders)
  }

  static async make(directory: string, name = 'userData', format = 18): Promise<Program> {
    const program = new Program(directory, path.join(directory, name))
    await plantOldDatabase(path.join(program.userData, 'data'), format)
    program.old = await program.oldFiles()
    return program
  }
  private async oldFiles() {
    return printOf(await treeIn(this.userData, isOld), true)
  }

  // A folder of the user with files of their own in it.
  async folder(name: string): Promise<string> {
    const root = path.join(this.directory, name)
    const old = JSON.stringify({ app: 'Lingo Craft', markerVersion: 1, libraryId: randomUUID() })
    for (const [file, content] of [
      ['講義.pdf', '%PDF-1.7 the user’s own'],
      ['Music/song.mp3', 'ID3 the user’s own'],
      ['notes/memo.txt', 'not a note of the program'],
      ['records/2026-12.jsonl', '{"not":"a record of the program"}\n'],
      ['.lingo-craft/library.json', old],
      ['.lingo-craft/backups/old/lingo-craft-20261101T000000Z-0a1b2c3d.sqlite', 'an old copy']
    ])
      await put(path.join(root, file), content)
    await this.guard(root)
    return root
  }
  // What the user has in this folder now, beside `Lingo Craft/`, must stay as it is.
  async guard(root: string) {
    this.roots.set(root, await this.own(root))
  }
  private async own(root: string) {
    const tree = await treeOf(root)
    return printOf(new Map([...tree].filter(([file]) => !file.startsWith(`${PART}/`))), true)
  }
  private withoutAllowed(print: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(print).filter(([file]) => !this.allowed.some((rule) => rule.test(file)))
    )
  }
  // Files beside `Lingo Craft/` that this test lets the program make.
  allow(rule: RegExp) {
    this.allowed.push(rule)
  }
  // The user moves or removes a folder.
  async move(from: string, to: string) {
    await rename(from, to)
    this.roots.set(to, this.roots.get(from) ?? {})
    this.roots.delete(from)
  }

  // --- the start and the end ---

  private host(): Host {
    return {
      userData: this.userData,
      workerFile: path.join(__dirname, 'folder-app-worker.ts'),
      clock: this.clock,
      programFolders: this.programFolders,
      drive: () => this.driveStatus,
      pick: async () => this.picked,
      pauseSending: () => this.pauseSending?.(),
      resumeSending: () => this.resumeSending?.(),
      endWriters: this.endWriters,
      savePages: async () => {
        this.asked++
        const saved = await this.save()
        this.savedAt = this.clock.mark()
        return saved
      },
      resumePages: () => void this.resumed++,
      relaunch: (held) => {
        this.relaunched++
        this.held.push(held)
        this.aliveAtRelaunch.push(this.threads.filter((thread) => !thread.done).length)
        this.onRelaunch?.(held)
      },
      changed: (message) => {
        this.messages.push(message)
        this.onChanged?.(message)
      },
      step: async (step) => {
        this.steps.push(step)
        await this.onStep?.(step)
      }
    }
  }
  // Starts the program as a new process would: nothing of an earlier start is known.
  async start(): Promise<FolderApp> {
    setEnvironmentData(KEY, this.board.buffer)
    this.messages.length = 0
    this.steps.length = 0
    this.app = createFolderApp(this.host())
    await within('The program starts', this.app.start())
    this.remember()
    return this.app
  }
  private remember() {
    const client = this.app.database()
    if (!client || client === this.client) return
    this.client = client
    this.threads.push(watch(client.stopped))
  }
  get ended() {
    return this.threads.every((thread) => thread.done)
  }
  // The start and its first pass.
  async open(): Promise<FolderApp> {
    await this.start()
    assert.ok(this.app.database(), 'the library of the record is open')
    await until('the pass of the start', () => this.rested(0))
    return this.app
  }
  private async rested(messages: number) {
    return this.messages.length > messages && !(await this.app.status()).running
  }
  // One pass and its message.
  async pass(moment: Moment = 'focus') {
    await until('no pass runs', async () => !(await this.app.status()).running)
    const before = this.messages.length
    this.clock.tick()
    this.app.request(moment)
    await until('the pass and its message', () => this.rested(before))
    return this.app.status()
  }
  // Passes until nothing waits.
  async sent() {
    for (let round = 0; round < 4; round++) {
      const status = await this.pass()
      assert.equal(status.state, 'ours', 'the folder is the one of the open library')
      if (!status.waiting) return
    }
    assert.fail('Something still waits after 4 passes')
  }
  async close() {
    assert.equal(await within('The program closes', this.app.close(), 60_000), 'closed')
    await this.stopped()
  }
  // The thread has ended: nobody has the file of the database open any more. Windows refuses to
  // rename a file that is open.
  async stopped() {
    await until('the thread of the database ends', () => this.ended)
    await this.databaseIsClosed()
  }
  async databaseIsClosed() {
    const file = this.client?.status.file
    if (!file || !existsSync(file)) return
    await rename(file, `${file}.moved`)
    await rename(`${file}.moved`, file)
  }
  async restart() {
    await this.close()
    return this.open()
  }
  // As the program ends after `relaunch` and comes again.
  async again(): Promise<FolderApp> {
    assert.equal(await within('The program ends for its restart', this.app.close()), 'closed')
    await this.stopped()
    return this.start()
  }

  // --- the choice ---

  async look(folder: string | null, find?: true): Promise<Offer | null> {
    this.picked = folder
    return within('The look at a folder ends', this.app.look(undefined, find))
  }
  async offered(folder: string, kind: Offer['kind']): Promise<Offer> {
    const offer = await this.look(folder)
    assert.equal(offer?.kind, kind, `the offer for ${path.basename(folder)}: ${say(offer)}`)
    return offer!
  }
  // The user chooses a folder and the program comes again with it. `hung`: no pass of the new
  // library can end.
  async choose(
    folder: string,
    answer: 'open' | 'start' = 'open',
    { offered, hung }: { offered?: Offer['kind']; hung?: boolean } = {}
  ) {
    const kind = offered ?? (answer === 'start' ? 'start-or-wait' : answer)
    const offer = await this.offered(folder, kind)
    const before = this.relaunched
    await this.changed(this.app.choose(offer, answer), before)
    if (!hung) await until('the pass of the start', () => this.rested(0))
  }
  // The same while a pass hangs: it is left behind after its 5 seconds.
  async leaveHung(folder: string, answer: 'open' | 'start') {
    const offer = await this.offered(folder, answer === 'start' ? 'start-or-wait' : answer)
    this.savedAt = Infinity
    const before = this.relaunched
    const choice = this.app.choose(offer, answer)
    await this.limitOfThePass()
    await this.clock.pass(LIMIT)
    await this.changed(choice, before)
    await until('the pass of the start', () => this.rested(0))
  }
  private async changed(choice: Promise<string>, before: number) {
    assert.equal(await within('The choice ends', choice), 'done')
    assert.equal(this.relaunched, before + 1, 'the program restarts once')
    assert.equal(this.aliveAtRelaunch.at(-1), 0, 'the thread has ended before the restart')
    assert.equal(this.held.at(-1), false, 'and is not told as held')
    await this.again()
    assert.ok(this.app.database(), 'the chosen library is open')
  }
  // The 5 seconds of the pass are over, and the thread got its second to end.
  async limitOfTheThread() {
    const mark = this.clock.mark()
    await this.clock.pass(LIMIT)
    await this.clock.limitSince(mark, 'the end of the thread')
  }
  // The pages have answered, and the pass got its limit.
  async limitOfThePass() {
    await until('the pages have answered', () => this.savedAt < Infinity)
    await this.clock.limitSince(this.savedAt, 'the last pass')
  }

  // --- the files of the program ---

  get recordFile() {
    return path.join(this.userData, 'folder.json')
  }
  async record(): Promise<{
    format: number
    root: string
    library: string | null
    former?: { root: string; library: string }[]
  } | null> {
    try {
      return JSON.parse(await readFile(this.recordFile, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  private get vaultDirectory() {
    const opened = this.client?.status.file
    return opened ? path.dirname(path.dirname(opened)) : path.join(this.userData, 'data', 'vaults')
  }
  databaseOf(library: string) {
    return path.join(this.vaultDirectory, library, 'library.sqlite')
  }
  // The libraries that have a database on this computer.
  async libraries(): Promise<string[]> {
    const names = await namesIn(this.vaultDirectory)
    return names
      .filter((name) => /^[^/]+\/library\.sqlite$/.test(name))
      .map((name) => name.split('/')[0])
      .sort()
  }
  // Everything in the profile but the side files SQLite makes for a database that is open, and
  // the copies of a day, which come in their own time.
  async profile(): Promise<Record<string, string>> {
    return printOf(await treeIn(this.userData, (file) => !PASSING.test(file)))
  }

  // --- the drive and the errors of the program, in the thread ---

  private set(orders: Partial<Orders>) {
    this.orders = { ...this.orders, ...orders }
    this.board.write(this.orders)
  }
  auditPaths(...paths: string[]) {
    this.set({ auditPaths: paths })
  }
  order(
    calls: readonly Call[],
    file: string,
    act: Order['act'],
    when: Order['when'] = 'before'
  ): () => void {
    const id = ++this.rules
    this.set({ rules: [...this.orders.rules, { id, calls, file, act, when }] })
    return () => this.set({ rules: this.orders.rules.filter((rule) => rule.id !== id) })
  }
  releaseAll() {
    this.set({ rules: [] })
  }
  imageStep(
    step: string,
    effect: 'stop' | 'refuse' | 'damage' | 'pause',
    gate?: SharedArrayBuffer,
    arrival?: Buffer
  ) {
    this.set({ image: { step, effect, arrival: arrival?.toString('base64') } })
    if (gate) setEnvironmentData('image gate', gate)
  }
  clockFails(clockFails: boolean) {
    this.set({ clockFails })
  }
  recordingStep(
    step: string,
    effect: 'stop' | 'refuse' | 'damage' | 'pause',
    arrival?: Uint8Array,
    gate?: SharedArrayBuffer
  ) {
    this.set({
      recording: { step, effect, arrival: arrival && Buffer.from(arrival).toString('base64') }
    })
    if (gate) setEnvironmentData('image gate', gate)
  }
  standInWish(recordingWish: NonNullable<Orders['recordingWish']>) {
    this.set({ recordingWish })
  }
  realPipe(pipe?: string) {
    this.set({ pipe })
  }
  keepThread(keep: string) {
    this.set({ keep })
  }
  formats(formats?: number, upgradeFails?: boolean) {
    this.set({ formats, upgradeFails })
  }
  // From the next start on the thread stands still at this point, if it makes a database.
  standInCreation(creation?: Creation) {
    this.set({ creation })
  }
  moveDrive(moveDrive?: Orders['moveDrive']) {
    this.set({ moveDrive })
  }
  events(what: Seen['what'], file: string, when: Seen['when'] = 'before'): number {
    const rule = new RegExp(file, 'i')
    return this.board
      .events()
      .filter((event) => event.what === what && event.when === when && rule.test(event.file)).length
  }
  underWay(what: Call, file: string) {
    const ended = this.events(what, file, 'returned') + this.events(what, file, 'failed')
    return this.events(what, file) > ended
  }
  reached(what: Call, file: string, more = 0) {
    return until(`the pass comes to ${what} ${file}`, () => this.events(what, file) > more)
  }
  // Each pass goes once through the names of `records`, whatever else is looked at.
  passes() {
    return this.events('list', `/${PART}/learning/words$`)
  }

  // --- what the user does, by the commands of the app ---

  get db(): DatabaseClient {
    const client = this.app.database()
    assert.ok(client, 'a library is open')
    return client
  }
  private submit(useCase: 'notes.create' | 'notes.update', input: Record<string, unknown>) {
    this.clock.tick()
    const { libraryId } = this.db.status
    return this.db.call('notes.submit', {
      source: 'ui',
      request: {
        contractVersion: 1,
        libraryId,
        requestId: randomUUID(),
        useCase,
        useCaseVersion: 1,
        input: { contractVersion: 1, libraryId, ...input }
      }
    })
  }
  async note(title: string, text: string): Promise<string> {
    const result = await this.submit('notes.create', { title, bodyJson: bodyOf(text) })
    assert.ok(result.kind === 'committed', `the note is saved: ${say(result)}`)
    return result.noteId
  }
  async details(noteId: string) {
    const found = await this.db.call('notes.details', { noteId })
    assert.ok(found.kind === 'found', `the note is there: ${say(found)}`)
    return found
  }
  async edit(noteId: string, text: string) {
    const { note } = await this.details(noteId)
    const result = await this.submit('notes.update', {
      noteId,
      changes: { body: { expectedRevision: note.bodyRevision, json: bodyOf(text) } }
    })
    assert.equal(result.kind, 'committed', `the edit is saved: ${say(result)}`)
  }
  async trash(noteId: string) {
    this.clock.tick()
    const { note } = await this.details(noteId)
    const result = await this.db.call('notes.life', {
      requestId: randomUUID(),
      noteId,
      revision: note.revision,
      deleted: true
    })
    assert.ok(result.ok, say(result))
  }
  async purge(noteId: string) {
    await this.trash(noteId)
    this.clock.tick()
    const { note } = await this.details(noteId)
    const result = await this.db.call('notes.purge', {
      requestId: randomUUID(),
      noteId,
      revision: note.revision
    })
    assert.ok(result.ok, say(result))
  }
  async word(headword: string): Promise<string> {
    this.clock.tick()
    const result = await this.db.call('words.save', {
      requestId: randomUUID(),
      entry: { language: 'ja', headword, reading: headword, source: null }
    })
    assert.ok(result.kind === 'saved', `the word is saved: ${say(result)}`)
    return result.entryId
  }
  async answer(entryId: string, sequence: number) {
    this.clock.tick()
    const day = `${this.clock.now().toISOString().slice(0, 10)}T00:00:00.000Z`
    const result = await this.db.call('review.answer', {
      requestId: randomUUID(),
      entryId,
      rating: 3,
      kind: 'recognition',
      prompt: {
        version: 2,
        kind: 'recognition',
        example: null,
        headword: '語',
        reading: 'ご',
        meanings: ['word']
      },
      response: {
        sessionId: randomUUID(),
        sequence,
        dayStart: day,
        dayEnd: new Date(Date.parse(day) + 86_400_000).toISOString()
      }
    })
    assert.ok(result.kind === 'answered', say(result))
  }
  async pages(): Promise<Page[]> {
    const pages: Page[] = []
    for (const trash of [false, true]) {
      const list = await this.db.call('notes.browse', { trash })
      assert.ok(list.kind === 'found' && !list.next, 'the list of the notes')
      for (const { noteId, title } of list.notes)
        pages.push({
          id: noteId,
          title,
          text: textOf((await this.details(noteId)).note.bodyJson),
          trashed: trash
        })
    }
    return pages
  }
  async texts() {
    return (await this.pages()).map((page) => page.text).sort()
  }
  async headwords() {
    return (await this.db.call('words.list', null)).map((word) => word.headword).sort()
  }

  // --- the end of a test ---

  // Live trees are directly under Lingo Craft. The matching layout-1 directory is
  // a former input. Unknown entries must not be opened or changed.
  private elsewhere(): string[] {
    let library = ''
    return this.board
      .events()
      .filter(({ when, what, file }) => {
        if (when === 'opened') library = path.posix.basename(path.posix.dirname(file))
        if (when !== 'before' || what === 'thread') return false
        // A library can lie directly in the program's own folder of another one.
        const [, within] = new RegExp(`/${PART}(?:/${PART})*(?:/(.+))?$`).exec(file) ?? []
        const speech = path.join(this.userData, 'data', 'speech', library).replaceAll('\\', '/')
        if (!within && (file === speech || file.startsWith(speech + '/'))) return false
        if (what === 'names' && !within)
          return (
            file !==
            path
              .join(this.userData, 'data', 'attachments', library, 'objects')
              .split(path.sep)
              .join('/')
          )
        if (!within) return what !== 'list' && what !== 'names'
        if (
          /^(?:vault\.json$|\.~vault\.json\.|(?:settings|notes|images|learning|dictionaries|recordings|read-aloud|files)(?:\/|$))/.test(
            within
          )
        )
          return false
        const legacy = within === library || within.startsWith(`${library}/`)
        return !(legacy && ['read', 'list', 'names', 'take'].includes(what))
      })
      .map(({ what, file }) => `${what} ${file}`)
  }
  async finish() {
    assert.deepEqual(this.elsewhere().slice(0, 5), [], 'F1: only the folder of the open library')
    assert.deepEqual(
      await this.oldFiles(),
      this.old,
      'F3: the old database and its copies are not touched by anything'
    )
    for (const [root, before] of this.roots)
      if (existsSync(root))
        assert.deepEqual(
          this.withoutAllowed(await this.own(root)),
          this.withoutAllowed(before),
          `F9: nothing beside ${PART}/ in ${path.basename(root)} is made, changed or removed`
        )
  }
  async clean() {
    this.set({ rules: [], clockFails: false, end: true })
    await until('every thread ends', () => this.ended, 10_000).catch((error) =>
      console.error(String(error))
    )
  }
}
// A tree of the profile, without a look into files that a library in use has just open.
export async function namesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    }
  )
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .map((name) => name.replaceAll('\\', '/'))
    .sort()
}
export async function treeIn(directory: string, wanted: (file: string) => boolean): Promise<Tree> {
  const tree: Tree = new Map()
  for (const name of (await namesIn(directory)).filter(wanted)) {
    const file = path.join(directory, name)
    tree.set(name, { bytes: await readFile(file), modified: (await stat(file)).mtimeMs })
  }
  return tree
}
// Files that come and go in their own time while a library is open.
export const PASSING = /-(wal|shm)$|\/libraries\/[^/]+\/backups\//
export const say = (value: unknown) => JSON.stringify(value)

let programs = 0
// One profile in a temporary folder. Old databases of format 17 and 18 take turns.
export async function withProgram(run: (program: Program) => Promise<void>): Promise<void> {
  await withTemp(async (directory) => {
    const program = await Program.make(directory, 'userData', programs++ % 2 ? 17 : 18)
    try {
      await run(program)
      if (program.app && !program.ended) {
        program.save = async () => true
        await program.close()
      }
      await program.finish()
    } finally {
      await program.clean()
    }
  })
}
// The program with its first library in a new folder.
export async function withLibrary(
  run: (program: Program, root: string, library: string) => Promise<void>
): Promise<void> {
  await withProgram(async (program) => {
    const root = await program.folder('A')
    await program.start()
    await program.choose(root, 'start')
    await run(program, root, program.db.status.libraryId)
  })
}

// --- the folder ----------------------------------------------------------------------

export const partOf = (root: string, relative = '') => path.join(root, PART, relative)
// A file in the folder of a library.
export const ownOf = (root: string, library: string, file = '') =>
  path.join(root, placeOf(library, file))
export const markerOf = (root: string) => partOf(root, 'vault.json')
export const mark = (root: string, library: string) =>
  put(markerOf(root), JSON.stringify({ layout: 2, library }))
export async function libraryIn(root: string): Promise<string | null> {
  if (!existsSync(markerOf(root))) return null
  const marker = JSON.parse(await readFile(markerOf(root), 'utf8'))
  assert.equal(marker.layout, 2)
  return marker.library
}
export const printOfFolder = async (root: string) => printOf(await treeOf(root), true)
// What a database made from this folder alone would show: the words, and the notes there are.
// Without a name it is the library of the marker.
export async function inFolder(root: string, library?: string) {
  const content = await readPart(root, library)
  assert.deepEqual([content.brokenLines, content.brokenNotes], [[], []])
  return {
    texts: standing(content)
      .map((note) => textOf(note.body))
      .sort(),
    words: content.lines
      .filter((line) => line.kind === 'language-entry')
      .map((line) => String(line.data.headword))
      .sort()
  }
}
export const removeMarker = (root: string) => rm(markerOf(root))
export const removePart = (root: string) => rm(partOf(root), { recursive: true })
export const REMOVE = { marker: removeMarker, 'all of Lingo Craft/': removePart }
