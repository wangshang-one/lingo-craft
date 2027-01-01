import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveOffer } from '../src/shared/contracts/folder'
import { partOf, within } from './folder-app-support'
import { assertFileBytes, assertTreeBytes, put, treeOf } from './folder-support'
import { samePath } from './path-access-probe'
import {
  assertMoveWhole,
  capture,
  importMoveMaterial,
  materialBytes,
  moveMaterial,
  numberOf,
  partialFormer,
  partialOf,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState,
  type Running
} from './folder-move-support'

async function close(child: Running) {
  await child.call('close')
  await child.exit()
}

for (const check of ['program', 'older'] as const) {
  for (const answer of ['again', 'without'] as const) {
    test(
      'M18 unreadable target during ' + check + ' check can answer ' + answer,
      {
        timeout: 23_000
      },
      () =>
        withMove('rename', async ({ directory, move: initial, library }) => {
          const ancestor = partOf(initial.to)
          const move = { ...initial, to: path.join(ancestor, 'picked') }
          await mkdir(move.to, { recursive: true })
          await put(partOf(move.from, moveMaterial), materialBytes)
          const inventory = await capture(move.from)
          const noted = { ...(await readChoice(directory)), move }
          await writeChoice(directory, noted)
          // Windows can deny resolving the target or reading an ancestor's marker.
          const work = {
            directory,
            mode: 'app' as const,
            programFolders: check === 'program' ? [path.join(directory, 'program')] : undefined,
            faults: [
              check === 'program'
                ? { operation: 'realpath' as const, file: '/picked$', code: 'EACCES' }
                : {
                    operation: 'read' as const,
                    file: '/to/Lingo Craft/vault\\.json$',
                    code: 'EACCES'
                  }
            ]
          }
          await processFor(work, async (child) => {
            await child.event('ready')
            const starting = child.call('start')
            const waiting = await Promise.race([
              child.call<AppState>('wait-state', 'ask'),
              starting.then(() => null)
            ])
            assert.ok(waiting, 'startup must wait for an answer')
            assert.equal(
              waiting.status.move?.ask?.what,
              'neither',
              'failed target check must offer retry or opening without the folder'
            )
            assert.equal(waiting.db, null)
            assert.deepEqual(await readChoice(directory), noted)
            await assertFileBytes(partOf(move.to, 'vault.json'), null)
            if (answer === 'again') await child.call('clear-faults')
            await child.call('answer', answer)
            await starting
            const state = await child.call<AppState>('state')
            assert.equal(state.db, library)
            if (answer === 'without') {
              assert.equal(state.writes, null)
              assert.deepEqual(await readChoice(directory), noted)
              await assertFileBytes(partOf(move.to, moveMaterial), null)
            } else {
              assert.equal(state.status.root, move.to)
              assert.equal((await readChoice(directory)).move, undefined)
              await assertFileBytes(partOf(move.to, moveMaterial), materialBytes)
            }
            await close(child)
          })
          await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
        })
    )
  }
}

test('M18 an already named move commits beside an older library', { timeout: 23_000 }, () =>
  withMove('rename', async ({ directory, move: initial }) => {
    const ancestor = partOf(initial.to)
    const move = { ...initial, to: path.join(ancestor, 'picked') }
    await mkdir(move.to, { recursive: true })
    await put(partOf(move.from, moveMaterial), materialBytes)
    const inventory = await capture(move.from)
    await writeChoice(directory, { ...(await readChoice(directory)), move })
    await processFor({ directory, mode: 'core', points: ['renamed:1'] }, async (child) => {
      await child.event('renamed:1')
      await child.kill()
    })
    const oldMarker = JSON.stringify({ layout: 1, library: randomUUID() })
    const old = path.join(ancestor, 'vault.json')
    await put(old, oldMarker)
    await processFor({ directory, mode: 'app' }, async (child) => {
      await child.event('ready')
      await child.call('start')
      const choice = await readChoice(directory)
      assert.equal(choice.root, move.to, 'an older library cannot undo a published rename')
      assert.equal(choice.move, undefined)
      await assertFileBytes(old, oldMarker)
      await close(child)
    })
    await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
  })
)

test('M21 a missing target gives up a begun rename without asking', { timeout: 23_000 }, () =>
  withMove('rename', async ({ directory, move, library }) => {
    await put(partOf(move.from, moveMaterial), materialBytes)
    const inventory = await capture(move.from)
    await rmdir(move.to)
    await processFor({ directory, mode: 'app' }, async (child) => {
      await child.event('ready')
      await within('a start that asks nothing for a missing target', child.call('start'), 8000)
      const state = await child.call<AppState>('state')
      assert.equal(state.status.root, move.from)
      assert.equal(state.db, library)
      assert.equal(state.status.moved?.kind, 'kept')
      assert.equal((await readChoice(directory)).move, undefined)
      await assert.rejects(stat(move.to), { code: 'ENOENT' })
      await close(child)
    })
    await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
  })
)

test('M21 cancel a pending copy whose whole target is away', { timeout: 23_000 }, () =>
  withMove('copy', async ({ directory, move, library }) => {
    await put(partOf(move.from, moveMaterial), materialBytes)
    const inventory = await capture(move.from)
    await processFor({ directory, mode: 'core', points: ['publishing:1'] }, async (child) => {
      await child.event('publishing:1')
      await child.kill()
    })
    const noted = await readChoice(directory)
    const former = await partialFormer(move, library)
    const away = move.to + '-away'
    const parked = path.join(away, path.basename(partialOf(move)))
    await rename(move.to, away)
    await rm(partOf(move.from, moveMaterial))
    await processFor({ directory, mode: 'app' }, async (child) => {
      await child.event('ready')
      const starting = child.call('start')
      void starting.catch(() => {})
      const waiting = await child.call<AppState>('wait-state', 'ask')
      assert.equal(waiting.status.move?.ask?.what, 'neither')
      assert.equal(waiting.db, null)
      assert.deepEqual(await readChoice(directory), noted)
      await child.call('answer', 'cancel')
      await within('the start after Cancel, without another question', starting, 8000)
      const state = await child.call<AppState>('state')
      assert.equal(state.db, library)
      assert.equal(state.status.root, move.from)
      assert.equal(state.status.moved?.kind, 'kept')
      const ended = await readChoice(directory)
      assert.equal(ended.move, undefined)
      assert.deepEqual(ended.former, [former])
      await assert.rejects(stat(move.to), { code: 'ENOENT' })
      await close(child)
    })
    await assertFileBytes(path.join(parked, moveMaterial), materialBytes)
    await assertMoveWhole(directory, inventory, { roots: [move.from, move.to], extras: [parked] })
  })
)

for (const partialMade of [false, true]) {
  test(
    'M4 never enter the older library at startup, partial made=' + partialMade,
    {
      timeout: 27_000
    },
    () =>
      withMove(partialMade ? 'copy' : 'rename', async ({ directory, move: initial, library }) => {
        const old = partOf(initial.to)
        const target = path.join(old, 'picked')
        const older = path.join(old, 'vault.json')
        const move = { ...initial, to: target }
        await mkdir(target, { recursive: true })
        await importMoveMaterial(directory, move.from, library)
        const inventory = await capture(move.from)
        const base = { format: 2 as const, root: move.from, library, former: [] }
        if (partialMade) {
          await writeChoice(directory, { ...base, move })
          await processFor({ directory, mode: 'core', points: ['publishing:1'] }, async (child) => {
            await child.event('publishing:1')
            await assertFileBytes(path.join(partialOf(move), moveMaterial), materialBytes)
            await child.kill()
          })
          await rm(partOf(move.from, moveMaterial))
        } else {
          await writeChoice(directory, base)
          await processFor({ directory, mode: 'app' }, async (child) => {
            await child.event('ready')
            await child.call('open')
            const offer = await child.call<MoveOffer>('offer', target)
            assert.equal(offer.kind, 'move')
            assert.equal(await child.call('move', { offer, synced: true }), 'done')
            await close(child)
          })
        }
        const expected = partialMade ? [await partialFormer(move, library)] : []
        const oldMarker = JSON.stringify({ layout: 1, library })
        await put(older, oldMarker)
        const protectedTree = await treeOf(target)
        await processFor(
          { directory, mode: 'app', auditPartial: target, auditWrites: target },
          async (child) => {
            await child.event('ready')
            await child.call('start')
            const current = await readChoice(directory)
            assert.equal(
              current.root,
              move.from,
              'startup must give up a move into an older library'
            )
            const state = await child.call<AppState>('state')
            assert.equal(state.status.root, move.from)
            assert.equal(state.db, library)
            assert.equal(current.move, undefined)
            assert.deepEqual(current.former, expected)
            await child.call('ordinary-pass')
            await assertTreeBytes(await treeOf(target), protectedTree)
            const accesses =
              await child.call<{ operation?: string; file: string }[]>('partial-content-access')
            const identity = accesses.findIndex(
              ({ operation, file }) => operation === 'lstat' && samePath(file, partOf(target))
            )
            // Startup may check the final directory's number to detect a published move.
            if (partialMade && identity !== -1) accesses.splice(identity, 1)
            assert.deepEqual(accesses, [])
            assert.deepEqual(await child.call('target-writes'), [])
            await assertFileBytes(older, oldMarker)
            await close(child)
          }
        )
        if (partialMade) {
          // The same folder numbers remain available when the older boundary is lifted.
          await rm(older)
          await processFor({ directory, mode: 'app' }, async (child) => {
            await child.event('ready')
            await child.call('open')
            await child.call('ordinary-pass')
            await assertFileBytes(partOf(move.from, moveMaterial), materialBytes)
            await close(child)
          })
        }
        await assertMoveWhole(directory, inventory, { roots: [move.from, target] })
      })
  )
}

for (const writer of ['stalled', 'failed'] as const) {
  test(
    'M9 a ' + writer + ' writer prevents noting a move and restarts at from',
    {
      timeout: 23_000
    },
    () =>
      withMove('rename', async ({ directory, move, library }) => {
        const current = { format: 2 as const, root: move.from, library, former: [] }
        await writeChoice(directory, current)
        await put(partOf(move.from, moveMaterial), materialBytes)
        const inventory = await capture(move.from)
        await processFor({ directory, mode: 'app', writer }, async (child) => {
          await child.event('ready')
          await child.call('open')
          const offer = await child.call<MoveOffer>('offer', move.to)
          assert.equal(offer.kind, 'move')
          const completing = child.call('move', { offer, synced: false })
          void completing.catch(() => {})
          await child.event('writer-ending')
          if (writer === 'stalled') await child.call('tick', 5000)
          assert.equal(await completing, 'failed', 'a writer did not finish normally')
          assert.deepEqual(await readChoice(directory), current, 'no move was noted')
          assert.equal((await child.call<AppState>('state')).relaunched, 1)
          if (writer === 'stalled') await child.call('finish-writer')
          await close(child)
        })
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('open')
          assert.equal((await child.call<AppState>('state')).status.root, move.from)
          await assertFileBytes(partOf(move.from, moveMaterial), materialBytes)
          await assertFileBytes(partOf(move.to, moveMaterial), null)
          await close(child)
        })
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
      })
  )
}
