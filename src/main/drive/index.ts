import { watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { DriveStatus } from '../../shared/contracts/folder'
import type { Clock } from '../folder-app'
import { placeOf, type Finding } from './look'

// What the cloud drive has confirmed (0136, package 4b). "Confirmed" comes only from a whole
// look that began after the last reported change; everything uncertain is "unknown".

export const DRIVE_WORKER_TAG = 'drive'
export const DRIVE_WATCH_TAG = 'drive-watch'
export interface DriveQuestion {
  readonly root: string
  readonly library: string
  readonly only: readonly string[] | undefined
}
export interface Probe {
  look(
    root: string,
    library: string,
    only: readonly string[] | undefined,
    signal: AbortSignal
  ): Promise<Finding | 'again' | null>
}
// Begins to watch the program's part. began: from now on a change in the directory `place` is
// told as soon as Windows reports it, but nothing of another one that takes its path; changed: something changed; lost: it could not begin, failed, overflowed or lost its place. Returns what ends it.
// May throw, which is "lost".
export type Watch = (root: string, told: Watching) => () => void
export interface Watching {
  began(place: string): void
  changed(): void
  lost(): void
}
export interface Drive {
  open(root: string, library: string): void
  status(): DriveStatus
  settle(): Promise<DriveStatus> // the whole look at closing; begun after the call
  stop(): void
}

const GIVE_UP = 10_000 // a look with its repetitions, and a watching that does not begin
const QUIET = 1000 // after a change, and before a look that was void is repeated
const PENDING = 2000 // between the questions about unconfirmed files
const WATCH_AGAIN = 10_000
const UNKNOWN: DriveStatus = { state: 'unknown' }

export function createDrive(parts: {
  probe: Probe
  watch: Watch
  clock: Clock
  told(status: DriveStatus): void
}): Drive {
  const { probe, watch, clock, told } = parts
  let place: { root: string; library: string } | null = null
  let status = UNKNOWN
  let watcher: { end?: () => void; place?: string } | null = null // null: no change would be reported
  let asked: AbortController | null = null // the question whose answer counts
  let limit: (() => void) | null = null // while a look and its repetitions have time
  // What comes next. 'change' survives a look that is given up: it stands for a look of its own.
  let next: { why: 'change' | 'other'; cancel(): void } | null = null
  let cancelWatch = () => {}
  let settling: ((status: DriveStatus) => void)[] = []

  function set(now: DriveStatus) {
    if (JSON.stringify(now) === JSON.stringify(status)) return
    status = now
    told(now)
  }
  function then(why: 'change' | 'other', ms: number, run: () => void) {
    next?.cancel()
    const cancel = clock.after(ms, () => {
      next = null
      run()
    })
    next = { why, cancel }
  }
  function drop() {
    const question = asked
    asked = null
    question?.abort()
  }
  function rest() {
    drop()
    next?.cancel()
    next = null
    limit?.()
    limit = null
  }
  function result(now: DriveStatus) {
    limit?.()
    limit = null
    set(now)
    const waiting = settling
    settling = []
    for (const answer of waiting) answer(now)
  }
  function begin(only?: readonly string[]) {
    rest()
    limit = clock.after(GIVE_UP, () => {
      limit = null
      drop()
      if (next?.why === 'other') {
        next.cancel()
        next = null
      }
      result(UNKNOWN)
    })
    void ask(only)
  }
  async function ask(only?: readonly string[]) {
    if (!place) return
    const question = new AbortController()
    asked = question
    let found: Finding | 'again' | null
    try {
      found = await probe.look(place.root, place.library, only, question.signal)
    } catch (error) {
      if (asked === question) console.error('The look at the cloud drive failed', error)
      found = null
    }
    if (asked !== question) return
    asked = null
    if (found === 'again') then('other', QUIET, () => void ask())
    else if (!found) result(UNKNOWN)
    // No change of this directory would be told.
    else if (found.place !== watcher?.place) lost()
    else if (found.files.length) {
      const { name, files } = found
      result({ state: 'unconfirmed', name, files: files.length })
      then('other', PENDING, () => begin(files))
    }
    // These have been confirmed. Only a whole look can say it of all.
    else if (only) begin()
    else result({ state: 'confirmed', name: found.name })
  }
  function changed() {
    if (status.state === 'confirmed') set(UNKNOWN)
    drop()
    then('change', QUIET, () => (limit ? void ask() : begin()))
  }
  function lost() {
    const old = watcher
    watcher = null
    rest()
    old?.end?.()
    cancelWatch = clock.after(WATCH_AGAIN, start)
    result(UNKNOWN)
  }
  function start() {
    if (!place) return
    const own: NonNullable<typeof watcher> = {}
    watcher = own
    limit = clock.after(GIVE_UP, lost)
    try {
      const end = watch(place.root, {
        began: (place) => {
          if (watcher !== own || own.place !== undefined) return
          own.place = place
          begin()
        },
        changed: () => {
          if (watcher === own && own.place !== undefined) changed()
        },
        lost: () => {
          if (watcher === own) lost()
        }
      })
      // It may have been lost before it could say how to end it.
      if (watcher !== own) return end()
      own.end = end
    } catch {
      if (watcher === own) lost()
    }
  }
  function stop() {
    place = null
    cancelWatch()
    rest()
    const old = watcher
    watcher = null
    old?.end?.()
    const waiting = settling
    settling = []
    for (const answer of waiting) answer(UNKNOWN)
  }
  return {
    open(root, library) {
      stop()
      place = { root, library }
      start()
    },
    status: () => status,
    settle() {
      if (!watcher) return Promise.resolve(UNKNOWN)
      return new Promise((resolve) => {
        settling.push(resolve)
        if (watcher?.place !== undefined) begin()
      })
    },
    stop
  }
}

// One thread that is kept between the looks. One that was given up may hang in a call of
// Windows: nobody waits for it, and `hanging` tells that the process cannot end in good order.
export function createProbe(workerFile: string): Probe & { hanging(): boolean } {
  type Answer = Finding | 'again' | null
  interface Thread {
    readonly worker: Worker
    answer: ((result: Answer) => void) | null
  }
  let free: Thread | null = null
  let ending = 0
  function start(): Thread {
    const worker = new Worker(workerFile, { workerData: { lingoCraft: DRIVE_WORKER_TAG } })
    const thread: Thread = { worker, answer: null }
    worker.on('message', (result: Answer) => thread.answer?.(result))
    worker.on('error', (error) => {
      console.error('The thread of the cloud drive failed', error)
    })
    worker.on('exit', () => {
      thread.answer?.(null)
      if (free === thread) free = null
    })
    return thread
  }
  return {
    look: (root, library, only, signal) =>
      new Promise((resolve) => {
        if (signal.aborted) return resolve(null)
        const thread = free ?? start()
        free = null
        function abort() {
          thread.answer = null
          ending++
          thread.worker.once('exit', () => ending--)
          void thread.worker.terminate()
          resolve(null)
        }
        signal.addEventListener('abort', abort, { once: true })
        thread.answer = (result) => {
          thread.answer = null
          signal.removeEventListener('abort', abort)
          thread.worker.unref()
          free = thread
          resolve(result)
        }
        thread.worker.ref()
        thread.worker.postMessage({ root, library, only } satisfies DriveQuestion)
      }),
    hanging: () => ending > 0
  }
}

// The watching has a thread of its own too: to set it on a folder that does not answer would hold
// the window. While the thread of one that was given up hangs, another would hang as well.
export type WatchMessage = 'changed' | 'lost' | { began: string }
export function createWatch(workerFile: string): { watch: Watch; ended(): Promise<void> } {
  let last = Promise.resolve()
  let ending = 0
  return {
    watch(root, told) {
      if (ending) throw Error('The thread of the last watching has not ended')
      const worker = new Worker(workerFile, { workerData: { lingoCraft: DRIVE_WATCH_TAG, root } })
      let over = false
      function end() {
        if (over) return
        over = true
        ending++
        last = new Promise((resolve) =>
          worker.once('exit', () => {
            ending--
            resolve()
          })
        )
        void worker.terminate()
      }
      worker.on('message', (what: WatchMessage) => {
        if (over) return
        if (typeof what === 'string') told[what]()
        else told.began(what.began)
      })
      worker.on('error', (error) => {
        console.error('The thread that watches the folder failed', error)
      })
      worker.on('exit', () => {
        if (over) return
        over = true
        told.lost()
      })
      worker.unref()
      return end
    },
    ended: () => last
  }
}

const PART = 'Lingo Craft'
// Called in the thread above. It has begun when it returns.
export function watchFolder(
  root: string,
  told: Omit<Watching, 'began'>
): { place: string; end(): void } {
  const watchers: FSWatcher[] = []
  let ended = false
  function end() {
    ended = true
    for (const watcher of watchers) watcher.close()
  }
  function lost() {
    if (ended) return
    end()
    told.lost()
  }
  function add(directory: string, recursive: boolean, heard: (type: string, name: string) => void) {
    const watcher = watch(directory, { recursive }, (type, name) => {
      if (ended) return
      // Without a name Windows has lost some reports. When the directory itself is deleted, its
      // own whole path is reported, over and over until the watch ends.
      if (name === null || path.isAbsolute(String(name))) lost()
      else heard(type, String(name))
    })
    watchers.push(watcher)
    watcher.on('error', lost)
  }
  const place = placeOf(root)
  try {
    // The folder first: an exchange of the part while its own watch is set is told as a new name.
    add(root, false, (type, name) => {
      if (type === 'rename' && name === PART) lost()
    })
    add(path.join(root, PART), true, () => told.changed())
    if (placeOf(root) !== place) lost()
  } catch (error) {
    end()
    throw error
  }
  return { place, end }
}
