import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import disk from 'node:fs/promises'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  type FSWatcher
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import {
  createDrive,
  createProbe,
  createWatch,
  watchFolder,
  type Watch,
  type Watching
} from '../src/main/drive'
import { look, placeOf, type System } from '../src/main/drive/look'
import type { Clock } from '../src/main/folder-app'
import type { DriveStatus } from '../src/shared/contracts/folder'

// Node 24.19 ends with an assertion of libuv when a folder is watched by its short name (`LONGNA~1`),
// and TEMP can be one. Electron is built without it.
const temp = realpathSync.native(os.tmpdir())

function watchEnd(watching: ReturnType<typeof watchFolder>) {
  return typeof watching === 'function' ? watching : () => watching.end()
}

const realWatch: Watch = (root, told) => {
  const watching = watchFolder(root, told)
  // Allow behavioral tests to reach their assertions on the previous implementation too.
  told.began(typeof watching === 'function' ? 'old watch' : watching.place)
  return watchEnd(watching)
}

async function until(ready: () => boolean, message = 'the real dependency did not report back') {
  const deadline = Date.now() + 20_000
  while (!ready()) {
    assert.ok(Date.now() < deadline, message)
    await delay(20)
  }
}

function watchedFiles(t: TestContext) {
  const fixture = mkdtempSync(path.join(temp, 'lingo-drive-watch-loss-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const root = path.join(fixture, 'chosen')
  const library = randomUUID()
  const app = path.join(root, 'Lingo Craft')
  const records = path.join(app, 'learning', 'words')
  mkdirSync(records, { recursive: true })
  writeFileSync(path.join(app, 'vault.json'), JSON.stringify({ layout: 2, library }))
  return { fixture, root, app, records, library }
}

function manualClock() {
  let now = 0
  const timers = new Map<() => void, number>()
  const clock: Clock = {
    now: () => new Date(now),
    after(ms, run) {
      const timer = () => run()
      timers.set(timer, now + ms)
      return () => {
        timers.delete(timer)
      }
    }
  }
  return {
    clock,
    async tick(ms: number) {
      now += ms
      for (const [run, due] of [...timers]) {
        if (due > now || !timers.delete(run)) continue
        run()
        await turn()
      }
    }
  }
}

function deletionReports() {
  // The fixture has four descendants inside the program directory. Allow eight
  // changes for their removal and incidental notifications before the first loss.
  const maxChanges = 8
  let beforeLoss = 0
  let afterLoss = 0
  let losses = 0
  return {
    changed() {
      if (losses) afterLoss++
      else beforeLoss++
    },
    lost() {
      losses++
    },
    async remove(directory: string) {
      assert.equal(losses, 0, 'the watch must still be active before deletion')
      rmSync(directory, { recursive: true })
      await until(
        () => losses > 0 || beforeLoss > maxChanges,
        'deleting the watched directory did not report loss'
      )
      assert.ok(
        beforeLoss <= maxChanges,
        `got ${beforeLoss} changes before loss (maximum ${maxChanges})`
      )
      // Let Windows deliver any queued or repeated notifications without
      // ending the direct watch from the test.
      await delay(250)
      assert.equal(losses, 1, 'deletion must report exactly one loss')
      assert.equal(afterLoss, 0, 'changes must stop at the first loss')
    }
  }
}

const windowsWatch = {
  skip: process.platform !== 'win32' && 'SKIP: the fixture uses Windows watch behavior'
}

for (const what of ['the chosen folder', 'the program directory alone']) {
  test(
    '8: removing ' + what + ' reports one real Windows watch loss without a flood',
    windowsWatch,
    async (t) => {
      const { root, app } = watchedFiles(t)
      const reports = deletionReports()
      const { end } = watchFolder(root, reports)
      try {
        await reports.remove(what === 'the chosen folder' ? root : app)
      } finally {
        end()
      }
    }
  )
}

test(
  '8: the real watch thread reports the chosen folder deletion without flooding the main thread',
  windowsWatch,
  async (t) => {
    const { fixture, root } = watchedFiles(t)
    const { build } = await import('vite')
    const workerFile = path.join(fixture, 'drive-worker.cjs')
    await build({
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      build: {
        ssr: path.resolve('src/main/drive/worker.ts'),
        outDir: fixture,
        emptyOutDir: false,
        rollupOptions: { output: { format: 'cjs', entryFileNames: path.basename(workerFile) } }
      }
    })
    const { watch, ended } = createWatch(workerFile)
    let beginnings = 0
    const reports = deletionReports()
    const stop = watch(root, {
      began() {
        beginnings++
      },
      changed: reports.changed,
      lost() {
        reports.lost()
        // The main state machine also ends the watch on loss.
        stop()
      }
    })
    try {
      await until(() => beginnings > 0, 'the bundled watch worker did not start')
      await reports.remove(root)
      assert.equal(beginnings, 1)
    } finally {
      stop()
      await ended()
    }
  }
)

test(
  '8: a real Windows watch reports loss after its notification buffer overflows',
  {
    skip:
      process.platform !== 'win32' && 'SKIP: the fixture overflows a Windows notification buffer'
  },
  async (t) => {
    const { root, records } = watchedFiles(t)
    let changed = false
    let lost = false
    const stop = watchEnd(
      watchFolder(root, {
        changed: () => {
          changed = true
        },
        lost: () => {
          lost = true
        }
      })
    )
    try {
      writeFileSync(path.join(records, '2026-12.jsonl'), 'warm-up')
      await until(() => changed)
      assert.equal(lost, false, 'the watch was working before the burst')
      // Synchronous changes keep the event-loop thread from draining notifications.
      // With 3,000 long names the real Windows watcher produced a null filename.
      for (let index = 0; index < 3000; index++) {
        const name = 'burst-' + index + '-' + 'x'.repeat(100) + '.jsonl'
        writeFileSync(path.join(records, name), '')
      }
      await until(() => lost, 'the adapter did not report the overflow')
    } finally {
      stop()
    }
  }
)

test(
  '8: closing cannot reuse confirmation after the chosen drive mapping goes away',
  {
    skip: process.platform !== 'win32' && 'SKIP: this fixture requires Windows subst'
  },
  async (t) => {
    const { root, library } = watchedFiles(t)
    const { load } = await import('koffi')
    const kernel = load('kernel32.dll')
    let occupied: number
    try {
      occupied = Number(kernel.func('uint32_t __stdcall GetLogicalDrives()')())
      assert.notEqual(occupied, 0)
    } finally {
      kernel.unload()
    }
    const free = Array.from({ length: 23 }, (_, index) => 25 - index).find(
      (index) => (occupied & (1 << index)) === 0
    )
    if (free === undefined) return t.skip('Windows has no unused drive letter')
    const letter = String.fromCharCode(65 + free) + ':'
    const subst = (args: string[]) =>
      spawnSync('subst.exe', [letter, ...args], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000
      })
    const setup = subst([root])
    if (setup.error) throw setup.error
    if (setup.status !== 0)
      return t.skip('subst refused the temporary mapping: ' + (setup.stderr || setup.stdout).trim())
    let mapped = true
    function drop() {
      if (!mapped) return
      const result = subst(['/d'])
      assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout)
      mapped = false
    }
    let stop: (() => void) | undefined
    try {
      const alias = letter + path.sep
      const drive = createDrive({
        clock: {
          now: () => new Date(),
          after(ms, run) {
            const timer = setTimeout(run, ms)
            return () => clearTimeout(timer)
          }
        },
        watch: realWatch,
        told() {},
        probe: {
          async look(root, library, only) {
            return look(
              { drive: () => ({ name: 'Fixture' }), ask: () => 'confirmed' },
              root,
              library,
              only
            )
          }
        }
      })
      stop = () => drive.stop()
      drive.open(alias, library)
      await until(
        () => drive.status().state === 'confirmed',
        'the mapped drive was never confirmed'
      )
      drop()
      // Windows can keep a watch on the physical directory without reporting the unmapped name.
      assert.deepEqual(await drive.settle(), { state: 'unknown' })
    } finally {
      try {
        stop?.()
      } finally {
        drop()
      }
    }
  }
)

for (const event of ['error', 'null filename'] as const) {
  test('8: fs.watch ' + event + ' means loss at the adapter boundary', (t) => {
    const { root } = watchedFiles(t)
    const watchers: FSWatcher[] = []
    const mock = t.mock.method(fs, 'watch', (...args: unknown[]) => {
      const watcher = new EventEmitter() as FSWatcher
      watcher.close = () => {
        watcher.emit('close')
      }
      const listener = args.at(-1)
      if (typeof listener === 'function')
        watcher.on('change', listener as (...args: unknown[]) => void)
      watchers.push(watcher)
      return watcher
    })
    syncBuiltinESMExports()
    let stop: (() => void) | undefined
    try {
      const reports: string[] = []
      stop = watchEnd(
        watchFolder(root, {
          changed: () => reports.push('changed'),
          lost: () => reports.push('lost')
        })
      )
      assert.ok(watchers.length > 0, 'watchFolder uses the fs.watch entry point')
      const watcher = watchers[0]!
      if (event === 'error')
        watcher.emit('error', Object.assign(new Error('watch error'), { code: 'EPERM' }))
      else watcher.emit('change', 'change', null)
      assert.deepEqual(reports, ['lost'])
    } finally {
      try {
        stop?.()
      } finally {
        mock.mock.restore()
        syncBuiltinESMExports()
      }
    }
  })
}

test('8: real recursive watching sees an append, a new file and replacement in an existing directory', async () => {
  const root = mkdtempSync(path.join(temp, 'lingo-drive-watch-'))
  try {
    const library = randomUUID()
    const records = path.join(root, 'Lingo Craft', 'learning', 'words')
    const computer = randomUUID()
    const file = path.join(records, `2026-12.${computer}.jsonl`)
    const staging = path.join(root, 'staging')
    mkdirSync(records, { recursive: true })
    writeFileSync(
      path.join(root, 'Lingo Craft', 'vault.json'),
      JSON.stringify({ layout: 2, library })
    )
    writeFileSync(file, 'first')
    writeFileSync(staging, 'replacement')
    // Reopen the watch for each operation: queued notifications for one mutation
    // cannot satisfy the assertion about the next one.
    for (const change of [
      () => writeFileSync(file, ' appendix', { flag: 'a' }),
      () => writeFileSync(path.join(records, `2026-11.${computer}.jsonl`), 'new file'),
      () => renameSync(staging, file)
    ]) {
      let changed = false
      let lost = false
      const stop = watchEnd(
        watchFolder(root, {
          changed: () => {
            changed = true
          },
          lost: () => {
            lost = true
          }
        })
      )
      try {
        change()
        await until(() => changed || lost)
        assert.equal(lost, false)
        assert.equal(changed, true)
      } finally {
        stop()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const method of ['native parent exchange', 'root redirected at the adapters']) {
  test(
    '8: a real watch cannot confirm a look at the new directory (B-Y1, ' + method + ')',
    async (t) => {
      const fixture = mkdtempSync(path.join(temp, 'lingo-drive-rebound-'))
      t.after(() => rmSync(fixture, { recursive: true, force: true }))
      const library = randomUUID()
      const relative = path.join('Lingo Craft', 'vault.json')
      const marker = JSON.stringify({ layout: 2, library })
      const versions = new Map(
        ['old', 'new', 'old 1', 'old 2', 'new pending'].map(
          (label, index) => [label, marker + ' '.repeat(index)] as const
        )
      )
      const first = path.join(fixture, 'first', 'chosen')
      const second = path.join(fixture, 'second', 'chosen')
      for (const [folder, bytes] of [
        [first, 'old'],
        [second, 'new']
      ] as const) {
        mkdirSync(path.join(folder, 'Lingo Craft'), { recursive: true })
        writeFileSync(path.join(folder, relative), versions.get(bytes)!)
      }
      const alias = path.join(fixture, 'alias')
      const redirected = method === 'root redirected at the adapters'
      const junction = !redirected && process.platform === 'win32'
      // Windows keeps the watched directory open. Swap a junction above it so
      // both watches stay on the original target while resolution goes elsewhere.
      if (junction) {
        try {
          symlinkSync(path.dirname(first), alias, 'junction')
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException
          if (code === 'EPERM' || code === 'EACCES')
            return t.skip('Windows refused to create the test junction')
          throw error
        }
      }
      const root = junction ? path.join(alias, 'chosen') : first
      let target = root
      const moved = path.join(fixture, 'previous')
      function exchange() {
        if (redirected) {
          // The adapter changes only resolution to a real directory. The real
          // watch and ensuing writes stay on A, just as with a native junction swap.
          target = second
          return first
        }
        if (junction) {
          renameSync(alias, moved)
          symlinkSync(path.dirname(second), alias, 'junction')
          return first
        }
        renameSync(first, moved)
        renameSync(second, first)
        return moved
      }

      // The former watcher captured A on the first change, then asked about B
      // on the second. Hold those answers in that order, without replacing
      // fs.watch or the statSync and file reads of the actual look.
      const release: (() => void)[] = []
      const query = t.mock.method(
        disk,
        'stat',
        new Proxy(disk.stat, {
          apply(original, receiver, args) {
            if (args[0] !== path.join(root, 'Lingo Craft'))
              return Reflect.apply(original, receiver, args)
            const identity = Reflect.apply(fs.statSync, fs, [
              path.join(target, 'Lingo Craft'),
              args[1]
            ])
            return new Promise((resolve) => release.push(() => resolve(identity)))
          }
        })
      )
      syncBuiltinESMExports()
      const { clock, tick } = manualClock()
      const seen: string[] = []
      const scopes: (readonly string[] | undefined)[] = []
      const reports: DriveStatus[] = []
      const confirmed = { state: 'confirmed', name: 'Fixture' }
      const unknown = { state: 'unknown' }
      const system: System = {
        drive: () => ({ name: 'Fixture' }),
        ask(file) {
          const bytes = readFileSync(file, 'utf8')
          const version = [...versions].find(([, written]) => written === bytes)?.[0]
          assert.ok(version)
          seen.push(version)
          return version === 'new pending' ? 'unconfirmed' : 'confirmed'
        }
      }
      let changes = 0
      let starts = 0
      let stops = 0
      const drive = createDrive({
        clock,
        watch(_root, told) {
          starts++
          const stop = realWatch(target, {
            ...told,
            changed() {
              changes++
              told.changed()
            }
          })
          return () => {
            stops++
            stop()
          }
        },
        told: (status) => reports.push(status),
        probe: {
          async look(_root, library, only) {
            scopes.push(only)
            return look(system, target, library, only)
          }
        }
      })
      try {
        drive.open(root, library)
        await turn()
        assert.deepEqual(drive.status(), confirmed)
        assert.deepEqual(seen, ['old'])
        writeFileSync(path.join(first, relative), versions.get('old 1')!)
        await until(() => changes > 0)
        assert.deepEqual(drive.status(), unknown)
        const previous = exchange()
        const before = changes
        writeFileSync(path.join(previous, relative), versions.get('old 2')!)
        await until(
          () => changes > before,
          'the original directory did not report its second write'
        )
        assert.equal(starts, 1)
        assert.equal(stops, 0, 'the exchange did not deliver a loss notification')
        release.shift()?.()
        await turn()

        await tick(1000)
        assert.deepEqual(seen, ['old', 'new'], 'the real whole look resolved the new target')
        assert.deepEqual(
          reports,
          [confirmed, unknown],
          'the new target cannot borrow the old watch'
        )
        assert.deepEqual(drive.status(), unknown)
        assert.equal(stops, 1)
        assert.deepEqual(await drive.settle(), unknown)
        writeFileSync(path.join(target, relative), versions.get('new pending')!)
        await tick(9999)
        assert.equal(starts, 1)
        await tick(1)
        assert.equal(starts, 2)
        assert.deepEqual(scopes, [undefined, undefined, undefined])
        assert.deepEqual(seen, ['old', 'new', 'new pending'])
        assert.deepEqual(drive.status(), { state: 'unconfirmed', name: 'Fixture', files: 1 })
      } finally {
        drive.stop()
        for (const answer of release.splice(0)) answer()
        await turn()
        query.mock.restore()
        syncBuiltinESMExports()
      }
    }
  )
}

test('7, 8: aborting a hung real worker lets the next question start a different worker', async () => {
  const root = mkdtempSync(path.join(temp, 'lingo-drive-worker-'))
  const file = path.join(root, 'hang.cjs')
  const log = file + '.started'
  try {
    copyFileSync(path.resolve('tests/fixtures/drive-worker-hang.cjs'), file)
    const probe = createProbe(file)
    const started = () => {
      try {
        return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return []
      }
    }
    const abort = new AbortController()
    // An abort may reject or return unknown. The interface promises abandonment,
    // so the next invocation must start even if the abandoned promise stays pending.
    void probe.look(root, 'library', undefined, abort.signal).catch(() => undefined)
    try {
      await until(() => started().length === 1)
    } finally {
      abort.abort()
    }
    const next = new AbortController()
    void probe.look(root, 'library', undefined, next.signal).catch(() => undefined)
    try {
      await until(() => started().length === 2)
      assert.notEqual(started()[0], started()[1])
    } finally {
      next.abort()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

for (const question of [1, 2]) {
  test('8: the probe abandons a real look hung at directory question ' + question, async (t) => {
    const { root, library } = watchedFiles(t)
    const hold = path.join(root, 'probe-hold')
    writeFileSync(hold, String(question))
    const journal = path.join(root, 'probe-events')
    const events = () =>
      existsSync(journal)
        ? (readFileSync(journal, 'utf8')
            .split('\n')
            .slice(0, -1)
            .map((line) => JSON.parse(line)) as { threadId: number; step: string }[])
        : []

    const workers = new Set<Worker>()
    const send = Worker.prototype.postMessage
    const mock = t.mock.method(
      Worker.prototype,
      'postMessage',
      function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
        workers.add(this)
        send.apply(this, args)
      }
    )
    const real = createProbe(path.resolve('tests/fixtures/drive-probe-identity.cjs'))
    const { clock, tick } = manualClock()
    let watcher: Watching | undefined
    const signals: AbortSignal[] = []
    const reports: DriveStatus[] = []
    const drive = createDrive({
      clock,
      watch(_root, told) {
        watcher = told
        return () => {}
      },
      probe: {
        look(root, library, only, signal) {
          signals.push(signal)
          return real.look(root, library, only, signal)
        }
      },
      told: (status) => reports.push(status)
    })
    try {
      drive.open(root, library)
      let settled: DriveStatus | undefined
      const closing = drive.settle().then((status) => {
        settled = status
      })
      watcher!.began(placeOf(root))
      await until(() => events().some(({ step }) => step === 'identity ' + question))
      const first = events()
      assert.deepEqual(
        first.map(({ step }) => step),
        question === 1 ? ['identity 1'] : ['identity 1', 'file', 'identity 2']
      )
      let callbackRan = false
      setImmediate(() => {
        callbackRan = true
      })
      await turn()
      assert.equal(
        callbackRan,
        true,
        'the caller still handles callbacks while statSync is blocked'
      )
      await tick(9999)
      assert.equal(settled, undefined)
      assert.equal(signals[0]!.aborted, false)
      assert.deepEqual(reports, [])
      await tick(1)
      assert.equal(signals[0]!.aborted, true)
      assert.deepEqual(settled, { state: 'unknown' })
      await closing
      assert.deepEqual(reports, [], 'no result from the abandoned look was published')

      rmSync(hold)
      const next = drive.settle()
      await until(() => reports.length > 0, 'the replacement worker did not answer')
      const confirmed = { state: 'confirmed', name: 'Fixture' }
      assert.deepEqual(await next, confirmed)
      assert.deepEqual(reports, [confirmed])
      const retry = events().slice(first.length)
      assert.deepEqual(
        retry.map(({ step }) => step),
        ['identity 1', 'file', 'identity 2']
      )
      assert.notEqual(retry[0]!.threadId, first[0]!.threadId)
      assert.equal(workers.size, 2)
    } finally {
      drive.stop()
      mock.mock.restore()
      await Promise.all([...workers].map((worker) => worker.terminate()))
    }
  })
}
