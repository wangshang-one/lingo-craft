import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveOffer, Offer } from '../src/shared/contracts/folder'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, copyFolder, put, treeOf, World } from './folder-support'
import { digest } from './library-files-support'
import { mp3 } from './read-aloud-fixture'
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
  remember,
  withMove,
  writeChoice,
  type AppState
} from './folder-move-support'

// Follow-up 2, 4 and 6. Former-place identity and marker rules, independent
// same-root places, data carried by a full pass, and every library entry point.
const bytes = mp3(84)
const audio = 'read-aloud/' + 'b'.repeat(64) + '.' + digest(bytes) + '.mp3'
const unknown = 'unknown-peer-file.txt'
const marker = 'vault.json'
type Fixture = Parameters<Parameters<typeof withMove>[1]>[0]

async function journal(world: World, root: string, library: string, name: string, word: string) {
  const sender = await world.computer(name, { root, library })
  try {
    sender.saveWord(word)
    await sender.pass({ full: true })
    const found = [...(await capture(root))].find(([file]) => file.startsWith('learning/words/'))
    assert.ok(found)
    return { relative: found[0], bytes: found[1].bytes }
  } finally {
    sender.close()
  }
}

async function partial(f: Fixture, active: string) {
  const { directory, move, library } = f
  const staged = partialOf(move)
  await copyFolder(partOf(move.from), staged)
  const former = await partialFormer(move, library)
  await writeChoice(directory, { format: 2, root: active, library, former: [former] })
  return { former, staged }
}

test(
  'a distinct journal and an unknown file stay associated with the partial beside the library',
  {
    timeout: 21_000
  },
  () =>
    withMove('rename', async (f) => {
      const { directory, move, library } = f
      const world = new World(directory, 816)
      const old = await journal(world, move.from, library, 'Old', '旧暫存')
      const live = await journal(world, move.to, library, 'Live', '現在')
      const { staged } = await partial(f, move.to)
      const siblingLog = partOf(move.to, old.relative)
      // Different valid records at the same relative path in the two folders.
      await rename(partOf(move.to, live.relative), siblingLog)
      await put(path.join(staged, unknown), 'never discard a stranger')
      await put(partOf(move.to, unknown), 'belongs to the active library')
      await importMoveMaterial(directory, move.to, library)
      const before = await capture(move.to)
      before.delete(old.relative) // Journals can be settled into new files; assert both words below.
      await put(path.join(staged, moveMaterial), materialBytes)
      await rm(partOf(move.to, moveMaterial))
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        const report = await child.call<AppState['status']>('pass')
        assert.deepEqual(
          (await child.call<string[]>('headwords')).sort(),
          ['旧暫存', '現在'].sort()
        )
        assert.ok(
          report.former?.some((place) => place.left > 0),
          'the partial stranger is counted'
        )
        await assertFileBytes(path.join(staged, old.relative), old.bytes)
        await assertFileBytes(partOf(move.to, moveMaterial), materialBytes)
        await child.call('release', report.report)
        await child.call('pass')
        await assertFileBytes(path.join(staged, unknown), 'never discard a stranger')
        await assertFileBytes(partOf(move.to, unknown), 'belongs to the active library')
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, before, { roots: [move.from, move.to], named: [move.from] })
    })
)

for (const markOfPartial of ['missing', 'foreign', 'other-numbers'] as const) {
  test(
    'partial former location uses its own marker and identity: ' + markOfPartial,
    {
      timeout: 23_000
    },
    () =>
      withMove('rename', async (f) => {
        const { directory, move, library } = f
        const source = path.join(directory, 'peer-root')
        const log = await journal(new World(directory, 912), source, library, 'Peer', '戻った行')
        const { staged, former } = await partial(f, move.from)
        await mark(move.to, library) // valid sibling marker, independently kept out of former
        await put(partOf(move.to, 'sibling.txt'), 'the other tree')
        await put(path.join(staged, audio), bytes)
        await put(path.join(staged, log.relative), log.bytes)
        const parked = path.join(move.to, 'parked-by-drive')
        if (markOfPartial === 'missing') await rm(path.join(staged, marker))
        else if (markOfPartial === 'foreign')
          await put(path.join(staged, marker), JSON.stringify({ layout: 2, library: randomUUID() }))
        else {
          await rename(staged, parked)
          await copyFolder(parked, staged)
          assert.notEqual(await numberOf(staged), former.partial?.place)
        }
        const before = await capture(move.from)
        const stagedMarker = (await treeOf(staged)).get(marker)?.bytes ?? null
        await processFor(
          {
            directory,
            mode: 'app',
            auditPartial: markOfPartial === 'other-numbers' ? staged : undefined
          },
          async (child) => {
            await child.event('ready')
            await child.call('open')
            const report = await child.call<AppState['status']>('pass')
            await child.call('release', report.report)
            await child.call('pass')
            assert.deepEqual(
              await child.call('headwords'),
              markOfPartial === 'missing' ? ['戻った行'] : []
            )
            // No record names this audio. The sibling's valid marker cannot grant its use.
            await assertFileBytes(partOf(move.from, audio), null)
            await assertFileBytes(path.join(staged, audio), bytes)
            await assertFileBytes(path.join(staged, marker), stagedMarker)
            if (markOfPartial !== 'missing')
              await assertFileBytes(path.join(staged, log.relative), log.bytes)
            if (markOfPartial === 'other-numbers')
              assert.deepEqual(
                await child.call('partial-content-access'),
                [],
                'replacement is only stat-ed'
              )
            await child.call('close')
            await child.exit()
          }
        )
        await assertFileBytes(partOf(move.to, 'sibling.txt'), 'the other tree')
        await assertMoveWhole(directory, before, { roots: [move.from, move.to], named: [move.to] })
      })
  )
}

test(
  'a partial cannot be offered, found, chosen, used as a target, or opened at startup',
  {
    timeout: 23_000
  },
  () =>
    withMove('rename', async (f) => {
      const { directory, move, library } = f
      const { staged, former } = await partial(f, move.from)
      await put(path.join(staged, moveMaterial), materialBytes)
      const inventory = await capture(move.from)
      remember(inventory, moveMaterial, materialBytes)
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        for (const find of [undefined, true]) {
          const offered = await child.call<Offer | null>('look', { root: staged, find })
          assert.equal(offered?.kind, 'refused', 'a partial is not an ordinary or recovery choice')
        }
        const target = await child.call<MoveOffer | null>('offer', staged)
        assert.equal(target?.kind, 'refused')
        const stale: MoveOffer = {
          kind: 'move',
          path: staged,
          way: 'rename',
          files: 1,
          bytes: inventory.get(marker)!.bytes.length,
          leaves: null,
          enters: null,
          online: 0
        }
        assert.equal(await child.call('move', { offer: stale, synced: false }), 'refused')
        assert.equal(
          await child.call('choose-offer', { path: staged, library, kind: 'open' }),
          'refused'
        )
        const current = await readChoice(directory)
        assert.equal(current.root, move.from)
        assert.deepEqual(current.former, [former])
        await child.call('close')
        await child.exit()
      })
      for (const picked of [move.to, staged]) {
        await writeChoice(directory, { format: 2, root: picked, library, former: [former] })
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('start')
          const state = await child.call<AppState>('state')
          assert.notEqual(state.status.state, 'ours')
          assert.equal(state.writes, null)
          assert.equal((await readChoice(directory)).root, picked)
          await child.call('close')
          await child.exit()
        })
        await assertFileBytes(path.join(staged, moveMaterial), materialBytes)
        assert.equal((await capture(staged)).size, 0, 'the partial contains no nested library')
        assert.equal((await capture(move.to)).size, 0, 'no library was started beside the partial')
      }
      await assertMoveWhole(directory, inventory, {
        roots: [move.from, move.to, staged],
        named: [move.from]
      })
    })
)
