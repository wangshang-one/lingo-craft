import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, assertTreeBytes, copyFolder, put, treeOf } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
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
  type AppState
} from './folder-move-support'

// Review 6 and 9: a drive hides an identified partial with the only material file.
for (const step of ['begun', 'publishing'] as const) {
  for (const cancel of [false, true]) {
    test(
      'identified partial away at ' + step + (cancel ? ', then cancel' : ', then return'),
      {
        timeout: 26_000
      },
      () =>
        withMove(
          'copy',
          async ({ directory, move, library }) => {
            const staged = partialOf(move)
            const parked = path.join(move.to, 'parked-by-drive')
            await importMoveMaterial(directory, move.from, library)
            const before = await capture(move.from)
            await copyFolder(partOf(move.from), staged)
            const former = await partialFormer(move, library)
            const waiting = { ...move, step, place: former.partial!.place }
            await writeChoice(directory, { ...(await readChoice(directory)), move: waiting })
            await rename(staged, parked)
            await rm(partOf(move.from, moveMaterial))

            const result = await core({ directory })
            assert.equal(result.kind, 'ask')
            if (result.kind === 'ask') assert.equal(result.what, 'neither')
            assert.deepEqual(await readdir(move.to), ['parked-by-drive'])
            assert.deepEqual((await readChoice(directory)).move, waiting)

            await processFor({ directory, mode: 'app' }, async (child) => {
              await child.event('ready')
              const starting = child.call('start')
              void starting.catch(() => {})
              const ask = await child.call<AppState>('wait-state', 'ask')
              assert.equal(ask.status.move?.ask?.what, 'neither')
              assert.equal(ask.db, null)
              assert.deepEqual(await readdir(move.to), ['parked-by-drive'])
              if (!cancel) await rename(parked, staged)
              await child.call('answer', cancel ? 'cancel' : 'again')
              await starting
              const noted = await readChoice(directory)
              assert.equal(noted.root, cancel ? move.from : move.to)
              assert.equal(noted.move, undefined)
              if (cancel) {
                assert.deepEqual(noted.former, [former])
                assert.deepEqual(await readdir(move.to), ['parked-by-drive'])
                await assertFileBytes(path.join(parked, moveMaterial), materialBytes)
              } else await assertFileBytes(partOf(move.to, moveMaterial), materialBytes)
              await child.call('close')
              await child.exit()
            })

            if (cancel) {
              await rename(parked, staged)
              await processFor({ directory, mode: 'app' }, async (child) => {
                await child.event('ready')
                await child.call('open')
                const waiting = await child.call<AppState['status']>('pass')
                await assertFileBytes(partOf(move.from, moveMaterial), materialBytes)
                await assertFileBytes(path.join(staged, moveMaterial), materialBytes)
                await child.call('release', waiting.report)
                for (let i = 0; i < 4 && existsSync(staged); i++) {
                  const pass = await child.call<AppState['status']>('pass')
                  if (existsSync(staged)) await child.call('release', pass.report)
                }
                assert.equal(existsSync(staged), false)
                await assertFileBytes(partOf(move.from, moveMaterial), materialBytes)
                await child.call('close')
                await child.exit()
              })
            }
            await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
          },
          { release: true }
        )
    )
  }
}

for (const pick of ['from', 'to'] as const) {
  test(
    'identified partial away with a same-marker contender: pick ' + pick,
    {
      timeout: 26_000
    },
    () =>
      withMove(
        'copy',
        async ({ directory, move, library }) => {
          const staged = partialOf(move)
          const parked = path.join(move.to, 'parked-by-drive')
          await importMoveMaterial(directory, move.from, library)
          const inventory = await capture(move.from)
          await copyFolder(partOf(move.from), staged)
          const former = await partialFormer(move, library)
          await writeChoice(directory, {
            ...(await readChoice(directory)),
            move: { ...move, step: 'publishing', place: former.partial!.place }
          })
          await rename(staged, parked)
          await rm(partOf(move.from, moveMaterial))
          await mark(move.to, library)
          await put(partOf(move.to, 'peer.txt'), 'data from the contender')
          assert.notEqual(await numberOf(partOf(move.to)), former.partial!.place)
          const from = await capture(move.from)
          const to = await treeOf(move.to)
          const names = (await readdir(move.to)).sort()
          const recordFile = path.join(directory, 'userData', 'folder.json')
          const recordBytes = await readFile(recordFile)
          const recordNumber = await numberOf(recordFile)

          await processFor({ directory, mode: 'app', auditWrites: move.to }, async (child) => {
            await child.event('ready')
            const starting = child.call('start')
            void starting.catch(() => {})
            const waiting = await child.call<AppState>('wait-state', 'ask')
            assert.equal(waiting.status.move?.ask?.what, 'both')
            assert.deepEqual(
              waiting.status.move?.ask?.places.map(({ root }: { root: string }) => root).sort(),
              [move.from, move.to].sort()
            )
            assert.equal(waiting.db, null)
            await assertFileBytes(recordFile, recordBytes)
            assert.equal(await numberOf(recordFile), recordNumber)
            await assertTreeBytes(await capture(move.from), from)
            await assertTreeBytes(await treeOf(move.to), to)
            assert.deepEqual((await readdir(move.to)).sort(), names)
            assert.deepEqual(await child.call('target-writes'), [])

            await child.call('answer', { root: move[pick] })
            await starting
            const final = await readChoice(directory)
            assert.equal(final.root, move[pick])
            assert.equal(final.move, undefined)
            assert.deepEqual(
              final.former.filter((place) => place.partial),
              [former]
            )
            assert.equal(existsSync(staged), false)
            await assertFileBytes(path.join(parked, moveMaterial), materialBytes)
            await assertFileBytes(partOf(move.to, 'peer.txt'), 'data from the contender')
            await child.call('close')
            await child.exit()
          })
          await assertMoveWhole(directory, inventory, {
            roots: [move.from, move.to],
            extras: [parked]
          })
        },
        { release: true }
      )
  )
}

for (const step of ['begun', 'publishing'] as const) {
  test(
    'a replacement at the noted partial name is never used, step=' + step,
    {
      timeout: 26_000
    },
    () =>
      withMove(
        'copy',
        async ({ directory, move, library }) => {
          const staged = partialOf(move)
          const parked = path.join(move.to, 'parked-original-partial')
          await put(partOf(move.from, moveMaterial), materialBytes)
          const before = await capture(move.from)
          const stop = step === 'begun' ? 'copied:2' : 'publishing:1'
          await processFor({ directory, mode: 'core', points: [stop] }, async (child) => {
            await child.event(stop)
            assert.equal((await readChoice(directory)).move?.step, step)
            await assertFileBytes(path.join(staged, moveMaterial), materialBytes)
            await child.kill()
          })
          const noted = await readChoice(directory)
          assert.equal(noted.move?.place, await numberOf(staged))
          await rename(staged, parked)
          await mkdir(staged)
          await put(path.join(staged, 'vault.json'), before.get('vault.json')!.bytes)
          await put(path.join(staged, moveMaterial), materialBytes)
          await put(path.join(staged, 'strange.txt'), 'belongs to this replacement')
          const occupant = await numberOf(staged)
          assert.notEqual(occupant, noted.move?.place)
          const untouched = await treeOf(staged)

          for (const cancel of [false, true]) {
            let reads: unknown[] = []
            let writes: string[] = []
            const result = await core(
              {
                directory,
                cancel,
                auditPartial: staged,
                auditWrites: staged
              },
              async (child) => {
                reads = await child.event('partial-content-access')
                writes = await child.event('audit-writes')
              }
            )
            if (cancel) {
              assert.deepEqual(result, {
                kind: 'kept',
                why: 'cancelled',
                rest: path.basename(staged)
              })
              assert.equal((await readChoice(directory)).move?.place, noted.move?.place)
            } else {
              assert.equal(result.kind, 'ask')
              assert.equal(
                result.what,
                'neither',
                'a replacement with our marker is still not the noted directory'
              )
              assert.deepEqual(await readChoice(directory), noted)
            }
            assert.deepEqual(reads, [], 'only the identity of the replacement can be read')
            assert.deepEqual(writes, [], 'no writes or removals in the replacement')
            assert.equal(await numberOf(staged), occupant)
            await assertTreeBytes(await treeOf(staged), untouched)
            assert.equal(existsSync(partOf(move.to)), false)
          }
          await assertMoveWhole(directory, before, {
            roots: [move.from, move.to],
            extras: [parked]
          })
        },
        { release: true }
      )
  )
}
