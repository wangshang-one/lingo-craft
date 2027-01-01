import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { mark, partOf } from './folder-app-support'
import { assertBytes, assertFileBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  processFor,
  readChoice,
  withMove,
  writeChoice
} from './folder-move-support'

for (const confirmed of [false, true]) {
  test(
    'M17 restart after append before notifying Windows, already confirmed=' + confirmed,
    {
      timeout: 25_000
    },
    () =>
      withMove('rename', async ({ directory, move, library }) => {
        const choice = { format: 2 as const, root: move.to, library, former: [] }
        await mark(move.to, library)
        // A second profile has no pending local edit to append again on startup.
        const author = path.join(directory, 'author')
        await writeChoice(author, choice)
        // The bytes, database and stop are real. The fixture supplies Cloud Files' answers.
        const provider = { root: move.to, name: 'Test drive' }
        let log = ''
        await processFor(
          { directory: author, mode: 'app', passDrive: { ...provider, confirmAfterNotices: 0 } },
          async (child) => {
            await child.event('ready')
            await child.call('open')
            await child.call('word', '先に')
            await child.call('ordinary-pass')
            const first = [...(await capture(move.to))].find(([file]) =>
              file.startsWith('learning/words/')
            )
            assert.ok(first)
            log = first[0]
            await put(partOf(move.from, log), first[1].bytes)
            const suffix = '/to/Lingo Craft/' + log.replaceAll('.', '\\.') + '$'
            await child.call('pause-append-notice', suffix)
            await child.call('word', '後から')
            const passing = child.call('ordinary-pass')
            void passing.catch(() => {})
            await child.call('append-notice', suffix)
            const extended = (await capture(move.to)).get(log)!.bytes
            assert.ok(extended.length > first[1].bytes.length)
            assertBytes(extended.subarray(0, first[1].bytes.length), first[1].bytes, log)
            assert.equal(
              (await child.call<string[]>('drive-notices')).length,
              1,
              'only the first append was reported'
            )
            await child.kill()
            await passing.catch(() => {})
          }
        )
        const inventory = await capture(move.to)
        const former = await capture(move.from)
        await writeChoice(directory, {
          ...choice,
          former: [{ root: move.from, library, moved: 'copy' }]
        })
        const passDrive = { ...provider, unconfirmed: log, confirmAfterNotices: confirmed ? 0 : 2 }
        await processFor({ directory, mode: 'app', passDrive }, async (child) => {
          await child.event('ready')
          await child.call('open')
          const currentLog = partOf(move.to, log).replaceAll('\\', '/')
          if (!confirmed) {
            assert.deepEqual(
              await child.call('drive-notices'),
              [currentLog],
              'startup re-notifies the unconfirmed log'
            )
            await assertFileBytes(partOf(move.from, log), former.get(log)!.bytes)
            await child.call('timer-pass')
            assert.deepEqual(
              await child.call('drive-notices'),
              [currentLog, currentLog],
              'timer re-notifies once'
            )
            await assertFileBytes(partOf(move.from, log), former.get(log)!.bytes)
          }
          for (let pass = 0; pass < 3; pass++) await child.call('timer-pass')
          await assertFileBytes(partOf(move.from, log), null)
          await assertFileBytes(partOf(move.to, log), inventory.get(log)!.bytes)
          assert.deepEqual(
            await child.call('drive-notices'),
            confirmed ? [] : [currentLog, currentLog]
          )
          assert.equal((await readChoice(directory)).root, move.to)
          await child.call('close')
          await child.exit()
        })
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
      })
  )
}
