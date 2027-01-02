import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { getEnvironmentData, parentPort, workerData } from 'node:worker_threads'
import { Board, KEY, type Call, type Creation, type Order } from './folder-app-board'
import type { ServerPort } from '../src/main/database/worker'
import type { WorkerOptions } from '../src/main/database/protocol'
import type { Migration } from '../src/main/database/migrations'
import { watchPathAccess, withinPath } from './path-access-probe'

// One folder (0136), package 1b: the entry of the database thread for tests. It opens the real
// database and serves the real commands and passes. It hands in the real disk, which a test can
// hold, silence or refuse at each call, the clock of the test, and the formats a program knows.

const options = { ...(workerData as WorkerOptions) }
// The entry of the program must find nothing to start here, should it lie in worker.ts too.
Object.assign(workerData as object, { kind: 'test' })

const board = new Board(getEnvironmentData(KEY) as unknown as SharedArrayBuffer)
// The clock of the test is that of the whole thread. `startDatabase` hands the one it is given
// to the folder only; the services that stamp a change ask `Date` themselves.
const RealDate = Date
globalThis.Date = class extends RealDate {
  constructor(...args: [] | [number | string]) {
    if (args.length) super(...args)
    else super(board.time)
  }
  static override now = () => board.time
} as DateConstructor
let kept = false
setInterval(() => {
  const { end, keep } = board.orders()
  if (keep && !kept) {
    kept = true
    readFile(keep).catch(() => undefined)
  }
  if (end) process.exit()
}, 20).unref()

const plain = (file: string) => file.replaceAll('\\', '/')
const orderFor = (what: Call, file: string, when: Order['when']): Order | undefined =>
  board
    .orders()
    .rules.find(
      (rule) =>
        rule.calls.includes(what) &&
        (rule.when ?? 'before') === when &&
        new RegExp(rule.file, 'i').test(file)
    )

async function ask(what: Call, file: string, when: Order['when']): Promise<void> {
  for (;;) {
    const order = orderFor(what, file, when)
    if (!order) return
    if (order.act === 'never') await new Promise(() => {})
    if (typeof order.act === 'object')
      throw Object.assign(new Error(`${order.act.code}: refused (test)`), order.act)
    // Waiting here does not keep the thread from ending; only a real call does.
    await new Promise((next) => setTimeout(next, 5).unref())
  }
}
const around =
  <A extends [string, ...unknown[]], R>(what: Call, call: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    const file = plain(args[0])
    board.tell({ when: 'before', what, file })
    try {
      await ask(what, file, 'before')
      const result = await call(...args)
      board.tell({ when: 'after', what, file })
      await ask(what, file, 'after')
      board.tell({ when: 'returned', what, file })
      // The caller has also run its promise continuation by the next turn.
      if (what === 'replace') setImmediate(() => board.tell({ when: 'resumed', what, file }))

      return result
    } catch (error) {
      board.tell({ when: 'failed', what, file })
      throw error
    }
  }

// The real statements of SQLite; only between two of them the thread stops.
function standInCreation(creation: Creation, file: string) {
  const { prepare, exec } = DatabaseSync.prototype
  const at = (point: Creation) => {
    if (point !== creation) return
    board.tell({ when: 'stands', what: 'thread', file })
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  }
  DatabaseSync.prototype.prepare = function (...args) {
    if (/journal_mode/.test(args[0])) at('made')
    return prepare.apply(this, args)
  }
  DatabaseSync.prototype.exec = function (sql: string) {
    if (/synchronous/.test(sql)) at('headed')
    if (sql === 'COMMIT') at('uncommitted')
    exec.call(this, sql)
    if (sql === 'COMMIT') at('committed')
  }
}

// Turn a real SQLite commit into a kill point. Only a transaction that has changed this
// wish qualifies. If it committed the wish without the take-back order, recovery exposes it.
async function standInWish() {
  const { freeze } = await import('./image-steps')
  const { exec } = DatabaseSync.prototype
  DatabaseSync.prototype.exec = function (sql: string) {
    const order = board.orders().recordingWish
    if (sql !== 'COMMIT' || !order?.armed) return exec.call(this, sql)
    const changed = this.prepare(
      "SELECT 1 FROM folder_rows WHERE kind = 'recording-keep' AND id = ? AND change IS NOT ?"
    ).get(order.id, order.prior)
    if (changed && order.phase === 'before wish commit') freeze(order.phase)
    exec.call(this, sql)
    if (changed && order.phase === 'after wish commit') freeze(order.phase)
  }
}

async function open() {
  const notices = new Map<string, number>()
  const notify =
    board.orders().moveDrive?.confirmAfterNotices === undefined
      ? undefined
      : around('appended', async (file: string) => {
          const key = plain(file)
          notices.set(key, (notices.get(key) ?? 0) + 1)
        })
  if (board.orders().moveDrive) {
    const file = require.resolve('../src/main/drive/windows')
    const native = require(file) as typeof import('../src/main/drive/windows')
    require.cache[file]!.exports = {
      ...native,
      windowsDrive: (): import('../src/main/drive/look').System => ({
        drive(root) {
          const drive = board.orders().moveDrive
          return drive?.root === root ? { name: drive.name, place: drive.root } : null
        },
        ask(file) {
          const drive = board.orders().moveDrive
          const key = plain(file)
          return drive?.unconfirmed &&
            key.endsWith(plain(drive.unconfirmed)) &&
            (notices.get(key) ?? 0) < (drive.confirmAfterNotices ?? Infinity)
            ? 'unconfirmed'
            : 'confirmed'
        },
        ...{ online: () => false }
      })
    }
  }
  const audited = board.orders().auditPaths
  if (audited?.length)
    watchPathAccess((operation, file) => {
      if (audited.some((root) => withinPath(file, root)))
        board.tell({ when: 'before', what: 'filesystem', file: plain(file), operation })
    })
  const { startDatabase } = await import('../src/main/database/worker')
  const { createDiskFiles } = await import('../src/main/folder')
  const { migrations } = await import('../src/main/database/migrations')
  const { image, recording, recordingWish } = board.orders()
  const real =
    image || recording
      ? (await import('./image-steps')).imageDisk(
          createDiskFiles,
          board,
          recording ? 'recording' : 'image',
          around('unlink', (_file: string, remove: () => Promise<void>) => remove())
        )
      : createDiskFiles(undefined, notify)
  const { formats, upgradeFails, creation } = board.orders()
  if (creation) standInCreation(creation, plain(options.file))
  if (recordingWish) await standInWish()
  const known: Migration[] = migrations.slice(0, formats)
  const last = known.at(-1)!
  if (upgradeFails)
    known[known.length - 1] = {
      version: last.version,
      up(db) {
        last.up(db)
        throw new Error('The upgrade fails after its work (test)')
      }
    }
  board.tell({ when: 'opened', what: 'thread', file: plain(options.file) })
  await startDatabase(parentPort as unknown as ServerPort, options, {
    // These fixtures model instantaneous passes, independent of their calendar.
    elapsed: () => 0,
    files: {
      list: around('list', real.list),
      names: around('names', (directory: string) => real.names(directory)),
      read: around('read', (file: string) => {
        const { pipe } = board.orders()
        return real.read(pipe && /vault\.json$/.test(file) ? pipe : file)
      }),
      append: around('append', real.append),
      appended: real.appended,
      writeNew: around('writeNew', real.writeNew),
      replace: around('replace', real.replace),
      remove: around('remove', real.remove),
      take: around('take', (file: string, may: Parameters<typeof real.take>[1]) =>
        real.take(file, (bytes) => {
          const permitted = may(bytes)
          if (permitted && orderFor('removing', plain(file), 'before')) {
            board.tell({ when: 'before', what: 'removing', file: plain(file) })
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000)
            throw Error('The test did not kill the worker before removal')
          }
          return permitted
        })
      )
    },
    now() {
      if (board.orders().clockFails) throw new Error('An error of the program (test)')
      return new Date(board.time)
    },
    migrations: known
  })
}
void open()
