import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, assertTreeBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  materialBytes,
  moveMaterial,
  numberOf,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState
} from './folder-move-support'

test('M2 after tried a replacement at from needs an explicit choice', { timeout: 20_000 }, () =>
  withMove('rename', async ({ directory, move, library }) => {
    const removed = path.join(directory, 'original-away')
    await put(partOf(move.from, moveMaterial), materialBytes)
    const inventory = await capture(move.from)
    await rename(partOf(move.from), removed)
    await mark(move.from, library)
    await put(partOf(move.from, 'peer.txt'), 'arrived with the replacement')
    const replacement = await capture(move.from)
    const choice = { ...(await readChoice(directory)), move: { ...move, step: 'tried' as const } }
    await writeChoice(directory, choice)
    const waiting = await core({ directory })
    assert.equal(waiting.kind, 'ask', 'the replacement at from needs an explicit choice')
    assert.deepEqual(await readChoice(directory), choice)
    assert.equal((await core({ directory, answer: { root: move.from } })).kind, 'kept')
    await assertTreeBytes(await capture(move.from), replacement)
    await assertMoveWhole(directory, inventory, { roots: [move.from, move.to], extras: [removed] })
  })
)

for (const pick of ['from', 'to'] as const) {
  test(
    'M20 replace the picked ' + pick + ' after the end record is staged',
    {
      timeout: 23_000
    },
    () =>
      withMove('rename', async ({ directory, move, library }) => {
        await put(partOf(move.from, moveMaterial), materialBytes)
        const inventory = await capture(move.from)
        await rename(partOf(move.from), partOf(move.to))
        await mark(move.from, library)
        await put(partOf(move.from, 'other.txt'), 'the other computer')
        await writeChoice(directory, {
          ...(await readChoice(directory)),
          move: { ...move, step: 'tried' }
        })
        const picked = move[pick]
        const parked = path.join(directory, 'picked-before-record')
        await processFor({ directory, mode: 'app', points: ['final-staged:1'] }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          const finished = starting.then(() => child.call<AppState>('state'))
          assert.equal(
            (await Promise.race([child.call<AppState>('wait-state', 'ask'), finished])).status.move
              ?.ask?.what,
            'both'
          )
          await child.call('answer', { root: picked })
          await child.event('final-staged:1')
          const checking = await child.call<AppState>('state')
          assert.ok(checking.status.move)
          assert.equal(
            checking.status.move.ask,
            undefined,
            'the picked place withdraws the question'
          )
          const ended = await readChoice(directory)
          assert.equal(ended.move?.ended?.place, await numberOf(partOf(picked)))
          await rename(partOf(picked), parked)
          await mark(picked, library)
          await put(partOf(picked, 'replacement.txt'), 'different folder with the same marker')
          const next = child.call<AppState>('wait-state', 'next-ask')
          child.continue('final-staged:1')
          const state = await Promise.race([next, finished])
          assert.deepEqual(
            await readChoice(directory),
            ended,
            'the final record cannot publish the exchanged folder'
          )
          assert.ok(state.status.move?.ask, 'the program asks again about the replaced folder')
          assert.equal(state.db, null)
          await child.kill()
          await finished.catch(() => {})
        })
        await assertFileBytes(
          partOf(picked, 'replacement.txt'),
          'different folder with the same marker'
        )
        await assertMoveWhole(directory, inventory, {
          roots: [move.from, move.to],
          extras: [parked]
        })
      })
  )
}

for (const way of ['rename', 'copy'] as const) {
  for (const incoming of ['from', 'to'] as const) {
    test(
      'M3 wait for an arriving marker at ' + incoming + ' during ' + way,
      { timeout: 22_000 },
      () =>
        withMove(way, async ({ directory, move }) => {
          await put(partOf(move.from, moveMaterial), materialBytes)
          const inventory = await capture(move.from)
          const delayed = path.join(directory, 'arriving-marker')
          if (incoming === 'from' && way === 'rename') {
            await rename(partOf(move.from), partOf(move.to))
            await put(partOf(move.from, 'drive-first.txt'), 'arrived before its marker')
          } else if (incoming === 'from') {
            await processFor({ directory, mode: 'core', points: ['named:1'] }, async (child) => {
              await child.event('named:1')
              await child.kill()
            })
            await rename(partOf(move.from, 'vault.json'), delayed)
          } else await put(partOf(move.to, 'drive-first.txt'), 'arrived before its marker')
          const current = await readChoice(directory)
          if (way === 'rename')
            await writeChoice(directory, { ...current, move: { ...move, step: 'tried' } })
          const pending = await readChoice(directory)
          const from = await capture(move.from)
          const to = await capture(move.to)
          const result = await core({ directory })
          assert.equal(
            result.kind === 'ask' ? result.what : result.kind,
            'neither',
            'arriving is pending'
          )
          assert.deepEqual(await readChoice(directory), pending)
          await assertTreeBytes(await capture(move.from), from)
          await assertTreeBytes(await capture(move.to), to)
          await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
        })
    )
  }
}

for (const pick of ['from', 'to'] as const) {
  for (const later of ['replacement', 'unreadable', 'same'] as const) {
    test('M10 resume ended choice of ' + pick + ' with ' + later, { timeout: 22_000 }, () =>
      withMove('rename', async ({ directory, move, library }) => {
        await put(partOf(move.from, moveMaterial), materialBytes)
        const inventory = await capture(move.from)
        await rename(partOf(move.from), partOf(move.to))
        await mark(move.from, library)
        await put(partOf(move.from, 'from-only.txt'), 'work from the other computer')
        await writeChoice(directory, {
          ...(await readChoice(directory)),
          move: { ...move, step: 'tried' }
        })
        const root = move[pick]
        const place = await numberOf(partOf(root))
        await processFor(
          {
            directory,
            mode: 'core',
            answer: { root },
            points: ['ended:1']
          },
          async (child) => {
            await child.event('ended:1')
            assert.equal((await readChoice(directory)).move?.ended?.at, pick)
            await child.kill()
          }
        )
        const ended = await readChoice(directory)
        const parked = path.join(directory, 'picked-folder-away')
        if (later === 'replacement') {
          await rename(partOf(root), parked)
          await mark(root, library)
          await put(partOf(root, 'other.txt'), 'different directory at the picked root')
        }
        const faults =
          later === 'unreadable'
            ? [{ operation: 'list' as const, file: '/' + pick + '/Lingo Craft$', code: 'EACCES' }]
            : []
        await processFor({ directory, mode: 'app', faults }, async (child) => {
          await child.event('ready')
          if (later === 'same') {
            await child.call('open')
            const state = await child.call<AppState>('state')
            assert.equal(state.status.root, root)
            assert.equal(state.db, library)
            assert.equal(
              ended.move?.ended?.place,
              place,
              'the picked folder number is written with ended'
            )
            await child.call('close')
            await child.exit()
          } else {
            const starting = child.call('start')
            const state = await Promise.race([
              child.call<AppState>('wait-state', 'ask'),
              starting.then(() => child.call<AppState>('state'))
            ])
            assert.ok(
              state.status.move?.ask,
              'the durable choice cannot commit an unverified folder'
            )
            if (later === 'unreadable') assert.equal(state.status.move.ask.what, 'neither')
            assert.equal(state.db, null)
            assert.ok((await readChoice(directory)).move, 'the move remains pending')
            await child.kill()
          }
        })
        await assertMoveWhole(directory, inventory, {
          roots: [move.from, move.to],
          extras: [parked]
        })
      })
    )
  }
}
