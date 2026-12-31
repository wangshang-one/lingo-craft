import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseEngine } from '../src/main/database/connection'
import { createFolderStore } from '../src/main/database/folder-store'
import { createDiskFiles, createFolder, startVault } from '../src/main/folder'

// Independent databases see the same files immediately. Each pass reads the
// whole folder, even when two saves have the same file size and timestamp.
export function sharedFolder(directory: string) {
  const root = path.join(directory, 'exchange')
  const files = createDiskFiles()
  const now = () => new Date()
  let started = false
  async function folder(engine: DatabaseEngine) {
    if (!started) {
      await mkdir(root)
      assert.ok(await startVault(files, root, engine.status.libraryId))
      started = true
    }
    return createFolder({
      root,
      files,
      images: path.join(directory, engine.status.libraryId, 'objects'),
      now,
      store: createFolderStore(engine, { newId: randomUUID, now })
    })
  }
  async function pass(engine: DatabaseEngine) {
    const report = await (await folder(engine)).pass({ full: true })
    assert.equal(report.state, 'ours')
    assert.equal(report.waiting, 0)
    return report
  }
  return { root, folder, pass }
}

// Order saves across both computers even on a coarse system clock.
export function testClock() {
  let time = Date.now()
  return () => new Date((time += 1000))
}
