import assert from 'node:assert/strict'
import type { FolderFiles } from '../src/main/folder'

// One folder (0136), package 1b: what the tests and the entry of the database thread for tests
// have in common, and nothing else, so that the thread loads no test.

export const KEY = 'lingo-craft-folder-app-test'

export type Call = keyof FolderFiles | 'names' | 'unlink' | 'removing'
export interface Order {
  readonly id: number
  readonly calls: readonly Call[]
  // A regular expression on the whole path with '/', letters of any case.
  readonly file: string
  // hold: waits until the order is taken back. never: a drive that never answers, this is the
  // stand-in for it. Else the code of an error of the disk.
  readonly act: 'hold' | 'never' | { readonly code: string }
  // after: the disk has done its work, and only its answer is held.
  readonly when?: 'before' | 'after'
}
// Where a program can end while it makes a database: the file is there and empty; it has the
// head that SQLite writes for its log; everything is made and not committed; it is committed
// and lies in the log beside the file only.
export const CREATION = ['made', 'headed', 'uncommitted', 'committed'] as const
export type Creation = (typeof CREATION)[number]
export interface Orders {
  readonly rules: readonly Order[]
  readonly image?: {
    step: string
    effect: 'stop' | 'refuse' | 'damage' | 'pause'
    arrival?: string
  }
  readonly recording?: Orders['image']
  readonly recordingWish?: {
    readonly id: string
    readonly prior: string | null
    readonly phase: 'before wish commit' | 'after wish commit'
    readonly armed: boolean
  }
  // The clock given to the thread throws: an error of the program itself.
  readonly clockFails: boolean
  // The formats this program knows; all that there are when not given.
  readonly formats?: number
  // The last upgrade does all its work and then fails.
  readonly upgradeFails?: boolean
  // The thread stands still for ever at this point of the creation.
  readonly creation?: Creation
  // Read in place of the marker: a real call to the disk that does not come back.
  readonly pipe?: string
  // Read beside everything else: such a call too, which only keeps the thread from ending.
  readonly keep?: string
  readonly auditPaths?: readonly string[]
  // Package 3: only the provider's claims are simulated, never its file operations.
  readonly moveDrive?: {
    root: string
    name: string
    unconfirmed?: string
    confirmAfterNotices?: number
  }
  // The thread ends itself (only to clean up).
  readonly end: boolean
}
export interface Seen {
  readonly when: 'before' | 'after' | 'returned' | 'resumed' | 'failed' | 'opened' | 'stands'
  readonly what: Call | 'thread' | 'filesystem'
  readonly file: string
  readonly operation?: string
}

const HEAD = 32
const ORDERS = 1 << 16
const EVENTS = 1 << 24
// Shared memory, because functions never pass through the messages of the thread and because
// what the thread did must be known also after it was ended.
export class Board {
  readonly buffer: SharedArrayBuffer
  private readonly head: Int32Array // 1: number of the orders, 2: bytes of the events
  private readonly clock: BigInt64Array
  private readonly bytes: Uint8Array
  private known = 0
  private last: Orders = { rules: [], clockFails: false, end: false }
  private readonly seen: Seen[] = []
  private taken = 0

  constructor(buffer = new SharedArrayBuffer(HEAD + 2 * ORDERS + EVENTS)) {
    this.buffer = buffer
    this.head = new Int32Array(buffer, 0, 4)
    this.clock = new BigInt64Array(buffer, 16, 1)
    this.bytes = new Uint8Array(buffer)
  }
  get time() {
    return Number(Atomics.load(this.clock, 0))
  }
  set time(time: number) {
    Atomics.store(this.clock, 0, BigInt(time))
  }
  // Two places in turn, so that a reader never meets half an order.
  write(orders: Orders) {
    const number = Atomics.load(this.head, 1) + 1
    const text = Buffer.from(`${JSON.stringify(orders)}\n`)
    assert.ok(text.length < ORDERS)
    this.bytes.set(text, HEAD + (number % 2) * ORDERS)
    Atomics.store(this.head, 1, number)
  }
  orders(): Orders {
    const number = Atomics.load(this.head, 1)
    if (number === this.known) return this.last
    const from = HEAD + (number % 2) * ORDERS
    const place = Buffer.from(this.bytes.slice(from, from + ORDERS))
    this.known = number
    this.last = JSON.parse(place.subarray(0, place.indexOf(10)).toString()) as Orders
    return this.last
  }
  tell(event: Seen) {
    const text = Buffer.from(`${JSON.stringify(event)}\n`)
    const used = Atomics.load(this.head, 2)
    if (used + text.length > EVENTS) throw new Error('The board of the test is full')
    this.bytes.set(text, HEAD + 2 * ORDERS + used)
    Atomics.store(this.head, 2, used + text.length)
  }
  events(): readonly Seen[] {
    const used = Atomics.load(this.head, 2)
    if (used > this.taken) {
      const from = HEAD + 2 * ORDERS
      const text = Buffer.from(this.bytes.slice(from + this.taken, from + used)).toString()
      for (const line of text.split('\n')) if (line) this.seen.push(JSON.parse(line) as Seen)
      this.taken = used
    }
    return this.seen
  }
}
