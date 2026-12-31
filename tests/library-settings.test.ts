import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createLibrarySettings } from '../src/main/modules/library/settings'

test('device setting handles missing/invalid data and atomically replaces prior settings', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-settings-'))
  const file = path.join(directory, 'library.json')
  try {
    const store = createLibrarySettings(file)
    assert.equal(await store.readRoot(), null)
    await store.writeRoot(directory)
    assert.equal(await store.readRoot(), directory)
    await store.writeRoot(path.join(directory, 'second'))
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      root: path.join(directory, 'second')
    })
    assert.deepEqual(await readdir(directory), ['library.json'])
    await assert.rejects(store.writeRoot('relative/path'))
    assert.equal(await store.readRoot(), path.join(directory, 'second'))
    await writeFile(file, '{broken')
    await assert.rejects(store.readRoot())
    await writeFile(file, JSON.stringify({ root: 42 }))
    await assert.rejects(store.readRoot())
    await writeFile(file, JSON.stringify({ root: 'relative' }))
    await assert.rejects(store.readRoot())
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
