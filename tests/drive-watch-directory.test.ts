import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs, { type FSWatcher } from 'node:fs'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { watchFolder } from '../src/main/drive'
import { placeOf } from '../src/main/drive/look'

test('8: a watch immediately tells every change without asking the directory again', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-directory-'))
  const part = path.join(root, 'Lingo Craft')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(part)
  const lookUp = placeOf?.(root)
  let heard: ((event: string, name: string) => void) | undefined
  let ready = false
  const questions: string[] = []
  const watch = t.mock.method(
    fs,
    'watch',
    (directory: string, _options: unknown, listener: typeof heard) => {
      if (directory === part) heard = listener
      const watcher = new EventEmitter() as FSWatcher
      watcher.close = () => watcher.emit('close')
      return watcher
    }
  )
  const sync = t.mock.method(
    fs,
    'statSync',
    new Proxy(fs.statSync, {
      apply(target, receiver, args) {
        if (ready) questions.push('statSync')
        return Reflect.apply(target, receiver, args)
      }
    })
  )
  const pendingStat = t.mock.method(disk, 'stat', () => {
    questions.push('stat')
    // A post-setup query could hang indefinitely. There is no pending I/O in this stub.
    return new Promise<never>(() => {})
  })
  syncBuiltinESMExports()
  let end: (() => void) | undefined
  try {
    const reports: string[] = []
    const watching = watchFolder(root, {
      changed: () => reports.push('changed'),
      lost: () => reports.push('lost')
    })
    end = typeof watching === 'function' ? watching : () => watching.end()
    assert.ok(heard, 'the recursive watcher is installed')
    ready = true
    heard('change', 'first')
    heard('rename', 'second')
    heard('change', 'third')
    assert.deepEqual(reports, ['changed', 'changed', 'changed'])
    assert.deepEqual(questions, [])
    assert.equal(typeof watching, 'object')
    assert.equal(watching.place, lookUp)
  } finally {
    end?.()
    watch.mock.restore()
    sync.mock.restore()
    pendingStat.mock.restore()
    syncBuiltinESMExports()
  }
})
