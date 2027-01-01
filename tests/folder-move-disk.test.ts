import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { lstat, mkdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { partOf } from './folder-app-support'
import { assertFileBytes, put } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  materialBytes,
  moveMaterial,
  numberOf,
  partialOf,
  processFor,
  readChoice,
  remember,
  withMove,
  writeChoice,
  type Running
} from './folder-move-support'

// Review 1 and 5. Contents that arrived or departed, and real directory links.
for (const restart of [false, true]) {
  test(
    'absent source and stranger reach the published copy, restart=' + restart,
    {
      timeout: 23_000
    },
    () =>
      withMove('copy', async ({ directory, move }) => {
        const staged = partialOf(move)
        await put(partOf(move.from, moveMaterial), materialBytes)
        const before = await capture(move.from)
        const stray = 'arrived-in-partial.txt'
        const intervene = async (child: Running) => {
          await child.event('copied:2')
          await assertFileBytes(path.join(staged, moveMaterial), materialBytes)
          await rm(partOf(move.from, moveMaterial))
          await put(path.join(staged, stray), 'peer data with no record')
          remember(before, stray, 'peer data with no record')
        }
        const work = { directory, points: ['copied:2'] }
        let result
        if (restart) {
          await processFor({ ...work, mode: 'core' }, async (child) => {
            await intervene(child)
            await child.kill()
          })
          result = await core({ directory })
        } else
          result = await core(work, async (child) => {
            await intervene(child)
            child.continue('copied:2')
          })
        assert.deepEqual(result, { kind: 'moved' })
        await assertFileBytes(partOf(move.to, moveMaterial), materialBytes)
        await assertFileBytes(partOf(move.to, stray), 'peer data with no record')
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      })
  )
}

for (const location of ['source', 'partial'] as const) {
  test(
    'a junction in the ' + location + ' does not expose the outside data',
    {
      timeout: 23_000
    },
    (context) =>
      withMove(
        'copy',
        async ({ directory, move }) => {
          const outside = path.join(directory, 'outside')
          const edge = 'linked-directory'
          const name = 'somebody-elses.pdf'
          const original = path.join(outside, name)
          const staged = partialOf(move)
          await put(original, materialBytes)
          // During cancellation this equality would otherwise allow removal by name.
          if (location === 'partial') await put(partOf(move.from, edge + '/' + name), materialBytes)
          const before = await capture(move.from)
          const base = location === 'source' ? partOf(move.from) : staged
          if (location === 'partial') await mkdir(staged)
          const link = path.join(base, edge)
          try {
            await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
          } catch (error) {
            if (!['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''))
              throw error
            context.skip('sandbox refuses a real directory link')
            return
          }
          const checked = { directory, auditLink: { link, outside } }
          const didNotFollow = async (child: Running) => {
            assert.deepEqual(await child.event('audit-link'), [])
          }
          if (location === 'partial') {
            await put(path.join(staged, 'vault.json'), before.get('vault.json')!.bytes)
            await writeChoice(directory, {
              ...(await readChoice(directory)),
              move: { ...move, place: await numberOf(staged) }
            })
            assert.equal((await core({ ...checked, cancel: true }, didNotFollow)).kind, 'kept')
          } else {
            assert.deepEqual(await core(checked, didNotFollow), { kind: 'moved' })
            const forwarded = await lstat(partOf(move.to, edge)).catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return undefined
                throw error
              }
            )
            assert.equal(
              forwarded,
              undefined,
              'no copied tree or junction is published from the link'
            )
          }
          await assertFileBytes(original, materialBytes)
          // The inventory reader walks real contents. Remove the test junction itself after checking.
          if (existsSync(link)) await rm(link)
          await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
        },
        { release: true }
      )
  )
}
