import { assertFileBytes } from './folder-support'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { normalizeRelativePath } from '../src/main/modules/resources'
import { bindLibraryFolder } from '../src/main/modules/library'
import { openEngine } from '../src/main/database/connection'
import { connectDatabase, backupDue } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { backupToSourceFolder } from '../src/main/folder-backup'

// Decisions 23-25: import, the former registration and edition now have library-files tests.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-folder-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function library(directory: string, name: string, join?: string, now = () => new Date()) {
  const engine = await openEngine({
    now,
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  return { engine }
}

test('relative paths are normalized and anything outside the folder is refused', () => {
  const decomposed = 'みんなの日本語/ノート.pdf'.normalize('NFD')
  assert.equal(normalizeRelativePath(decomposed), 'みんなの日本語/ノート.pdf'.normalize('NFC'))
  assert.equal(normalizeRelativePath('教材/第1课.pdf'), '教材/第1课.pdf')
  for (const bad of [
    '',
    '/abs.pdf',
    'C:/x.pdf',
    'a\\b.pdf',
    '../up.pdf',
    'a/../b.pdf',
    'a//b.pdf',
    '.lingo-craft/library.json',
    'dir/.hidden.pdf',
    'x\0.pdf',
    42
  ])
    assert.equal(normalizeRelativePath(bad), null, String(bad))
})

test('a source folder is bound to one library; user files are never touched', () =>
  withTemp(async (folder) => {
    await writeFile(path.join(folder, '我的.pdf'), 'mine')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'bound')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'bound')
    assert.equal(await bindLibraryFolder(folder, 'lib-2'), 'other_library')
    assert.deepEqual((await readdir(folder)).sort(), ['.lingo-craft', '我的.pdf'])
    assert.deepEqual(await readdir(path.join(folder, '.lingo-craft')), ['library.json'])
    await assertFileBytes(path.join(folder, '我的.pdf'), 'mine')
    await writeFile(path.join(folder, '.lingo-craft', 'library.json'), '{broken')
    assert.equal(await bindLibraryFolder(folder, 'lib-1'), 'invalid_marker')
  }))

test('database copies go into the source folder at most daily, per computer', () =>
  withTemp(async (directory) => {
    const day = 24 * 60 * 60 * 1000
    assert.equal(backupDue([], new Date(), day), true)
    assert.equal(
      backupDue(
        ['lingo-craft-20261113T000000Z-abcdef01.sqlite'],
        new Date('2026-11-13T23:00:00Z'),
        day
      ),
      false
    )
    assert.equal(
      backupDue(
        ['lingo-craft-20261113T000000Z-abcdef01.sqlite'],
        new Date('2026-11-14T00:00:01Z'),
        day
      ),
      true
    )
    const { engine } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const folder = path.join(directory, 'source')
    await mkdir(folder)
    try {
      const first = await backupToSourceFolder(client, folder)
      assert.ok(first)
      assert.equal(
        path.dirname(first),
        path.join(folder, '.lingo-craft', 'backups', engine.status.deviceId)
      )
      assert.equal(await backupToSourceFolder(client, folder), null, 'not again the same day')
      const later = await backupToSourceFolder(client, folder, new Date(Date.now() + 2 * day))
      assert.ok(later)
      assert.equal((await readdir(path.dirname(first))).length, 2)
    } finally {
      port1.close()
      engine.close()
    }
  }))
