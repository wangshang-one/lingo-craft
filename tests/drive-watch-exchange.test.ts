import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs, { type FSWatcher } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { watchFolder } from '../src/main/drive'

const PART = 'Lingo Craft'
type Heard = (event: string, name: string | null) => void

function mockWatch(t: TestContext, onWatch: (directory: string, heard: Heard) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-exchange-'))
  const part = path.join(root, PART)
  fs.mkdirSync(part)
  const original = fs.watch
  let stop: (() => void) | undefined
  t.after(() => {
    try {
      stop?.()
    } finally {
      fs.watch = original
      syncBuiltinESMExports()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  fs.watch = ((directory: string, _options: unknown, heard: Heard) => {
    const watcher = new EventEmitter() as FSWatcher
    watcher.close = () => {
      watcher.emit('close')
    }
    onWatch(directory, heard)
    return watcher
  }) as typeof fs.watch
  syncBuiltinESMExports()
  return {
    root,
    part,
    start(told: Parameters<typeof watchFolder>[1]) {
      const watching = watchFolder(root, told)
      stop = typeof watching === 'function' ? watching : () => watching.end()
    }
  }
}

for (const mode of ['A to B', 'A to B to A']) {
  test('8: exchanging Lingo Craft during watch setup loses the watch (' + mode + ')', async (t) => {
    const directories: string[] = []
    let parentEvent: Heard | undefined
    let exchanged = false
    const f = mockWatch(t, (directory, heard) => {
      directories.push(directory)
      if (directory === f.root) {
        parentEvent = heard
        return
      }
      if (directory !== f.part) return
      // Wrap fs.watch rather than relying on a scheduling race. The names
      // really are exchanged while the recursive watch is being attached.
      const original = path.join(f.root, 'old')
      fs.renameSync(f.part, original)
      fs.mkdirSync(f.part)
      exchanged = true
      if (mode === 'A to B to A') {
        fs.renameSync(f.part, path.join(f.root, 'intervening'))
        fs.renameSync(original, f.part)
        // Deliver the queued Windows notifications after A is back, but
        // before watchFolder has returned to announce that it began.
        parentEvent?.('rename', PART)
        parentEvent?.('rename', PART)
      }
      // A to B deliberately supplies no notification. Only the directory
      // identities on either side of setup can detect this exchange.
    })
    const reports: string[] = []
    try {
      f.start({ changed: () => reports.push('changed'), lost: () => reports.push('lost') })
    } catch (error) {
      if (!exchanged || error instanceof assert.AssertionError) throw error
      // Failure to attach is also translated to loss by the watch worker.
      reports.push('lost')
    }
    await turn()
    assert.equal(exchanged, true)
    assert.deepEqual(reports, ['lost'])
    assert.deepEqual(
      directories,
      [f.root, f.part],
      'observe the parent before attaching to its child'
    )
  })
}

test('8: a parent rename event for Lingo Craft loses the watch even if the directory is still the same', async (t) => {
  let parentEvent: Heard | undefined
  const f = mockWatch(t, (directory, heard) => {
    if (directory === f.root) parentEvent = heard
  })
  const reports: string[] = []
  f.start({ changed: () => reports.push('changed'), lost: () => reports.push('lost') })
  await turn()
  assert.ok(parentEvent)
  parentEvent('rename', 'unrelated')
  assert.deepEqual(reports, [])
  parentEvent('rename', PART)
  await turn()
  assert.deepEqual(reports, ['lost'])
})

test('8: the watch worker reports loss and never began when the directory changes during setup', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-worker-exchange-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, PART))
  const worker = new Worker(path.resolve('tests/fixtures/drive-watch-exchange.cjs'), {
    workerData: { lingoCraft: 'drive-watch', root }
  })
  // Observe every message on the wire, including any sent after lost.
  const reports: unknown[] = []
  worker.on('message', (report) => reports.push(report))
  try {
    const code = await new Promise<number>((resolve, reject) => {
      worker.once('exit', resolve)
      worker.once('error', reject)
    })
    assert.equal(code, 0)
    assert.ok(fs.statSync(path.join(root, 'previous')).isDirectory())
    assert.deepEqual(reports, ['lost'])
  } finally {
    await worker.terminate()
  }
})
