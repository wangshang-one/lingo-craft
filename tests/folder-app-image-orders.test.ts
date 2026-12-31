import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { rename, readFile, stat } from 'node:fs/promises'
import { hash } from '../src/main/attachments/files'
import { imagesOf } from './folder-app-images'
import { query, ownOf, withLibrary, type Program } from './folder-app-support'
import { randomFrom, pick, treeOf } from './folder-support'
import { driveSteps, localSteps } from './image-process'
import {
  die,
  paste,
  savePicture,
  shown,
  png,
  objectDir,
  waitingFile,
  type Picture
} from './image-fixtures'

// The ledger comes exclusively from the inputs and successful adoptions, never a list made
// by the application. Check both the names and contents after each transition, including death.
async function inspect(
  p: Program,
  root: string,
  lib: string,
  ledger: Map<string, Buffer>,
  step: string
) {
  const local = await treeOf(objectDir(p, lib))
  const drive = await treeOf(ownOf(root, lib, 'images'))
  for (const [name, bytes] of ledger) {
    const digest = hash(bytes)
    const matches = (found?: Buffer) => found?.length === bytes.length && hash(found) === digest
    const here = local.get(name)?.bytes
    const there = drive.get(digest + '.png')?.bytes
    assert.ok(matches(here) || matches(there), step + ' lost ' + name)
    if (there) assert.ok(matches(there), step + ' changed ' + digest)
  }
}

for (const seed of [206, 937, 1729])
  test('I13 random local saves, deliveries and deaths, seed ' + seed, () =>
    withLibrary(async (p, root, lib) => {
      const random = randomFrom(seed)
      const left = new Map<string, Buffer>()
      const expected = new Map<string, Buffer>()
      const previews = new Map<number, Picture>()
      const picked = new Map<number, Picture>()
      const history: string[] = []
      const db = p.databaseOf(lib)
      const data = [png(1), png(2), png(1), png(3)]
      const keep = (pic: Picture, bytes: Buffer) => {
        assert.equal(pic.asset.revision, hash(bytes))
        const name = path.basename(waitingFile(p, pic))
        expected.set(name, bytes)
        left.set(pic.asset.revision, bytes)
      }
      const check = async (step: string) => {
        history.push(step)
        await inspect(p, root, lib, expected, history.join(', '))
      }
      const actions: string[] = [
        'pass',
        'offline',
        'restart',
        'refuse',
        'pass',
        'drive kill',
        'paste kill',
        'pass'
      ]
      for (let i = 0; i < data.length; i++)
        actions.push('prepare ' + i, 'preview ' + i, 'adopt ' + i, 'save ' + i)
      const queue = [...actions]
      while (queue.length) {
        // Prepare, preview, adopt, then save form a partial order for each picture.
        const legal = queue.filter((candidate) => {
          const [name, index] = candidate.split(' ')
          if (index === 'kill' || index === undefined || name === 'prepare') return true
          return name === 'save'
            ? picked.has(Number(index))
            : previews.has(Number(index)) &&
                (name !== 'adopt' || !queue.includes('preview ' + index))
        })
        assert.ok(legal.length)
        const step = pick(random, legal)
        queue.splice(queue.indexOf(step), 1)
        const [action, value] = step.split(' ')
        const n = Number(value)
        if (action === 'prepare') {
          previews.set(n, await paste(p, data[n], false))
        } else if (action === 'preview' || action === 'adopt' || action === 'save') {
          if (action === 'save') {
            await savePicture(p, picked.get(n)!)
          } else if (action === 'preview') {
            await shown(p, previews.get(n)!, 200, data[n])
          } else {
            const current = previews.get(n)!
            const result = await imagesOf(p).service.api.adopt(current.requestId)
            assert.ok(result.ok)
            picked.set(n, result)
            previews.delete(n)
            keep(result, data[n])
          }
        } else if (step === 'offline') {
          const away = root + '.away'
          await rename(root, away)
          try {
            await p.pass()
            await inspect(p, away, lib, expected, 'offline')
          } finally {
            await rename(away, root)
          }
        } else if (step === 'refuse') {
          const release = p.order(['replace'], '/images/', { code: 'ENOSPC' })
          try {
            await p.pass()
          } finally {
            release()
          }
        } else if (step === 'restart') await p.restart()
        else if (step === 'drive kill' || step === 'paste kill') {
          const bytes = png(seed + history.length)
          const writing = step === 'drive kill'
          if (writing) {
            const pic = await paste(p, bytes)
            keep(pic, bytes)
            await check('before killing a write')
          }
          // Leave the real directory out until closing has finished.
          const away = root + '.away'
          await rename(root, away)
          try {
            await p.close()
          } finally {
            await rename(away, root)
          }
          await check('closed')
          const point = pick(random, writing ? driveSteps : localSteps)
          const before = await query<{ id: string }>(db, 'SELECT id FROM managed_assets')
          await die(p, point, bytes)
          await check('killed at ' + point)
          if (!writing) {
            const accepted = localSteps.indexOf(point) >= localSteps.indexOf('record')
            const rows = await query<{ id: string; revision: string }>(
              db,
              'SELECT id,revision FROM managed_assets'
            )
            const fresh = rows.filter((r) => !before.some((item) => item.id === r.id))
            assert.equal(fresh.length, Number(accepted))
            if (accepted) {
              assert.equal(fresh[0].revision, hash(bytes))
              expected.set(hash(bytes) + '.' + fresh[0].id, bytes)
              left.set(hash(bytes), bytes)
            }
          }
          await check('on disk before reopening')
          await p.open()
        } else await p.pass()
        await check(step)
      }
      for (const death of ['drive kill', 'paste kill'])
        assert.equal(history.filter((item) => item === death).length, 1)
      await p.sent()
      assert.ok(expected.size >= 5)
      await check('finished')
      for (const [revision, bytes] of left) {
        const file = ownOf(root, lib, 'images/' + revision + '.png')
        assert.equal((await stat(file)).size, bytes.length)
        assert.equal(hash(await readFile(file)), revision)
      }
      for (const name of expected.keys())
        assert.equal(existsSync(path.join(objectDir(p, lib), name)), false)
    })
  )
