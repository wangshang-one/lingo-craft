import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as turn, setTimeout as pause } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import threads from 'node:worker_threads'
import * as driveModule from '../src/main/drive'
import type { Clock } from '../src/main/folder-app'
import type { DriveStatus } from '../src/shared/contracts/folder'

const place = 'volume:1'
const began = { began: place }
const words = [began, 'changed', 'lost'] as const

function temp(t: TestContext, name = 'watch') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-' + name + '-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function watchFactory() {
  assert.equal(typeof driveModule.createWatch, 'function', 'needs createWatch')
  return driveModule.createWatch
}

async function until(check: () => boolean, message: string) {
  const deadline = Date.now() + 15_000
  while (!check()) {
    assert.ok(Date.now() < deadline, message)
    await pause(10)
  }
}

function controlledWorkers(t: TestContext) {
  const workers: ControlledWorker[] = []
  class ControlledWorker extends EventEmitter {
    stops = 0
    private finish!: (code: number) => void
    private readonly done = new Promise<number>((resolve) => {
      this.finish = resolve
    })
    constructor(
      readonly file: string,
      readonly options: { workerData: unknown }
    ) {
      super()
      workers.push(this)
    }
    ref() {
      return this
    }
    unref() {
      return this
    }
    terminate() {
      this.stops++
      return this.done
    }
    exit() {
      this.emit('exit', 0)
      this.finish(0)
    }
  }
  const original = threads.Worker
  threads.Worker = ControlledWorker as unknown as typeof threads.Worker
  syncBuiltinESMExports()
  t.after(() => {
    threads.Worker = original
    syncBuiltinESMExports()
  })
  return workers
}

function controlledClock() {
  let now = 0
  const tasks = new Map<() => void, number>()
  const clock: Clock = {
    now: () => new Date(now),
    after(ms, run) {
      const task = () => run()
      tasks.set(task, now + ms)
      return () => {
        tasks.delete(task)
      }
    }
  }
  return {
    clock,
    async tick(ms: number) {
      const target = now + ms
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a - b)[0]
        if (!next || next[1] > target) break
        now = next[1]
        tasks.delete(next[0])
        next[0]()
        await turn()
      }
      now = target
      await turn()
    }
  }
}

test('8: a hung watch is given up without starting another worker until exit', async (t) => {
  const makeWatch = watchFactory()
  const root = temp(t)
  const workers = controlledWorkers(t)
  const workerFile = path.join(root, 'watch.cjs')
  const { watch, ended } = makeWatch(workerFile)
  const { clock, tick } = controlledClock()
  const looks: (readonly string[] | undefined)[] = []
  const drive = driveModule.createDrive({
    clock,
    watch,
    told() {},
    probe: {
      async look(_root, _library, only) {
        looks.push(only)
        return { name: 'Fixture', files: [], place }
      }
    }
  })
  let closed: DriveStatus | undefined
  try {
    drive.open(root, 'library')
    void drive.settle().then((status) => {
      closed = status
    })
    assert.equal(workers.length, 1)
    const first = workers[0]!
    assert.equal(first.file, workerFile)
    assert.deepEqual(first.options.workerData, { lingoCraft: 'drive-watch', root })
    await tick(9999)
    assert.deepEqual(looks, [])
    assert.equal(closed, undefined)
    assert.equal(first.stops, 0)
    await tick(1)
    assert.equal(first.stops, 1)
    assert.deepEqual(closed, { state: 'unknown' })
    const endedPromise = ended()
    let threadGone = false
    void endedPromise.then(() => {
      threadGone = true
    })
    await tick(10_000)
    assert.equal(threadGone, false)
    assert.equal(workers.length, 1)
    assert.deepEqual(looks, [])
    first.exit()
    await endedPromise
    await tick(10_000)
    assert.equal(workers.length, 2, 'a retry can start once the abandoned thread has left')
    assert.deepEqual(looks, [])
    workers[1]!.emit('message', began)
    await turn()
    assert.deepEqual(looks, [undefined])
    assert.deepEqual(drive.status(), { state: 'confirmed', name: 'Fixture' })
  } finally {
    drive.stop()
    for (const worker of workers) worker.exit()
    await ended()
  }
})

test('8: a watch that hangs on restart cannot confirm or leave closing waiting', async (t) => {
  const makeWatch = watchFactory()
  const root = temp(t)
  const workers = controlledWorkers(t)
  const { watch, ended } = makeWatch(path.join(root, 'watch.cjs'))
  const { clock, tick } = controlledClock()
  const confirmed = { state: 'confirmed', name: 'Fixture' } as const
  const unknown = { state: 'unknown' } as const
  const reports: DriveStatus[] = []
  const looks: { only: readonly string[] | undefined; confirm(): void }[] = []
  const drive = driveModule.createDrive({
    clock,
    watch,
    told: (status) => reports.push(status),
    probe: {
      look(_root, _library, only) {
        return new Promise((resolve) => {
          looks.push({ only, confirm: () => resolve({ name: confirmed.name, files: [], place }) })
        })
      }
    }
  })
  const lateWords = (worker: (typeof workers)[number]) => {
    for (const word of words) worker.emit('message', word)
  }
  try {
    drive.open(root, 'library')
    const first = workers[0]!
    first.emit('message', began)
    assert.equal(looks[0]!.only, undefined)
    looks[0]!.confirm()
    await turn()
    assert.deepEqual(reports, [confirmed])

    first.emit('message', 'lost')
    assert.deepEqual(drive.status(), unknown)
    first.exit()
    await tick(10_000)
    assert.equal(workers.length, 2)
    const hung = workers[1]!
    let closing: DriveStatus | undefined
    void drive.settle().then((result) => {
      closing = result
    })
    lateWords(first)
    await tick(9999)
    assert.equal(looks.length, 1)
    assert.equal(hung.stops, 0)
    assert.equal(closing, undefined)
    await tick(1)
    assert.deepEqual(closing, unknown)
    assert.equal(hung.stops, 1)
    lateWords(first)
    lateWords(hung)
    await tick(10_000)
    assert.equal(workers.length, 2, 'the abandoned worker is still alive')
    assert.equal(looks.length, 1)
    assert.deepEqual(reports, [confirmed, unknown])

    hung.exit()
    await tick(10_000)
    assert.equal(workers.length, 3)
    lateWords(hung)
    await tick(1000)
    assert.equal(looks.length, 1, 'late words do not open the new watch')
    workers[2]!.emit('message', began)
    assert.equal(looks.length, 2)
    assert.equal(looks[1]!.only, undefined, 'recovery uses a whole look')
    assert.deepEqual(drive.status(), unknown)
    looks[1]!.confirm()
    await turn()
    assert.deepEqual(reports, [confirmed, unknown, confirmed])
  } finally {
    drive.stop()
    for (const worker of workers) worker.exit()
    await ended()
  }
})

test('8: messages from the watch after stop do not reach the application', async (t) => {
  const makeWatch = watchFactory()
  const root = temp(t)
  const workers = controlledWorkers(t)
  const { watch, ended } = makeWatch(path.join(root, 'watch.cjs'))
  const messages: string[] = []
  const stop = watch(root, {
    began: (observed: string) => messages.push('began ' + observed),
    changed: () => messages.push('changed'),
    lost: () => messages.push('lost')
  })
  const worker = workers[0]!
  try {
    worker.emit('message', began)
    worker.emit('message', 'changed')
    await turn()
    assert.deepEqual(messages, ['began ' + place, 'changed'])
    stop()
    for (const word of words) worker.emit('message', word)
    await turn()
    assert.deepEqual(messages, ['began ' + place, 'changed'])
  } finally {
    stop()
    worker.exit()
    await ended()
  }
})

test('8: a real worker can hang before began while the caller still handles an unrelated callback', async (t) => {
  const makeWatch = watchFactory()
  const root = temp(t)
  const { watch, ended } = makeWatch(path.resolve('tests/fixtures/drive-watch-hang.cjs'))
  const received: string[] = []
  const stop = watch(root, {
    began: () => received.push('began'),
    changed: () => received.push('changed'),
    lost: () => received.push('lost')
  })
  try {
    await until(
      () => existsSync(path.join(root, 'entered')),
      'the worker did not enter its blocking call'
    )
    let callback = false
    setImmediate(() => {
      callback = true
    })
    await turn()
    assert.equal(callback, true)
    assert.deepEqual(received, [])
  } finally {
    stop()
    await ended()
  }
})

for (const mode of ['exit', 'throw']) {
  test('8: a real watch worker that ' + mode + 's reports lost once', async (t) => {
    const makeWatch = watchFactory()
    const root = temp(t, mode)
    const file = path.join(root, 'exit.cjs')
    writeFileSync(
      file,
      "const { parentPort, workerData } = require('node:worker_threads')\n" +
        "if (workerData.lingoCraft !== 'drive-watch') throw Error('unexpected worker kind')\n" +
        'parentPort.postMessage(' +
        JSON.stringify(began) +
        ')\n' +
        (mode === 'throw' ? "throw Error('fixture watcher threw')\n" : '')
    )
    const { watch, ended } = makeWatch(file)
    const messages: string[] = []
    const stop = watch(root, {
      began: (observed: string) => messages.push('began ' + observed),
      changed: () => messages.push('changed'),
      lost: () => messages.push('lost')
    })
    try {
      await until(() => messages.includes('lost'), 'the dead worker did not report loss')
    } finally {
      stop()
      await ended()
    }
    await turn()
    assert.deepEqual(messages, ['began ' + place, 'lost'])
  })
}
