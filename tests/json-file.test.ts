import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BUSY_TRIES, readJson, writeAtomic } from '../src/main/json-file'

// 0114 review: on Windows a settings file briefly open elsewhere cannot be read or
// replaced (EPERM). Such moments are retried; a file that stays unreadable is an
// error, never an empty file (a save after that would wipe the other settings).

const busy = () => Object.assign(new Error('operation not permitted'), { code: 'EPERM' })

async function folder(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-json-'))
  try {
    await run(directory)
  } finally {
    mock.restoreAll()
    await rm(directory, { recursive: true, force: true })
  }
}

test('a file busy for a moment is still read and replaced', () =>
  folder(async (directory) => {
    const file = path.join(directory, 'settings.json')
    await writeFile(file, '{"url":"https://a.supabase.co","key":"k"}')
    const realRead = fs.readFile
    let reads = 0
    mock.method(fs, 'readFile', (...args: Parameters<typeof fs.readFile>) =>
      ++reads <= 2 ? Promise.reject(busy()) : realRead(...args)
    )
    assert.deepEqual(await readJson(file), { url: 'https://a.supabase.co', key: 'k' })
    mock.restoreAll()

    const realRename = fs.rename
    let renames = 0
    mock.method(fs, 'rename', (...args: Parameters<typeof fs.rename>) =>
      ++renames <= 2 ? Promise.reject(busy()) : realRename(...args)
    )
    await writeAtomic(file, '{"url":"https://b.supabase.co"}')
    assert.equal(renames, 3)
    mock.restoreAll()
    assert.deepEqual(await readJson(file), { url: 'https://b.supabase.co' })
    assert.deepEqual(
      (await readdir(directory)).filter((name) => name.endsWith('.tmp')),
      [],
      'no temporary file left'
    )
  }))

test('a file that stays busy is an error, not an empty file; damaged content reads as empty', () =>
  folder(async (directory) => {
    const file = path.join(directory, 'settings.json')
    await writeFile(file, '{"url":"https://a.supabase.co"}')
    let reads = 0
    mock.method(fs, 'readFile', () => {
      reads++
      return Promise.reject(busy())
    })
    await assert.rejects(readJson(file), /operation not permitted/)
    assert.equal(reads, BUSY_TRIES)
    mock.restoreAll()

    let renames = 0
    mock.method(fs, 'rename', () => {
      renames++
      return Promise.reject(busy())
    })
    await assert.rejects(writeAtomic(file, '{}'), /operation not permitted/)
    assert.equal(renames, BUSY_TRIES)
    mock.restoreAll()
    assert.deepEqual(await readJson(file), { url: 'https://a.supabase.co' }, 'old content kept')

    await writeFile(file, '{ damaged')
    await assert.rejects(readJson(file, true), /Invalid settings file/)
    assert.equal(await fs.readFile(file, 'utf8'), '{ damaged')
    assert.deepEqual(await readJson(file), {})
    assert.deepEqual(await readJson(path.join(directory, 'missing.json')), {})
  }))
