import assert from 'node:assert/strict'
import { rename, symlink } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { MoveOffer } from '../src/shared/contracts/folder'
import type { ImportEnd } from '../src/shared/contracts/resources'
import { partOf, query } from './folder-app-support'
import { assertBytes, assertFileBytes, put, textOf, treeOf } from './folder-support'
import {
  assertMoveWhole,
  capture,
  numberOf,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState,
  type Choice
} from './folder-move-support'

// Case 7: every refusal and recheck, provider roots sharing a name, real save and
// database restart, and a move requested while an import holds its current step.
const text = '唯一の資料'
const material = 'files/講義.pdf'

async function noMove(directory: string) {
  const { move, ...choice } = await readChoice(directory)
  assert.ok(move)
  await writeChoice(directory, choice)
  return choice
}

for (const reason of [
  'same',
  'taken',
  'inside',
  'program',
  'older',
  'no-room',
  'read-only',
  'unreadable',
  'not-here'
] as const) {
  test('move preflight: ' + reason, { timeout: 17_000 }, () =>
    withMove(reason === 'no-room' ? 'copy' : 'rename', async ({ directory, move }) => {
      const initial = await noMove(directory)
      await put(partOf(move.from, material), text)
      const inventory = await capture(move.from)
      const parked = path.join(directory, 'library-offline')
      let picked = move.to
      if (reason === 'same') picked = move.from
      if (reason === 'taken') await put(partOf(move.to), 'somebody’s ordinary file')
      if (reason === 'inside') {
        const inside = partOf(move.from, 'files')
        const alias = path.join(directory, 'alias')
        // MXC may deny a junction. In that case exercise the real nested path.
        picked = await symlink(
          inside,
          alias,
          process.platform === 'win32' ? 'junction' : 'dir'
        ).then(
          () => alias,
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
            return inside
          }
        )
      }
      if (reason === 'older') {
        await put(
          partOf(move.to, 'vault.json'),
          JSON.stringify({ layout: 1, library: initial.library })
        )
        await put(partOf(move.to, 'kept'), 'old user data')
      }
      if (reason === 'not-here') await rename(partOf(move.from), parked)
      const targetBefore = await treeOf(move.to)
      const same =
        (await numberOf(move.from)).split(':')[0] === (await numberOf(move.to)).split(':')[0]
      const other = { file: '/to/?$', effect: 'other-device' as const }
      // Only the OS answer is synthetic where a test cannot fill a volume, deny access,
      // or find a second writable temp volume. Everything else gets real disk operations.
      await processFor(
        {
          directory,
          mode: 'app',
          auditWrites: reason === 'older' ? move.to : undefined,
          programFolders: reason === 'program' ? [move.to] : [],
          faults:
            reason === 'read-only'
              ? [{ operation: 'mkdir', file: '/to/', code: 'EACCES' }]
              : reason === 'unreadable'
                ? [{ operation: 'list', file: '/to/?$', code: 'EACCES' }]
                : reason === 'no-room'
                  ? [
                      { operation: 'statfs', file: '/to(/|$)', effect: 'full' },
                      ...(same
                        ? [
                            { operation: 'stat' as const, ...other },
                            { operation: 'lstat' as const, ...other }
                          ]
                        : [])
                    ]
                  : []
        },
        async (child) => {
          await child.event('ready')
          await child.call('open')
          assert.deepEqual(await child.call('offer', picked), {
            kind: 'refused',
            path: picked,
            state: reason
          })
          assert.equal(await child.call('offer', null), null)
          if (reason === 'older') assert.deepEqual(await child.call('target-writes'), [])
          assert.deepEqual(await readChoice(directory), initial)
          await child.call('close')
          await child.exit()
        }
      )
      const targetAfter = await treeOf(move.to)
      assert.deepEqual([...targetAfter.keys()], [...targetBefore.keys()])
      for (const [file, { bytes }] of targetBefore)
        assertBytes(targetAfter.get(file)?.bytes ?? null, bytes, 'target before offer: ' + file)
      if (reason === 'not-here') await rename(parked, partOf(move.from))
      await assertMoveWhole(directory, inventory, {
        roots: [move.from, move.to],
        named: reason === 'older' ? [move.to] : []
      })
    })
  )
}

test(
  'offer identifies roots of the same provider, counts bytes, and is rechecked at confirmation',
  { timeout: 18_000 },
  () =>
    withMove('rename', async ({ directory, move }) => {
      const initial = await noMove(directory)
      await put(partOf(move.from, material), text)
      const inventory = await capture(move.from)
      const drive = [
        { root: move.from, name: 'Dropbox', place: 'account-1' },
        { root: move.to, name: 'Dropbox', place: 'account-2' }
      ]
      await processFor({ directory, mode: 'app', drive }, async (child) => {
        await child.event('ready')
        await child.call('open')
        const offer = await child.call<MoveOffer>('offer', move.to)
        assert.equal(offer.kind, 'move')
        if (offer.kind === 'move') {
          assert.equal(offer.path, move.to)
          assert.equal(offer.way, 'rename')
          assert.equal(offer.files, inventory.size)
          assert.equal(
            offer.bytes,
            [...inventory.values()].reduce((sum, file) => sum + file.bytes.length, 0)
          )
          assert.equal(offer.leaves, 'Dropbox')
          assert.equal(offer.enters, 'Dropbox')
          assert.equal(offer.online, 0)
        }
        await put(partOf(move.to), 'name newly occupied')
        assert.equal(await child.call('move', { offer, synced: true }), 'refused')
        assert.equal((await child.call<AppState>('state')).relaunched, 0)
        await child.call('close')
        await child.exit()
      })
      assert.deepEqual(await readChoice(directory), initial)
      await assertFileBytes(partOf(move.to), 'name newly occupied')
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
)

for (const save of ['refused', 'edit'] as const) {
  test('move confirms only after saving: ' + save, { timeout: 22_000 }, () =>
    withMove('rename', async ({ directory, move, library }) => {
      const initial: Choice = await noMove(directory)
      await put(partOf(move.from, material), text)
      const inventory = await capture(move.from)
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        await child.call('save-' + save)
        const offer = await child.call<MoveOffer>('offer', move.to)
        assert.equal(offer.kind, 'move')
        assert.equal(
          await child.call('move', { offer, synced: true }),
          save === 'edit' ? 'done' : 'not-saved'
        )
        const state = await child.call<AppState>('state')
        assert.equal(state.relaunched, save === 'edit' ? 1 : 0)
        await assertFileBytes(partOf(move.from, material), text)
        if (save === 'refused') {
          assert.deepEqual(await readChoice(directory), initial)
          assert.equal(state.db, library)
          await child.call('save-allowed')
        } else {
          const recorded = await readChoice(directory)
          assert.equal(recorded.root, move.from)
          assert.equal(recorded.move?.step, 'begun')
          assert.equal(recorded.move?.to, move.to)
          assert.equal(state.db, null)
          const database = path.join(
            directory,
            'userData',
            'data',
            'vaults',
            library,
            'library.sqlite'
          )
          const rows = await query<{ body_json: string }>(
            database,
            'SELECT body_json FROM notes WHERE title = ?',
            'Draft'
          )
          assert.deepEqual(
            rows.map((row) => textOf(row.body_json)),
            ['最後に入力']
          )
        }
        await child.call('close')
        await child.exit()
      })
      if (save === 'edit')
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('open')
          assert.deepEqual(await child.call('texts'), ['最後に入力'])
          assert.equal((await child.call<AppState>('state')).status.root, move.to)
          await child.call('close')
          await child.exit()
        })
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
  )
}

test(
  'the move waits for a live import to leave its present step and reports that it stopped',
  {
    timeout: 23_000
  },
  () =>
    withMove('rename', async ({ directory, move }) => {
      await noMove(directory)
      await put(partOf(move.from, material), text)
      const inventory = await capture(move.from)
      const original = path.join(directory, 'chosen.pdf')
      const bytes = Buffer.alloc(512 * 1024, 0x42)
      await put(original, bytes)
      await processFor({ directory, mode: 'app', points: ['import-copying:1'] }, async (child) => {
        await child.event('ready')
        await child.call('open')
        const importResult = child.call<ImportEnd>('import-during-move', original)
        void importResult.catch(() => {})
        await child.event('import-copying:1')
        const offer = await child.call<MoveOffer>('offer', move.to)
        const moving = child.call('move', { offer, synced: true })
        void moving.catch(() => {})
        await child.event('writer-ending')
        assert.equal((await readChoice(directory)).move, undefined)
        assert.equal(
          (await child.call<AppState>('state')).writes,
          move.from,
          'the present step can finish'
        )
        child.continue('import-copying:1')
        const stopped = await importResult
        assert.deepEqual(stopped.done, [])
        assert.equal(stopped.cancelled, true)
        assert.equal(await moving, 'done')
        assert.equal((await readChoice(directory)).move?.step, 'begun')
        await child.call('close')
        await child.exit()
      })
      await assertFileBytes(original, bytes)
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
)
