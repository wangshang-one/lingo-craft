import assert from 'node:assert/strict'
import childProcess, { type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  beginPackage,
  childRun,
  executable,
  githubRelease,
  hasPartialPackage,
  installedIn,
  inTemp,
  latestPath,
  newest,
  partsFor,
  putFiles,
  running,
  send,
  serve,
  systemTar,
  until,
  updatedFiles,
  zipIn
} from './update-fixture'

function gate() {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

const rmdir = fs.rmdir
let heldCleanup:
  | {
      folder: string
      enter: () => void
      leave: () => void
      waiting: Promise<void>
    }
  | undefined
fs.rmdir = ((folder, done) => {
  const held = heldCleanup
  if (!held || folder !== held.folder) return rmdir(folder, done)
  held.enter()
  void held.waiting.then(() =>
    rmdir(folder, (error) => {
      held.leave()
      done(error)
    })
  )
}) as typeof fs.rmdir

const spawn = childProcess.spawn
let startedTar: ((process: ChildProcess) => void) | undefined
childProcess.spawn = ((...args: unknown[]) => {
  if (!startedTar || args[0] !== systemTar() || !Array.isArray(args[1]) || args[1][0] !== '-x')
    return Reflect.apply(spawn, childProcess, args)
  // Start the actual extractor with an open, empty stdin instead of the completed
  // ZIP, so it cannot finish before stop(). Keep the production spawn options and signal.
  const process = spawn(args[0] as string, ['-x', '-f', '-', '-C', args[1][4]], {
    ...(args[2] as object),
    stdio: ['pipe', 'ignore', 'ignore']
  })
  startedTar(process)
  return process
}) as typeof childProcess.spawn
syncBuiltinESMExports()
const moduleLoaded = import('../src/main/update')

async function withUpdaterFixture(run: (program: string, bytes: Buffer) => Promise<void>) {
  await inTemp(async (root) => {
    const program = await installedIn(root)
    const bytes = await zipIn(root, {
      ...updatedFiles,
      'resources/large.bin': randomBytes(256 * 1024)
    })
    await run(program, bytes)
  })
}

const published = (program: string) => path.join(program, 'app-' + newest)
const absent = (file: string) => assert.rejects(lstat(file), { code: 'ENOENT' })

test('U2 concurrent looks share one release request and publish once', () =>
  withUpdaterFixture(async (program, bytes) => {
    const { createUpdater } = await moduleLoaded
    const release = githubRelease(bytes)
    let first = 0
    await serve(
      (url, response, origin) => {
        if (url === latestPath) first++
        release(url, response, origin)
      },
      async (feed) => {
        const entered = gate()
        const open = gate()
        const updater = createUpdater({
          ...partsFor(program, feed),
          step: async (step) => {
            if (step !== 'before-fetch') return
            entered.release()
            await open.waiting
          }
        })
        const a = updater.look()
        try {
          await withDeadline(entered.waiting)
          const b = updater.look()
          const c = updater.look()
          open.release()
          assert.deepEqual(
            await withDeadline(Promise.all([a, b, c])),
            Array.from({ length: 3 }, () => ({ kind: 'ready', version: newest }))
          )
          assert.equal(first, 1)
        } finally {
          open.release()
          updater.stop()
          await a
        }
      }
    )
  }))

async function withDeadline<T>(work: Promise<T>): Promise<T> {
  const clock = new AbortController()
  try {
    return await Promise.race([
      work,
      delay(10_000, undefined, { signal: clock.signal }).then(() =>
        assert.fail('the updater did not reach the expected point')
      )
    ])
  } finally {
    clock.abort()
  }
}

for (const first of ['look', 'cleanup'] as const) {
  test('U2 ' + first + ' finishes its filesystem work before the other operation starts', () =>
    withUpdaterFixture(async (program, bytes) => {
      const { createUpdater } = await moduleLoaded
      const old = path.join(program, 'app-1.0.0', 'old.txt')
      await putFiles(program, { 'app-1.0.0/old.txt': 'old version' })
      const entered = gate()
      const open = gate()
      const renamed = gate()
      const finishLook = gate()
      const events: string[] = []
      const release = githubRelease(bytes)
      await serve(
        (url, response, origin) => {
          if (url === latestPath) events.push('look asked')
          release(url, response, origin)
        },
        async (feed) => {
          heldCleanup = {
            folder: path.dirname(old),
            enter: () => {
              events.push('cleanup deleting')
              if (first === 'cleanup') entered.release()
            },
            leave: () => events.push('cleanup deleted'),
            waiting: first === 'cleanup' ? open.waiting : Promise.resolve()
          }
          const updater = createUpdater({
            ...partsFor(program, feed),
            step: async (step) => {
              if (step === 'unpacked' && first === 'look') {
                entered.release()
                await open.waiting
              }
              if (step === 'renamed') {
                events.push('look published')
                if (first === 'look') {
                  renamed.release()
                  await finishLook.waiting
                }
              }
            }
          })
          let looking = first === 'look' ? updater.look() : undefined
          let cleaning = first === 'cleanup' ? updater.cleanUp() : undefined
          try {
            await withDeadline(entered.waiting)
            looking ??= updater.look()
            cleaning ??= updater.cleanUp()
            await delay(75)
            const heldEvents = first === 'look' ? ['look asked'] : ['cleanup deleting']
            assert.deepEqual(events, heldEvents)
            open.release()
            if (first === 'look') {
              await withDeadline(renamed.waiting)
              await delay(75)
              assert.deepEqual(events, ['look asked', 'look published'])
              finishLook.release()
            }
            assert.deepEqual(await withDeadline(looking), { kind: 'ready', version: newest })
            await withDeadline(cleaning)
            assert.deepEqual(
              events,
              first === 'look'
                ? ['look asked', 'look published', 'cleanup deleting', 'cleanup deleted']
                : ['cleanup deleting', 'cleanup deleted', 'look asked', 'look published']
            )
            await absent(old)
            assert.ok((await lstat(published(program))).isDirectory())
          } finally {
            open.release()
            finishLook.release()
            updater.stop()
            await Promise.allSettled([looking, cleaning])
            heldCleanup = undefined
          }
        }
      )
    })
  )
}

test('U2 watch reports changes of ready alone and stops reporting after unsubscribe', () =>
  withUpdaterFixture(async (program, bytes) => {
    const { createUpdater } = await moduleLoaded
    const higher = '1.11.0'
    let release = githubRelease(bytes, { version: running })
    await serve(
      (...args) => release(...args),
      async (feed) => {
        const updater = createUpdater(partsFor(program, feed))
        const values: (string | null)[] = []
        const independent: (string | null)[] = []
        const end = updater.watch(() => values.push(updater.ready()))
        const endOther = updater.watch(() => independent.push(updater.ready()))
        try {
          assert.equal(updater.ready(), null)
          assert.deepEqual(await updater.look(), { kind: 'current' })
          assert.deepEqual(values, [])
          release = githubRelease(bytes)
          assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
          assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
          await updater.cleanUp()
          assert.deepEqual(values, [newest])
          end()
          release = githubRelease(bytes, { version: higher })
          assert.deepEqual(await updater.look(), { kind: 'ready', version: higher })
          assert.equal(updater.ready(), higher)
          assert.deepEqual(independent, [newest, higher])
          assert.deepEqual(values, [newest])
        } finally {
          end()
          endOther()
          updater.stop()
        }
      }
    )
  }))

test('U2 a version that was taken away is ready no longer after the next look, also without an answer', () =>
  withUpdaterFixture(async (program, bytes) => {
    const { createUpdater } = await moduleLoaded
    let release = githubRelease(bytes)
    await serve(
      (...args) => release(...args),
      async (feed) => {
        const updater = createUpdater(partsFor(program, feed))
        const values: (string | null)[] = []
        const end = updater.watch(() => values.push(updater.ready()))
        try {
          assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
          await rm(path.join(program, 'app-' + newest), { recursive: true })
          release = (_url, response) => void response.writeHead(404).end()
          assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'no-answer' })
          assert.equal(updater.ready(), null)
          assert.deepEqual(values, [newest, null])
        } finally {
          end()
          updater.stop()
        }
      }
    )
  }))

test('U2 a version that was taken away while GitHub is asked is ready only when it is there again', () =>
  withUpdaterFixture(async (program, bytes) => {
    const { createUpdater } = await moduleLoaded
    const release = githubRelease(bytes)
    let away = false
    await serve(
      (...args) => {
        if (away) fs.rmSync(path.join(program, 'app-' + newest), { recursive: true })
        away = false
        release(...args)
      },
      async (feed) => {
        const updater = createUpdater(partsFor(program, feed))
        try {
          assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
          away = true
          assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
          assert.ok(fs.existsSync(path.join(program, 'app-' + newest, executable)))
        } finally {
          updater.stop()
        }
      }
    )
  }))

for (const when of ['before first byte', 'mid-package', 'stop during request'] as const) {
  test('U2 ' + when + ': the live request ends without publishing', () =>
    withUpdaterFixture(async (program, bytes) => {
      const { createUpdater } = await moduleLoaded
      const entered = gate()
      const disconnected = gate()
      let stall = true
      let heldResponse: ServerResponse | undefined
      const packageAtTag = (response: ServerResponse) => {
        if (!stall) return send(response, bytes)
        heldResponse = response
        response.once('close', disconnected.release)
        if (when === 'mid-package') beginPackage(response, bytes)
        entered.release()
      }
      const silence = 800
      await serve(githubRelease(bytes, { packageAtTag }), async (feed) => {
        const updater = createUpdater({
          ...partsFor(program, feed),
          silence: when === 'stop during request' ? 30_000 : silence
        })
        const began = performance.now()
        const look = updater.look()
        try {
          await withDeadline(entered.waiting)
          if (when === 'mid-package')
            await until('the start of the ZIP was not written during the request', () =>
              hasPartialPackage(path.join(program, 'update'), bytes)
            )
          if (when === 'stop during request') updater.stop()
          assert.deepEqual(await withDeadline(look), { kind: 'failed', reason: 'no-answer' })
          if (when !== 'stop during request') assert.ok(performance.now() - began >= silence)
          await withDeadline(disconnected.waiting)
          await absent(published(program))
          if (when !== 'stop during request') {
            stall = false
            assert.deepEqual(await withDeadline(updater.look()), { kind: 'ready', version: newest })
          }
        } finally {
          updater.stop()
          heldResponse?.destroy()
          await look
        }
      })
    })
  )
}

test('U2 stop ends a live real Windows tar and publishes nothing', () =>
  withUpdaterFixture(async (program, bytes) => {
    const { createUpdater } = await moduleLoaded
    await serve(githubRelease(bytes), async (feed) => {
      const started = gate()
      let tar: ChildProcess | undefined
      let run: ReturnType<typeof childRun> | undefined
      startedTar = (child) => {
        tar = child
        run = childRun(child)
        child.once('spawn', started.release)
      }
      const updater = createUpdater(partsFor(program, feed))
      const look = updater.look()
      try {
        await withDeadline(started.waiting)
        assert.ok(run?.alive(), 'tar is waiting for stdin before stop')
        updater.stop()
        assert.equal((await withDeadline(look)).kind, 'failed')
        await until('stop did not end the actual tar process', () => !run?.alive(), 4_000)
        assert.ok(tar?.signalCode, 'tar was ended while waiting for input')
        await absent(published(program))
      } finally {
        updater.stop()
        startedTar = undefined
        await run?.kill()
        await look
      }
    })
  }))
