import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, assertTreeBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  processFor,
  readChoice,
  withMove,
  writeChoice
} from './folder-move-support'

// Case 1: all rows of the rename table, actual folder numbers, one rename per order,
// real kills on either side of tried/renamed, and the occupied, busy and online-only cases.
// The app suite covers the final record boundary and the chosen root.
const file = 'files/鍵.pdf'
const content = '%PDF-1.7 only copy'

for (const at of ['before', 'tried', 'renamed']) {
  test('rename restart after killing at ' + at, { timeout: 20_000 }, () =>
    withMove('rename', async ({ directory, move }) => {
      await put(partOf(move.from, file), content)
      const before = await capture(move.from)
      await processFor({ directory, mode: 'core', points: [at] }, async (child) => {
        await child.event(at + ':1')
        const recorded = await readChoice(directory)
        assert.equal(recorded.root, move.from)
        assert.equal(recorded.move?.step, at === 'before' ? 'begun' : 'tried')
        await assertFileBytes(partOf(at === 'renamed' ? move.to : move.from, file), content)
        await child.kill()
      })
      const result = await core({ directory })
      assert.equal(result.kind, at === 'tried' ? 'kept' : 'moved')
      await assertFileBytes(partOf(at === 'tried' ? move.from : move.to, file), content)
      await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
    })
  )
}

for (const row of [
  'to',
  'from',
  'both',
  'neither',
  'unreadable',
  'same-marker',
  'foreign'
] as const) {
  test('tried rename: ' + row, { timeout: 16_000 }, () =>
    withMove('rename', async ({ directory, move, library }) => {
      const real = partOf(move.from)
      const next = partOf(move.to)
      const vault = path.join(directory, 'parked-by-drive')
      await put(partOf(move.from, file), content)
      const before = await capture(move.from)
      await writeChoice(directory, {
        ...(await readChoice(directory)),
        move: { ...move, step: 'tried' }
      })
      if (row === 'to' || row === 'both') await rename(real, next)
      if (row === 'both') {
        await mark(move.from, library)
        await put(partOf(move.from, 'other.txt'), 'peer’s only copy')
      }
      if (row === 'neither' || row === 'same-marker') await rename(real, vault)
      if (row === 'same-marker') {
        await mark(move.to, library)
        await put(partOf(move.to, 'other.txt'), 'peer’s only copy')
      }
      if (row === 'foreign') {
        await mark(move.to, randomUUID())
        await put(partOf(move.to, file), 'foreign material')
      }
      const foreign = row === 'foreign' ? await capture(move.to) : undefined
      const result = await core({
        directory,
        // Simulate a read error where a normal test user cannot alter directory permissions.
        faults: row === 'unreadable' ? [{ operation: 'list', file: '/to/?$', code: 'EACCES' }] : []
      })
      if (row === 'to') assert.deepEqual(result, { kind: 'moved' })
      else if (row === 'from' || row === 'foreign')
        assert.deepEqual(result, { kind: 'kept', why: 'back' })
      else {
        assert.equal(result.kind, 'ask')
        if (result.kind === 'ask') {
          if (row === 'both') {
            assert.equal(result.what, 'both')
            assert.deepEqual(
              result.places.map((p: { root: string }) => p.root).sort(),
              [move.from, move.to].sort()
            )
            for (const p of result.places)
              assert.ok(p.changed && Number.isFinite(Date.parse(p.changed)))
          } else if (row !== 'same-marker') assert.equal(result.what, 'neither')
        }
        assert.equal((await readChoice(directory)).root, move.from)
      }
      if (row === 'both' || row === 'same-marker')
        await assertFileBytes(
          partOf(row === 'both' ? move.from : move.to, 'other.txt'),
          'peer’s only copy'
        )
      if (foreign) await assertTreeBytes(await capture(move.to), foreign)
      await assertMoveWhole(directory, before, { roots: [move.from, move.to], extras: [vault] })
    })
  )
}

test('a target taken just after the tried record is preserved', { timeout: 16_000 }, () =>
  withMove('rename', async ({ directory, move }) => {
    await put(partOf(move.from, file), content)
    const before = await capture(move.from)
    const result = await core({ directory, points: ['tried'] }, async (child) => {
      await child.event('tried:1')
      await put(partOf(move.to, 'peer.txt'), 'just arrived at target')
      child.continue('tried:1')
    })
    assert.notEqual(result.kind, 'moved')
    await assertFileBytes(partOf(move.to, 'peer.txt'), 'just arrived at target')
    await assertFileBytes(partOf(move.from, file), content)
    await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
  })
)

test(
  'a real Windows sharing refusal leaves the library at its source',
  {
    skip: process.platform !== 'win32',
    timeout: 25_000
  },
  () =>
    withMove('rename', async ({ directory, move }) => {
      // Hold the directory itself: Windows allows a parent rename with some kinds of open file.
      const before = await capture(move.from)
      const { withHeldMoveDirectory } = await import('./folder-move-support')
      await withHeldMoveDirectory(partOf(move.from), async () => {
        const { moveNew } = await import('../src/main/drive/windows')
        assert.equal(moveNew(partOf(move.from), partOf(move.to)), 32, 'Windows denies the rename')
        const result = await core({ directory })
        assert.deepEqual(result, { kind: 'kept', why: 'busy' })
      })
      await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
    })
)

test(
  'online refusal fetches only the online file and retries once; drive putback never retries',
  {
    timeout: 22_000
  },
  () =>
    withMove(
      'rename',
      async ({ directory, move }) => {
        await put(partOf(move.from, file), content)
        const resident = ['files/local.pdf', 'notes/local.json']
        for (const name of resident) await put(partOf(move.from, name), 'already here')
        const before = await capture(move.from)
        const drive = [{ root: move.from, name: 'Dropbox', place: 'dropbox-account-one' }]
        // Windows ERROR_FILE_OFFLINE and the online attribute are synthetic; the file read and
        // successful native rename are real. The live hydration check belongs to the trial.
        await processFor(
          {
            directory,
            mode: 'core',
            drive,
            renameError: 4350,
            online: '鍵.pdf',
            points: ['renamed']
          },
          async (child) => {
            await child.event('renamed:1')
            const reads = new Map(await child.call<[string, number][]>('disk-reads'))
            assert.equal(reads.get(partOf(move.from, file)), 1, 'only the placeholder is fetched')
            for (const name of resident)
              assert.equal(reads.get(partOf(move.from, name)) ?? 0, 0, name)
            assert.equal(await child.call('rename-attempts'), 2)
            const recorded = await readChoice(directory)
            assert.equal(recorded.move?.step, 'tried')
            await child.kill()
          }
        )
        await rename(partOf(move.to), partOf(move.from))
        assert.deepEqual(await core({ directory, drive }), { kind: 'kept', why: 'back' })
        await assertFileBytes(partOf(move.from, file), content)
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { leaves: 'Dropbox' }
    )
)

test(
  'an actual rename refusal for another volume is never converted to a copy',
  { timeout: 16_000 },
  () =>
    withMove('copy', async ({ directory, move }) => {
      await put(partOf(move.from, file), content)
      const before = await capture(move.from)
      await writeChoice(directory, {
        ...(await readChoice(directory)),
        move: { ...move, way: 'rename' }
      })
      // ERROR_NOT_SAME_DEVICE is supplied on the one-volume fallback. On two volumes the native
      // rename itself supplies the refusal.
      const { numberOf } = await import('./folder-move-support')
      const same =
        (await numberOf(move.from)).split(':')[0] === (await numberOf(move.to)).split(':')[0]
      assert.equal((await core({ directory, renameError: same ? 17 : undefined })).kind, 'kept')
      await assertFileBytes(partOf(move.from, file), content)
      assert.deepEqual(await import('node:fs/promises').then((fs) => fs.readdir(move.to)), [])
      await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
    })
)
