import assert from 'node:assert/strict'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, open, truncate } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { put, withWorld } from './folder-support'
import { bytesAt, unchanged } from './library-support'

const windows = { skip: process.platform !== 'win32' }

test('LF1 take: a writer prevents take, a sharing reader permits it', windows, () =>
  withWorld(async ({ directory }) => {
    const file = path.join(directory, 'source.jsonl')
    await put(file, 'first line\n')
    const { take } = createDiskFiles()
    const writer = await open(file, 'a')
    try {
      assert.equal(await take(file, () => assert.fail('no exclusive comparison')), 'busy')
      await writer.writeFile('second line\n')
    } finally {
      await writer.close()
    }
    const reader = await open(file, 'r')
    let compared = 0
    try {
      assert.equal(
        await take(file, (bytes) => {
          compared++
          assert.ok(bytes instanceof Uint8Array)
          assert.deepEqual(Buffer.from(bytes), Buffer.from('first line\nsecond line\n'))
          return true
        }),
        'removed'
      )
      assert.equal(await reader.readFile('utf8'), 'first line\nsecond line\n')
    } finally {
      await reader.close()
    }
    assert.equal(compared, 1)
    assert.equal(await bytesAt(file), null)
  })
)

test(
  'LF1 take: an append before take invalidates proof and a rename during take cannot replace it',
  windows,
  () =>
    withWorld(async ({ directory }) => {
      const file = path.join(directory, 'source.jsonl')
      const incoming = path.join(directory, 'incoming.jsonl')
      const renamed = path.join(directory, 'renamed.jsonl')
      await put(file, 'known\n')
      await put(incoming, 'drive replacement\n')
      await appendFile(file, 'append before the handle\n')
      let compared = 0
      const { take } = createDiskFiles()
      assert.equal(
        await take(file, (bytes) => {
          compared++
          assert.ok(bytes instanceof Uint8Array)
          assert.deepEqual(Buffer.from(bytes), Buffer.from('known\nappend before the handle\n'))
          assert.throws(() => renameSync(incoming, file), /EPERM|EACCES|EBUSY/)
          assert.throws(() => renameSync(file, renamed), /EPERM|EACCES|EBUSY/)
          assert.throws(() => writeFileSync(file, 'late write'), /EPERM|EACCES|EBUSY/)
          return false
        }),
        'kept'
      )
      assert.equal(compared, 1)
      await unchanged(file, 'known\nappend before the handle\n')
      await unchanged(incoming, 'drive replacement\n')
      assert.equal(existsSync(renamed), false)
      renameSync(incoming, file)
      await unchanged(file, 'drive replacement\n')
    })
)

test(
  'LF1 take: a name recreated just after removal stays and absent or directory paths cannot be removed',
  windows,
  () =>
    withWorld(async ({ directory }) => {
      const file = path.join(directory, 'source.jsonl')
      await put(file, 'accounted for\n')
      let removed = 0
      const { take } = createDiskFiles((step, at) => {
        if (step !== 'taken') return
        assert.equal(at, file)
        removed++
        writeFileSync(file, 'returned by the drive\n', { flag: 'wx' })
      })
      assert.equal(await take(file, () => true), 'removed')
      assert.equal(removed, 1)
      await unchanged(file, 'returned by the drive\n')
      const missing = path.join(directory, 'absent')
      assert.equal(await take(missing, () => assert.fail('absent input offered')), 'gone')
      await mkdir(missing)
      assert.notEqual(await take(missing, () => assert.fail('directory offered')), 'removed')
      assert.ok(existsSync(missing))
    })
)

test('LF1 take: a file above 64 MiB is compared by its digest and length', windows, () =>
  withWorld(async ({ directory }) => {
    const file = path.join(directory, 'large input')
    const size = 64 * 1024 * 1024 + 1
    await put(file, Buffer.from([42]))
    await truncate(file, size)
    const digest = createHash('sha256').update(Buffer.from([42]))
    const zeroes = Buffer.alloc(1024 * 1024)
    for (let index = 0; index < 64; index++) digest.update(zeroes)
    const expected = { sha256: digest.digest('hex'), size }
    let compared = 0
    assert.equal(
      await createDiskFiles().take(file, (value) => {
        compared++
        assert.deepEqual(value, expected)
        return false
      }),
      'kept'
    )
    assert.equal(compared, 1)
    assert.ok(existsSync(file))
  })
)
