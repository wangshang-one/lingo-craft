import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveOffer } from '../src/shared/contracts/folder'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, put, readPart, treeOf, type Line } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  importMoveMaterial,
  materialBytes as bytes,
  moveMaterial as material,
  numberOf,
  partialFormer,
  partialOf,
  processFor,
  readChoice,
  withMove,
  type AppState,
  type Running
} from './folder-move-support'

// Follow-up 1–3 and 6. Cleanup, durable handoff to a former place, and recovery of
// the only bytes after interruption, either choice at a collision, or cancellation.
const duplicate = 'known-at-source.txt'
const marker = 'vault.json'
type Fixture = Parameters<Parameters<typeof withMove>[1]>[0]

async function interrupted(f: Fixture, { collision = false, lost = false } = {}) {
  const { directory, move, library } = f
  const staged = partialOf(move)
  if (lost) await importMoveMaterial(directory, move.from, library)
  else await put(partOf(move.from, material), bytes)
  await put(partOf(move.from, duplicate), 'same at source')
  const before = await capture(move.from)
  await processFor({ directory, mode: 'core', points: ['publishing:1'] }, async (child) => {
    await child.event('publishing:1')
    assert.equal((await readChoice(directory)).move?.place, await numberOf(staged))
    await assertFileBytes(path.join(staged, material), bytes)
    if (lost) await rm(partOf(move.from, material))
    if (collision) {
      await mark(move.to, library)
      await put(partOf(move.to, 'peer.txt'), 'keep the contender intact')
      assert.notEqual(await numberOf(partOf(move.to)), await numberOf(staged))
    }
    await child.kill()
  })
  return before
}

for (const order of ['cancel', 'choose-to'] as const) {
  for (const sync of ['none', 'user', 'named'] as const) {
    test(order + ' preserves a partial as required with sync=' + sync, { timeout: 25_000 }, () =>
      withMove(
        'copy',
        async (f) => {
          const { directory, move } = f
          const before = await interrupted(f, { collision: order === 'choose-to', lost: true })
          const staged = partialOf(move)
          const drive =
            sync === 'named'
              ? [{ root: move.to, name: 'Dropbox', place: 'target-account' }]
              : undefined
          const result = await core({
            directory,
            drive,
            ...(order === 'cancel' ? { cancel: true } : { answer: { root: move.to } })
          })
          assert.deepEqual(result, {
            ...(order === 'cancel' ? { kind: 'kept', why: 'cancelled' } : { kind: 'moved' }),
            rest: path.basename(staged)
          })
          await assertFileBytes(path.join(staged, material), bytes)
          await assertFileBytes(path.join(staged, marker), before.get(marker)!.bytes)
          await assertFileBytes(
            path.join(staged, duplicate),
            sync === 'none' ? null : 'same at source'
          )
          await assertFileBytes(partOf(move.from, duplicate), 'same at source')
          await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
        },
        { release: sync !== 'user' }
      )
    )
  }
}

for (const step of ['ended:1', 'cleanup:1', 'cleanup:2', 'cleanup:3'])
  test(
    'restart without a new cancel after ' + step,
    {
      timeout: 25_000
    },
    () =>
      withMove(
        'copy',
        async (f) => {
          const { directory, move } = f
          const staged = partialOf(move)
          const before = await interrupted(f)
          await processFor(
            { directory, mode: 'core', cancel: true, points: [step] },
            async (child) => {
              await child.event(step)
              const files = await treeOf(staged)
              const removed = step.startsWith('cleanup') ? Number(step.split(':')[1]) : 0
              assert.equal(files.has(marker), removed < before.size, 'the marker goes last')
              assert.equal(files.size, before.size - removed)
              const persisted = (await readChoice(directory)).move
              assert.equal(persisted?.step, 'ended')
              assert.deepEqual(persisted?.ended, { at: 'from', why: 'cancelled' })
              await child.kill()
            }
          )
          await processFor({ directory, mode: 'core', auditWrites: move.to }, async (child) => {
            assert.deepEqual(await child.event('result'), { kind: 'kept', why: 'cancelled' })
            const writes = await child.event<string[]>('audit-writes')
            assert.deepEqual(
              writes.filter((event) => !/^(unlink|rm|rmdir) /.test(event)),
              []
            )
            await child.exit()
          })
          assert.equal(existsSync(staged), false)
          assert.equal(existsSync(partOf(move.to)), false)
          await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
        },
        { release: true }
      )
  )

async function close(child: Running) {
  await child.call('close')
  await child.exit()
}

async function cancelAtListing(child: Running) {
  const starting = child.call('start')
  void starting.catch(() => {})
  await child.event('listed:1')
  const cancelling = child.call('answer', 'cancel')
  void cancelling.catch(() => {})
  child.continue('listed:1')
  await starting
  await cancelling
}

for (const scenario of [
  'from',
  'to',
  'cancel',
  'before-recorded',
  'before-recorded-to',
  'recorded'
] as const) {
  test('publishing collision and only original: ' + scenario, { timeout: 35_000 }, () =>
    withMove(
      'copy',
      async (f) => {
        const { directory, move, library } = f
        const before = await interrupted(f, { collision: true, lost: true })
        const staged = partialOf(move)
        const former = await partialFormer(move, library)
        const pick =
          scenario === 'to' || scenario === 'before-recorded-to'
            ? 'to'
            : scenario === 'cancel'
              ? 'cancel'
              : 'from'
        const root = pick === 'to' ? move.to : move.from
        const places = { roots: [move.from, move.to], named: [move.to] }
        const content = new Map(before)
        const records = [...before].filter(([name]) => pick === 'to' && name.endsWith('.jsonl'))
        for (const [name] of records) content.delete(name)
        async function checkAfterPass() {
          // A confirming drive may release the former journal after the records
          // have been carried into a journal with a different name.
          if (records.length) {
            const current = (await readPart(root, library)).lines.map(
              ({ raw }) => JSON.parse(raw) as Line
            )
            for (const [file, { bytes: journal }] of records) {
              for (const raw of journal.toString('utf8').split(/\r?\n/).filter(Boolean)) {
                const expected = JSON.parse(raw) as Line
                const found = current.find(
                  (line) =>
                    line.kind === expected.kind &&
                    line.id === expected.id &&
                    line.change === expected.change
                )
                assert.deepEqual(
                  found,
                  expected,
                  'preserved record from ' + file + ': ' + expected.id
                )
              }
            }
          }
          await assertMoveWhole(directory, content, places)
        }
        const stop = scenario.startsWith('before-recorded')
          ? 'before-recorded:1'
          : scenario === 'recorded'
            ? 'recorded:1'
            : undefined
        await processFor({ directory, mode: 'app', points: stop ? [stop] : [] }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          const waiting = await child.call<AppState>('wait-state', 'ask')
          assert.equal(waiting.status.move?.ask?.what, 'both')
          assert.equal(waiting.db, null)
          await assertMoveWhole(directory, before, places)
          const answering = child.call(
            'answer',
            pick === 'cancel' ? 'cancel' : { root: move[pick] }
          )
          void answering.catch(() => {})
          if (stop) {
            await child.event(stop)
            const current = await readChoice(directory)
            if (scenario.startsWith('before-recorded')) {
              assert.equal(current.move?.id, move.id)
              assert.equal(current.move?.step, 'ended')
              assert.equal(current.move?.ended?.at, pick)
              assert.equal(
                current.former.some((place) => place.partial),
                false
              )
            } else {
              assert.equal(current.move, undefined)
              assert.deepEqual(
                current.former.find((place) => place.partial),
                former
              )
            }
            await assertFileBytes(path.join(staged, material), bytes)
            await child.kill()
          } else {
            await starting
            await answering
            const ended = await child.call<AppState>('state')
            assert.equal(ended.status.root, root)
            if (ended.status.moved?.kind === 'moved' || ended.status.moved?.kind === 'kept')
              assert.equal(ended.status.moved.rest, path.basename(staged))
            else assert.fail('the move ended without naming what stayed')
            await close(child)
          }
        })
        const drive =
          pick === 'to'
            ? { root, name: 'Dropbox', unconfirmed: path.basename(material) }
            : undefined
        await processFor({ directory, mode: 'app', passDrive: drive }, async (child) => {
          await child.event('ready')
          await child.call('open') // The earlier choice is durable, including before the final write.
          const record = await readChoice(directory)
          assert.equal(record.move, undefined)
          assert.equal(record.root, root)
          assert.deepEqual(
            record.former.find((place) => place.partial),
            former
          )
          if (pick === 'from')
            assert.deepEqual(
              record.former.find((place) => !place.partial && place.root === move.to),
              { root: move.to, library }
            )
          const held = await child.call<AppState['status']>('pass')
          await assertFileBytes(partOf(root, material), bytes)
          await assertFileBytes(path.join(staged, material), bytes)
          await checkAfterPass()
          if (drive) {
            await child.call('release', held.report)
            await assertFileBytes(path.join(staged, material), bytes)
            await child.call('drive', { root, name: drive.name })
          }
          for (let round = 0; round < 5 && existsSync(staged); round++) {
            const report = await child.call<AppState['status']>('pass')
            if (!drive && existsSync(staged)) await child.call('release', report.report)
          }
          assert.equal(existsSync(staged), false, 'the empty partial directory goes')
          await assertFileBytes(partOf(root, material), bytes)
          await assertFileBytes(partOf(move.to, 'peer.txt'), 'keep the contender intact')
          await close(child)
        })
        await checkAfterPass()
      },
      { release: true }
    )
  )
}

test(
  'the vanished source returns after ordinary cancel without a target collision',
  {
    timeout: 26_000
  },
  () =>
    withMove(
      'copy',
      async (f) => {
        const { directory, move, library } = f
        const before = await interrupted(f, { lost: true })
        const staged = partialOf(move)
        const former = await partialFormer(move, library)
        await processFor({ directory, mode: 'app', points: ['listed:1'] }, async (child) => {
          await child.event('ready')
          await cancelAtListing(child)
          const current = await readChoice(directory)
          assert.equal(current.move, undefined)
          assert.deepEqual(current.former, [former])
          await close(child)
        })
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('open')
          for (let round = 0; round < 5 && existsSync(staged); round++) {
            const report = await child.call<AppState['status']>('pass')
            await assertFileBytes(partOf(move.from, material), bytes)
            await child.call('release', report.report)
          }
          assert.equal(existsSync(staged), false)
          await close(child)
        })
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { release: true }
    )
)

test(
  'a second copy to the same root draws a new name and preserves the first partial',
  {
    timeout: 30_000
  },
  () =>
    withMove(
      'copy',
      async (f) => {
        const { directory, move, library } = f
        const before = await interrupted(f, { lost: true })
        const kept = await partialFormer(move, library)
        const staged = partialOf(move)
        const sameDevice =
          (await numberOf(move.from)).split(':')[0] === (await numberOf(move.to)).split(':')[0]
        // The preflight must offer copy even on the one-volume fallback.
        const effect = { file: '/to/?$', effect: 'other-device' as const }
        await processFor(
          {
            directory,
            mode: 'app',
            points: ['listed:1'],
            faults: sameDevice
              ? [
                  { operation: 'stat', ...effect },
                  { operation: 'lstat', ...effect }
                ]
              : []
          },
          async (child) => {
            await child.event('ready')
            await cancelAtListing(child)
            await put(path.join(staged, 'late.txt'), 'still belongs to the first partial')
            const offer = await child.call<MoveOffer>('offer', move.to)
            assert.equal(offer.kind, 'move')
            if (offer.kind === 'move') assert.equal(offer.way, 'copy')
            assert.equal(await child.call('move', { offer, synced: false }), 'done')
            const next = await readChoice(directory)
            assert.ok(next.move && next.move.id !== move.id)
            assert.notEqual(partialOf(next.move), staged)
            assert.deepEqual(
              next.former.find((place) => place.partial),
              kept
            )
            await close(child)
          }
        )
        await processFor({ directory, mode: 'app', points: ['made:1'] }, async (child) => {
          await child.event('ready')
          const starting = child.call('start')
          void starting.catch(() => {})
          await child.event('made:1')
          const where = await readChoice(directory)
          assert.ok(where.move?.place)
          assert.equal(await numberOf(partialOf(where.move)), where.move.place)
          assert.notEqual(where.move.place, kept.partial?.place)
          await assertFileBytes(path.join(staged, 'late.txt'), 'still belongs to the first partial')
          await child.kill()
        })
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { release: true }
    )
)
