import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState
} from './folder-move-support'

// Case 3: each drive answer and each place, with and without a restart, late returns,
// and the app running from its database while the folder is disabled.
// The parent moves real directories as Dropbox would; the name is a provider stand-in.
test(
  'Look again uses the returned folder while Cancel before naming leaves the source',
  {
    timeout: 25_000
  },
  async () => {
    await withMove('rename', async ({ directory, move, library }) => {
      const parked = path.join(directory, 'arriving')
      const before = await capture(move.from)
      await rename(partOf(move.from), parked)
      await writeChoice(directory, {
        ...(await readChoice(directory)),
        move: { ...move, step: 'tried' }
      })
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        const starting = child.call('start')
        void starting.catch(() => {})
        assert.equal(
          (await child.call<AppState>('wait-state', 'ask')).status.move?.ask?.what,
          'neither'
        )
        await rename(parked, partOf(move.to))
        await child.call('answer', 'again')
        await starting
        const finished = await child.call<AppState>('state')
        assert.equal(finished.status.root, move.to)
        assert.equal(finished.db, library)
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
    })
    await withMove(
      'copy',
      async ({ directory, move }) => {
        const before = await capture(move.from)
        await processFor({ directory, mode: 'app', points: ['made:1'] }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          await child.event('made:1')
          const state = await child.call<AppState>('state')
          assert.equal(state.status.move?.to, move.to)
          assert.equal(state.db, null)
          const cancelling = child.call('answer', 'cancel')
          void cancelling.catch(() => {})
          // IPC delivers the cancel message before the release of the paused MoveStep.
          child.continue('made:1')
          await cancelling
          await starting
          const finished = await child.call<AppState>('state')
          assert.equal(finished.status.root, move.from)
          assert.deepEqual(finished.status.moved, { kind: 'kept', why: 'cancelled' })
          await child.call('close')
          await child.exit()
        })
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { release: true }
    )
  }
)

for (const place of ['to', 'from', 'both', 'neither'] as const) {
  for (const answer of ['out', 'back'] as const) {
    test('drive answer ' + answer + ' with the library at ' + place, { timeout: 19_000 }, () =>
      withMove(
        'rename',
        async ({ directory, move, library }) => {
          const parked = path.join(directory, 'with-drive')
          const marker = partOf(move.from, 'vault.json')
          await put(partOf(move.from, 'only.txt'), 'the only text')
          const before = await capture(move.from)
          const drive = [{ root: move.from, name: 'Dropbox', place: 'old-account' }]
          await processFor(
            { directory, mode: 'core', drive, points: ['renamed:1'] },
            async (child) => {
              await child.event('renamed:1')
              await child.kill()
            }
          )
          if (place === 'from') await rename(partOf(move.to), partOf(move.from))
          if (place === 'both') {
            await mark(move.from, library)
            await put(partOf(move.from, 'late.txt'), 'another computer edited this place')
          }
          if (place === 'neither') await rename(partOf(move.to), parked)
          const result = await core({ directory, drive, answer })
          if (place === 'to' && answer === 'out') assert.deepEqual(result, { kind: 'moved' })
          else if (place === 'from' && answer === 'back')
            assert.deepEqual(result, { kind: 'kept', why: 'back' })
          else {
            assert.equal(result.kind, 'ask')
            if (result.kind === 'ask')
              assert.equal(result.what, place === 'both' || place === 'neither' ? place : 'answer')
          }
          if (place === 'both')
            await assertFileBytes(
              partOf(move.from, 'late.txt'),
              'another computer edited this place'
            )
          if (place === 'to' || place === 'neither') await assertFileBytes(marker, null)
          await assertMoveWhole(directory, before, {
            roots: [move.from, move.to],
            extras: [parked]
          })
        },
        { leaves: 'Dropbox' }
      )
    )
  }
}

for (const answer of ['out', 'back'] as const) {
  test('a live answer waits for a late drive change: ' + answer, { timeout: 22_000 }, () =>
    withMove(
      'rename',
      async ({ directory, move, library }) => {
        const parked = path.join(directory, 'with-drive')
        await put(partOf(move.from, 'only.txt'), 'the only text')
        const before = await capture(move.from)
        const drive = [{ root: move.from, name: 'Dropbox', place: 'old-account' }]
        await processFor({ directory, mode: 'app', drive }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          const ask = await child.call<AppState>('wait-state', 'ask')
          assert.equal(ask.status.move?.ask?.what, 'answer')
          assert.equal(ask.status.move?.ask?.drive, 'Dropbox')
          assert.equal(ask.db, null)
          assert.equal(ask.writes, null)
          if (answer === 'out') await rename(partOf(move.to), parked)
          const answering = child.call('answer', answer)
          void answering.catch(() => {})
          await child.call('tick')
          const pending = await child.call<AppState>('state')
          assert.ok(pending.status.move, 'the answer alone cannot end the move')
          assert.equal(pending.db, null)
          if (answer === 'out') await rename(parked, partOf(move.to))
          else await rename(partOf(move.to), partOf(move.from))
          await child.call('tick')
          const ended = await child.call<AppState>('wait-state', 'end')
          assert.equal(ended.status.root, answer === 'out' ? move.to : move.from)
          assert.equal(ended.db, library)
          await answering
          await starting
          await child.call('close')
          await child.exit()
        })
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { leaves: 'Dropbox' }
    )
  )
}

test(
  'drive returns before any answer; restart opens the source and does not rename again',
  { timeout: 23_000 },
  () =>
    withMove(
      'rename',
      async ({ directory, move, library }) => {
        await put(partOf(move.from, 'only.txt'), 'the only text')
        const before = await capture(move.from)
        const drive = [{ root: move.from, name: 'Dropbox', place: 'old-account' }]
        await processFor({ directory, mode: 'app', drive }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          assert.equal((await child.call<AppState>('wait-state', 'ask')).db, null)
          await child.kill()
        })
        await rename(partOf(move.to), partOf(move.from))
        await processFor({ directory, mode: 'app', drive }, async (child) => {
          await child.event('ready')
          await child.call('open')
          const ended = await child.call<AppState>('state')
          assert.equal(ended.status.root, move.from)
          assert.equal(ended.db, library)
          assert.deepEqual(ended.status.moved, { kind: 'kept', why: 'back' })
          await child.call('close')
          await child.exit()
        })
        await assertFileBytes(partOf(move.to, 'only.txt'), null)
        assert.equal(
          (await assertMoveWhole(directory, before, { roots: [move.from, move.to] })).move,
          undefined
        )
      },
      { leaves: 'Dropbox' }
    )
)

test(
  'open without folder allows local edits but runs no pass even after the folder returns',
  {
    timeout: 23_000
  },
  () =>
    withMove(
      'rename',
      async ({ directory, move, library }) => {
        const parked = path.join(directory, 'with-drive')
        await put(partOf(move.from, 'only.txt'), 'the only text')
        const before = await capture(move.from)
        await rename(partOf(move.from), parked)
        await writeChoice(directory, {
          ...(await readChoice(directory)),
          move: { ...move, step: 'tried' }
        })
        const drive = [{ root: move.from, name: 'Dropbox', place: 'old-account' }]
        await processFor({ directory, mode: 'app', drive }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          const ask = await child.call<AppState>('wait-state', 'ask')
          assert.equal(ask.status.move?.ask?.what, 'neither')
          assert.equal(ask.db, null)
          await child.call('answer', 'without')
          await starting
          const disabled = await child.call<AppState>('state')
          assert.equal(disabled.db, library)
          assert.equal(disabled.writes, null)
          await child.call('word', '次回までローカル')
          await rename(parked, partOf(move.from))
          await child.call('tick')
          const returned = await child.call<AppState>('state')
          assert.equal(returned.writes, null)
          assert.equal(returned.status.report, disabled.status.report)
          assert.equal((await capture(move.from)).size, before.size)
          await child.call('close')
          await child.exit()
        })
        assert.equal(
          (await assertMoveWhole(directory, before, { roots: [move.from, move.to] })).move?.step,
          'tried'
        )
      },
      { leaves: 'Dropbox' }
    )
)
