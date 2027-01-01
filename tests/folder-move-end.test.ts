import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveStep } from '../src/main/folder/move'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  numberOf,
  partialOf,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState
} from './folder-move-support'

// @ts-expect-error M7: the final choice write belongs to FolderApp, not advanceMove.
void ('noted' satisfies MoveStep)

// Cases 1, 2 and 4: atomic end record, last kill points through the real application,
// restore by folder identity, successive moves and choices, and both answers when two
// directories have the same marker.
test(
  'every invalid move field leaves the chosen library and the whole record alone',
  {
    timeout: 25_000
  },
  () =>
    withMove('rename', async ({ directory, move, library }) => {
      await put(partOf(move.from, 'only.txt'), 'do not move it')
      const before = await capture(move.from)
      const valid = await readChoice(directory)
      const invalid = [
        { id: '../unrelated' },
        { from: move.to },
        { to: 'relative' },
        { way: 'move' },
        { step: 'unknown' },
        { source: 'unknown' },
        { place: 'unknown' },
        { leaves: 7 },
        { release: 'yes' }
      ] as const
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        for (const [index, patch] of invalid.entries()) {
          const choice = { ...valid, move: { ...move, ...patch } } as typeof valid
          await writeChoice(directory, choice)
          await child.call(index === 0 ? 'open' : 'restart')
          const state = await child.call<AppState>('state')
          assert.equal(state.db, library)
          assert.equal(state.status.root, move.from)
          assert.equal(state.status.move, undefined)
          assert.deepEqual(await readChoice(directory), choice)
          await assertFileBytes(partOf(move.to, 'only.txt'), null)
          await assertMoveWhole(directory, before, {
            roots: [move.from, move.to],
            ignoredMove: true
          })
        }
        await child.call('close')
        await child.exit()
      })
    })
)

for (const [way, at] of [
  ['rename', 'renamed:1'],
  ['rename', 'recorded:1'],
  ['copy', 'recorded:1']
] as const) {
  test(way + ' end record survives kill at ' + at, { timeout: 22_000 }, () =>
    withMove(way, async ({ directory, move, library }) => {
      await put(partOf(move.from, 'notes/only.txt'), '唯一の文')
      const before = await capture(move.from)
      await processFor({ directory, mode: 'app', points: [at] }, async (child) => {
        await child.event('ready')
        const started = child.call('start')
        void started.catch(() => {})
        await child.event(at)
        const choice = await readChoice(directory)
        assert.equal(choice.root, at === 'recorded:1' ? move.to : move.from)
        assert.equal(Boolean(choice.move), at !== 'recorded:1')
        if (at === 'recorded:1')
          assert.deepEqual(choice.former, [
            {
              root: move.from,
              library,
              moved: way === 'copy' ? 'copy' : move.source
            }
          ])
        await assertFileBytes(partOf(move.to, 'notes/only.txt'), '唯一の文')
        if (way === 'copy') await assertFileBytes(partOf(move.from, 'notes/only.txt'), '唯一の文')
        await child.kill()
      })
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        const state = await child.call<AppState>('state')
        assert.equal(state.db, library)
        assert.equal(state.status.root, move.to)
        assert.equal(state.status.move, undefined)
        await child.call('close')
        await child.exit()
      })
      const choice = await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      assert.equal(choice.move, undefined)
      assert.equal(choice.root, move.to)
    })
  )
}

for (const returnKind of ['same-folder', 'same-marker', 'unreadable', 'both'] as const) {
  test('late Dropbox return after out: ' + returnKind, { timeout: 25_000 }, () =>
    withMove(
      'rename',
      async ({ directory, move, library }) => {
        const parked = path.join(directory, 'drive-parked')
        const drive = [{ root: move.from, name: 'Dropbox', place: 'old-account' }]
        await put(partOf(move.from, 'notes/only.txt'), '唯一の文')
        const before = await capture(move.from)
        await processFor({ directory, mode: 'app', drive }, async (child) => {
          await child.event('ready')
          const started = child.call('start')
          void started.catch(() => {})
          assert.equal(
            (await child.call<AppState>('wait-state', 'ask')).status.move?.ask?.what,
            'answer'
          )
          await child.call('answer', 'out')
          await started
          assert.equal((await child.call<AppState>('state')).status.root, move.to)
          await child.call('close')
          await child.exit()
        })
        assert.equal((await readChoice(directory)).former[0]?.moved, move.source)
        if (returnKind === 'same-marker') {
          await rename(partOf(move.to), parked)
          await mark(move.from, library)
          assert.notEqual(await numberOf(partOf(move.from)), move.source)
          await put(partOf(move.from, 'independent.txt'), 'different folder')
        } else if (returnKind === 'both') {
          await rename(partOf(move.to), partOf(move.from))
          await mark(move.to, library)
          await put(partOf(move.to, 'peer.txt'), 'new work at the destination')
        } else await rename(partOf(move.to), partOf(move.from))
        await processFor(
          {
            directory,
            mode: 'app',
            drive,
            faults:
              returnKind === 'unreadable'
                ? [{ operation: 'list', file: '/to/?$', code: 'EACCES' }]
                : []
          },
          async (child) => {
            await child.event('ready')
            await child.call('start')
            const state = await child.call<AppState>('state')
            assert.equal(state.status.root, returnKind === 'same-folder' ? move.from : move.to)
            if (returnKind === 'same-folder') {
              assert.equal(state.db, library)
              assert.equal(state.writes, move.from)
            }
            await child.call('close')
            await child.exit()
          }
        )
        await assertMoveWhole(directory, before, { roots: [move.from, move.to], extras: [parked] })
      },
      { leaves: 'Dropbox' }
    )
  )
}

for (const way of ['rename', 'copy'] as const) {
  for (const pick of ['from', 'to'] as const) {
    test(way + ' with two libraries of this id: user picks ' + pick, { timeout: 22_000 }, () =>
      withMove(way, async ({ directory, move, library }) => {
        if (way === 'rename') {
          await rename(partOf(move.from), partOf(move.to))
          await mark(move.from, library)
        } else {
          await mark(move.to, library)
        }
        await put(partOf(move.from, 'first.txt'), 'from-only bytes')
        await put(partOf(move.to, 'second.txt'), 'to-only bytes')
        const before = new Map([...(await capture(move.from)), ...(await capture(move.to))])
        await writeChoice(directory, {
          ...(await readChoice(directory)),
          move: {
            ...move,
            step: way === 'rename' ? 'tried' : 'publishing',
            ...(way === 'copy' ? { place: move.source } : {})
          }
        })
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          const started = child.call('start')
          void started.catch(() => {})
          const ask = await child.call<AppState>('wait-state', 'ask')
          assert.equal(ask.status.move?.ask?.what, 'both')
          assert.equal(ask.db, null)
          assert.equal((await readChoice(directory)).root, move.from)
          await child.call('answer', { root: move[pick] })
          await started
          assert.equal((await child.call<AppState>('state')).db, library)
          await child.call('close')
          await child.exit()
        })
        const choice = await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
        assert.equal(choice.root, move[pick])
        assert.equal(choice.move, undefined)
        assert.deepEqual(choice.former, [
          { root: move[pick === 'to' ? 'from' : 'to'], library },
          ...(way === 'copy'
            ? [
                {
                  root: move.to,
                  library,
                  moved: 'copy',
                  partial: { folder: path.basename(partialOf(move)), place: move.source }
                }
              ]
            : [])
        ])
      })
    )
  }
}

test(
  'second move expires the standing order; another library and return preserve the former place',
  {
    timeout: 28_000
  },
  () =>
    withMove('rename', async ({ directory, move, library }) => {
      const earlier = path.join(directory, 'earlier')
      const renamed = path.join(directory, 'renamed-before')
      const foreign = path.join(directory, 'other-library')
      const own = 'read-aloud/' + '0'.repeat(64) + '.' + '1'.repeat(64) + '.mp3'
      await mark(earlier, library)
      await mark(renamed, library)
      await put(partOf(earlier, own), 'damaged old audio stays')
      await mark(foreign, randomUUID())
      const initial = await readChoice(directory)
      await writeChoice(directory, {
        ...initial,
        former: [
          { root: earlier, library, moved: 'copy', release: true },
          { root: renamed, library, moved: await numberOf(partOf(renamed)) }
        ]
      })
      const before = await capture(earlier)
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        const moved = await readChoice(directory)
        assert.deepEqual(
          moved.former.find((p) => p.root === earlier),
          { root: earlier, library, moved: 'copy' }
        )
        assert.deepEqual(
          moved.former.find((p) => p.root === renamed),
          { root: renamed, library, moved: 'copy' }
        )
        await assertFileBytes(partOf(earlier, 'vault.json'), JSON.stringify({ layout: 2, library }))
        await child.call('choose', foreign)
        assert.ok(
          (await readChoice(directory)).former.some(
            (p) => p.root === earlier && p.library === library
          )
        )
        await child.call('choose', move.to)
        assert.equal((await child.call<AppState>('state')).db, library)
        const pass = await child.call<AppState['status']>('pass')
        await child.call('release', pass.report)
        await assertFileBytes(partOf(earlier, 'vault.json'), null)
        // Bring back only its marker externally, then choose that former place explicitly.
        await mark(earlier, library)
        await child.call('choose', earlier)
        const returned = await readChoice(directory)
        assert.equal(returned.root, earlier)
        assert.ok(!returned.former.some((p) => p.root === earlier && p.library === library))
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, before, {
        roots: [earlier, renamed, foreign, move.from, move.to]
      })
    })
)
