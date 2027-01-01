import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveOffer } from '../src/shared/contracts/folder'
import { partOf } from './folder-app-support'
import { assertFileBytes, put, World } from './folder-support'
import {
  assertMoveWhole,
  capture,
  numberOf,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState,
  type Running
} from './folder-move-support'

// Review F1: the public answer, beginning and final records, and actual cleanup.
async function close(child: Running) {
  await child.call('close')
  await child.exit()
}

for (const way of ['rename', 'copy'] as const) {
  for (const synced of [false, true]) {
    for (const named of [false, true]) {
      test(
        'standing order from the public move: ' + [way, synced, named].join('/'),
        {
          timeout: 25_000
        },
        () =>
          withMove(way, async ({ directory, move, library }) => {
            const release = way === 'copy' && !named && !synced
            const drive = named
              ? [{ root: move.to, name: 'Dropbox', place: 'target-account' }]
              : undefined
            const world = new World(directory, 217)
            const peer = await world.computer('Original', { root: move.from, library })
            try {
              peer.saveWord('転居')
              await peer.pass({ full: true })
            } finally {
              peer.close()
            }
            const before = await capture(move.from)
            const log = [...before.keys()].find((file) => file.startsWith('learning/words/'))
            assert.ok(log)
            await writeChoice(directory, { format: 2, root: move.from, library, former: [] })
            const same =
              (await numberOf(move.from)).split(':')[0] === (await numberOf(move.to)).split(':')[0]
            const other = { file: '/to/?$', effect: 'other-device' as const }
            await processFor(
              {
                directory,
                mode: 'app',
                drive,
                faults:
                  way === 'copy' && same
                    ? [
                        { operation: 'stat', ...other },
                        { operation: 'lstat', ...other }
                      ]
                    : []
              },
              async (child) => {
                await child.event('ready')
                await child.call('open')
                const offer = await child.call<MoveOffer>('offer', move.to)
                assert.equal(offer.kind, 'move')
                if (offer.kind === 'move') {
                  assert.equal(offer.way, way)
                  assert.equal(offer.enters, named ? 'Dropbox' : null)
                }
                assert.equal(await child.call('move', { offer, synced }), 'done')
                const noted = await readChoice(directory)
                assert.equal(noted.root, move.from)
                assert.equal(noted.move?.release, release)
                assert.equal(noted.move?.step, 'begun')
                assert.deepEqual(noted.former, [])
                await assertFileBytes(partOf(move.from, log), before.get(log)!.bytes)
                await close(child)
              }
            )
            await processFor({ directory, mode: 'app', drive }, async (child) => {
              await child.event('ready')
              await child.call('open')
              const final = await readChoice(directory)
              assert.equal(final.root, move.to)
              assert.equal(final.move, undefined)
              assert.deepEqual(final.former, [
                {
                  root: move.from,
                  library,
                  moved: way === 'rename' ? move.source : 'copy',
                  ...(release ? { release: true } : {})
                }
              ])
              assert.deepEqual(await child.call('headwords'), ['転居'])
              if (way === 'copy' && !named) {
                let report!: AppState['status']
                for (let i = 0; i < 3; i++) report = await child.call<AppState['status']>('pass')
                await assertFileBytes(
                  partOf(move.from, log),
                  release ? null : before.get(log)!.bytes
                )
                if (synced) {
                  assert.equal(await child.call('release', report.report), 'done')
                  await assertFileBytes(partOf(move.from, log), null)
                }
                const late = await world.computer('Late', { library })
                try {
                  late.saveWord('後着')
                  await late.pass({ full: true })
                  const arrived = [...(await capture(late.root))].find(([file]) =>
                    file.startsWith('learning/words/')
                  )
                  assert.ok(arrived)
                  assert.notEqual(arrived[0], log, 'a new file, not a returned removal')
                  const source = path.join(partOf(move.from), arrived[0])
                  await put(source, arrived[1].bytes)
                  for (let i = 0; i < 3; i++) await child.call('pass')
                  assert.deepEqual(await child.call('headwords'), ['後着', '転居'].sort())
                  await assertFileBytes(
                    source,
                    synced ? arrived[1].bytes : null,
                    'a spent one-pass order cannot remove later arrivals'
                  )
                } finally {
                  late.close()
                }
              }
              await close(child)
            })
            await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
          })
      )
    }
  }
}
