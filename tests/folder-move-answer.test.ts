import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { FolderStatus } from '../src/shared/contracts/folder'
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

type MoveStatuses = (NonNullable<FolderStatus['move']> | null)[]

test(
  'Retry and Cancel hide a missing-library question while the next look is out',
  { timeout: 23_000 },
  () =>
    withMove('rename', async ({ directory, move, library }) => {
      const parked = path.join(directory, 'unplugged-source')
      await rename(move.from, parked)
      // Same disk, but exercise the copy branch. A missing source gives it a real question.
      const noted = { ...(await readChoice(directory)), move: { ...move, way: 'copy' as const } }
      await writeChoice(directory, noted)
      await processFor(
        {
          directory,
          mode: 'app',
          faults: [{ operation: 'list', file: '/to$', point: 'look' }]
        },
        async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          const missing = await child.call<AppState>('wait-state', 'ask')
          assert.equal(missing.status.move?.ask?.what, 'neither')
          const checking = { to: move.to, way: 'copy', done: 0, of: 0 }
          for (const answer of ['again', 'cancel'] as const) {
            const before = await child.call<MoveStatuses>('move-statuses')
            const diskPoint = await child.call<string>('pause-next-point', 'disk:look')
            await child.call('answer', answer)
            await child.event(diskPoint)
            assert.deepEqual((await child.call<AppState>('state')).status.move, checking)
            assert.deepEqual(
              (await child.call<MoveStatuses>('move-statuses')).slice(before.length),
              [checking]
            )
            if (answer === 'again') await child.call('answer', 'without') // A stale answer from the old question.
            child.continue(diskPoint)
            const next = await child.call<AppState>('wait-state', 'ask')
            assert.equal(next.status.move?.ask?.what, 'neither')
            assert.equal(next.db, null)
            assert.deepEqual(await readChoice(directory), noted)
          }
          const before = await child.call<MoveStatuses>('move-statuses')
          await child.call('answer', 'without')
          await starting
          const after = (await child.call<MoveStatuses>('move-statuses')).slice(before.length)
          assert.deepEqual(after[0], checking, 'opening locally also withdraws the question')
          assert.equal(after.at(-1), null, 'opening locally publishes a status without a move')
          assert.equal((await child.call<AppState>('state')).db, library)
          assert.deepEqual(await readChoice(directory), noted)
          await child.call('close')
          await child.exit()
        }
      )
    })
)

test('A drive recheck drops Without when neither becomes both', { timeout: 23_000 }, () =>
  withMove(
    'rename',
    async ({ directory, move, library }) => {
      const original = path.join(directory, 'drive-moving-original')
      const other = path.join(directory, 'drive-moving-other')
      await rename(partOf(move.from), original)
      const noted = { ...(await readChoice(directory)), move: { ...move, step: 'tried' as const } }
      await writeChoice(directory, noted)
      await processFor(
        {
          directory,
          mode: 'app',
          auditWrites: directory,
          faults: [{ operation: 'realpath', file: '/to$', point: 'drive-target' }]
        },
        async (child) => {
          await child.event('ready')
          const opened = child.call('start').then(() => null)
          void opened.catch(() => {})
          async function question(what: 'both' | 'neither', point?: string) {
            const waiting = child.call<AppState>('wait-state', point ? 'next-ask' : 'ask')
            if (point) child.continue(point)
            const state = await Promise.race([waiting, opened])
            assert.ok(state, 'a background look must not open the program')
            const ask = state.status.move?.ask
            assert.ok(ask)
            assert.equal(ask.what, what)
            assert.equal(state.db, null)
            assert.equal(state.writes, null)
            assert.deepEqual(await child.call('target-writes'), [])
            assert.deepEqual(await readChoice(directory), noted)
            return ask
          }
          async function pauseAutomaticLook() {
            const point = await child.call<string>('pause-next-point', 'disk:drive-target')
            await child.call('tick', 1000)
            await child.event(point)
            return point
          }

          await question('neither')
          const discoveringBoth = await pauseAutomaticLook()
          await child.call('answer', 'without')
          assert.equal((await child.call<AppState>('state')).status.move?.ask, undefined)
          await rename(original, partOf(move.from))
          await mark(move.to, library)
          const both = await question('both', discoveringBoth)
          assert.deepEqual(both.places.map(({ root }) => root).sort(), [move.from, move.to].sort())

          // Return to the original question to prove that Without was discarded, not deferred.
          const discoveringNeither = await pauseAutomaticLook()
          await rename(partOf(move.from), original)
          await rename(partOf(move.to), other)
          await question('neither', discoveringNeither)

          const stillNeither = await pauseAutomaticLook()
          await child.call('answer', 'again')
          await question('neither', stillNeither)
          await child.kill()
          await opened.catch(() => {})
        }
      )
    },
    { leaves: 'Dropbox' }
  )
)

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
        await processFor(
          {
            directory,
            mode: 'app',
            drive,
            faults: [{ operation: 'list', file: '/to$', point: 'drive-look' }]
          },
          async (child) => {
            await child.event('ready')
            const starting = child.call('start')
            void starting.catch(() => {})
            const ask = await child.call<AppState>('wait-state', 'ask')
            assert.equal(ask.status.move?.ask?.what, 'answer')
            assert.equal(ask.status.move?.ask?.drive, 'Dropbox')
            assert.equal(ask.db, null)
            assert.equal(ask.writes, null)
            if (answer === 'out') await rename(partOf(move.to), parked)
            const beforeAnswer = await child.call<MoveStatuses>('move-statuses')
            const diskPoint = await child.call<string>('pause-next-point', 'disk:drive-look')
            await child.call('answer', answer)
            await child.event(diskPoint)
            const checking = await child.call<AppState>('state')
            assert.deepEqual(checking.status.move?.ask, ask.status.move?.ask)
            assert.deepEqual(await child.call<MoveStatuses>('move-statuses'), beforeAnswer)
            const looking = child.call<AppState>('wait-state', 'next-ask')
            child.continue(diskPoint)
            const pending = await looking
            assert.ok(pending.status.move, 'the answer alone cannot end the move')
            assert.equal(pending.db, null)
            if (answer === 'out') await rename(parked, partOf(move.to))
            else await rename(partOf(move.to), partOf(move.from))
            await child.call('tick')
            const ended = await child.call<AppState>('wait-state', 'end')
            assert.equal(ended.status.root, answer === 'out' ? move.to : move.from)
            assert.equal(ended.db, library)
            await starting
            await child.call('close')
            await child.exit()
          }
        )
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
