import assert from 'node:assert/strict'
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, put, treeOf } from './folder-support'
import {
  assertMoveWhole,
  capture,
  core,
  numberOf,
  partialOf,
  processFor,
  readChoice,
  remember,
  withMove,
  type Running
} from './folder-move-support'

// Case 2: real process kills, restart/cancel, concurrent changes, safe partial publication,
// unavailable inputs and capacity, ownership, and non-ASCII names. The app suite kills at noted.
const pdf = '教材/講義.pdf'
const log = 'settings/2027-01.jsonl'
const initial = 'only original bytes'
const extended = 'only original bytes and more'
const payload = '注'.repeat(44) + '.pdf'
const long = ['日本語'.repeat(22), '長い'.repeat(24), payload].join('/')

async function seed(root: string) {
  await put(partOf(root, pdf), initial)
  await put(partOf(root, long), 'long path, whole file')
}

for (const at of [
  'made:1',
  'copied:1',
  'copied:2',
  'copied:3',
  'listed:1',
  'publishing:1',
  'named:1'
]) {
  test(
    'copy kill at ' + at + ', then resume or cancel in a fresh process',
    { timeout: 25_000 },
    async () => {
      for (const cancel of [false, true])
        await withMove(
          'copy',
          async ({ directory, move }) => {
            await seed(move.from)
            const before = await capture(move.from)
            const numbers = new Map<string, string>()
            for (const file of before.keys())
              numbers.set(file, await numberOf(partOf(move.from, file)))
            await processFor({ directory, mode: 'core', points: [at] }, async (child) => {
              await child.event(at)
              const record = await readChoice(directory)
              assert.equal(record.root, move.from)
              if (at === 'made:1') assert.equal(record.move?.place, await numberOf(partialOf(move)))
              if (at === 'copied:1') {
                assert.deepEqual([...(await treeOf(partialOf(move))).keys()], ['vault.json'])
                await assertFileBytes(
                  path.join(partialOf(move), 'vault.json'),
                  before.get('vault.json')!.bytes
                )
              }
              // Until the record of the end the full source is still here, even after naming.
              for (const [file, { bytes }] of before) {
                await assertFileBytes(partOf(move.from, file), bytes)
                assert.equal(await numberOf(partOf(move.from, file)), numbers.get(file), file)
              }
              if (at !== 'named:1') await assertFileBytes(partOf(move.to, pdf), null)
              await child.kill()
            })
            const result = await core({ directory, cancel })
            const published = at === 'named:1'
            assert.equal(result.kind, cancel && !published ? 'kept' : 'moved')
            if (cancel && !published) {
              assert.deepEqual(result, { kind: 'kept', why: 'cancelled' })
              assert.equal(existsSync(partialOf(move)), false)
              await assertFileBytes(partOf(move.to, pdf), null)
            } else
              for (const [file, { bytes }] of before)
                await assertFileBytes(partOf(move.to, file), bytes)
            await assertMoveWhole(directory, before, {
              roots: [move.from, move.to]
            })
          },
          { release: true }
        )
    }
  )
}

const copiedLog = 'copied:2' // This fixture has only the marker and the journal.

async function assertJournalConflict(
  result: Awaited<ReturnType<typeof core>>,
  source: string,
  staged: string,
  sourceText: string,
  stagedText: string
) {
  assert.equal(result.kind, 'kept', 'a non-continuation must stop the move')
  assert.equal(result.file?.replaceAll('\\', '/'), log, 'the conflicting journal is named')
  await assertFileBytes(source, sourceText)
  await assertFileBytes(staged, stagedText)
}

for (const restart of [false, true]) {
  for (const [change, replacement] of [
    ['same length', 'x'.repeat(initial.length)],
    ['shorter', initial.slice(0, -4)]
  ] as const) {
    test(
      'reject a divergent journal: ' + change + ', restart=' + restart,
      { timeout: 21_000 },
      () =>
        withMove(
          'copy',
          async ({ directory, move }) => {
            const source = partOf(move.from, log)
            const staged = path.join(partialOf(move), log)
            await put(source, initial)
            const before = await capture(move.from)
            const at = { directory, points: [copiedLog] }
            const changeSource = async (child: Running) => {
              await child.event(copiedLog)
              await assertFileBytes(staged, initial)
              await put(source + '.new', replacement)
              await rename(source + '.new', source) // A new file version, even if the size is unchanged.
            }
            let result
            if (restart) {
              await processFor({ ...at, mode: 'core' }, async (child) => {
                await changeSource(child)
                await child.kill()
              })
              result = await core({ directory })
            } else {
              result = await core(at, async (child) => {
                await changeSource(child)
                child.continue(copiedLog)
              })
            }
            await assertJournalConflict(result, source, staged, replacement, initial)
            await assertFileBytes(partOf(move.to, log), null)
            await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
          },
          { release: true }
        )
    )
  }
}

test(
  'reject a divergent journal installed after the replacement comparison began',
  {
    timeout: 24_000
  },
  () =>
    withMove(
      'copy',
      async ({ directory, move }) => {
        const source = partOf(move.from, log)
        const staged = path.join(partialOf(move), log)
        const peer = 'different peer log'
        await put(source, initial)
        const before = await capture(move.from)
        await processFor({ directory, mode: 'core', points: [copiedLog] }, async (child) => {
          await child.event(copiedLog)
          await assertFileBytes(staged, initial)
          await child.kill()
        })
        await appendFile(source, ' and more')
        const point = 'disk:read-old-log:1'
        const result = await core(
          {
            directory,
            points: [point],
            faults: [
              {
                operation: 'read',
                file: '\\.partial/settings/2027-01\\.jsonl$',
                after: true,
                point: 'read-old-log'
              }
            ]
          },
          async (child) => {
            // The comparison's disk read has returned the earlier bytes; the
            // comparison at replacement must still validate what is held then.
            await child.event(point)
            await assertFileBytes(staged, initial)
            await put(staged, peer)
            child.continue(point)
          }
        )
        await assertJournalConflict(result, source, staged, extended, peer)
        await assertFileBytes(partOf(move.to, log), null)
        await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
      },
      { release: true }
    )
)

for (const restart of [false, true]) {
  for (const change of ['gone', 'same-size', 'pdf-append', 'log-append'] as const) {
    test(
      'copy ' + change + (restart ? ' after a kill' : ' during the run'),
      { timeout: 21_000 },
      () =>
        withMove(
          'copy',
          async ({ directory, move }) => {
            const relative = change === 'log-append' ? log : pdf
            const source = partOf(move.from, relative)
            const staged = path.join(partialOf(move), relative)
            await put(source, initial)
            const before = await capture(move.from)
            const changeSource = async () => {
              if (change === 'gone') await rm(source)
              else if (change === 'same-size') await put(source, 'x'.repeat(initial.length))
              else await appendFile(source, ' and more')
            }
            // Select the copy of the data file rather than relying on listing order (the marker
            // is also a file). A second process makes the change while the mover is stopped.
            const points = ['copied']
            const atData = async (child: Parameters<Parameters<typeof processFor>[1]>[0]) => {
              for (let count = 1; count <= before.size; count++) {
                const at = 'copied:' + count
                await child.event(at)
                if (
                  await import('node:fs/promises')
                    .then((fs) => fs.stat(staged))
                    .then(
                      () => true,
                      () => false
                    )
                )
                  return at
                child.continue(at)
              }
              return assert.fail('copy never reached ' + relative)
            }
            let result
            if (restart) {
              await processFor({ directory, mode: 'core', points }, async (child) => {
                await atData(child)
                await child.kill()
              })
              await changeSource()
              result = await core({ directory, cancel: change === 'gone' })
            } else {
              result = await core({ directory, points }, async (child) => {
                const at = await atData(child)
                await changeSource()
                if (change === 'gone') await child.call('cancel-core')
                // Remaining copied steps, including an appended journal, cannot block here.
                await child.call('unpause', 'copied')
                child.continue(at)
              })
            }
            if (change === 'log-append') {
              assert.deepEqual(result, { kind: 'moved' })
              await assertFileBytes(partOf(move.to, relative), extended)
            } else {
              assert.equal(result.kind, 'kept')
              await assertFileBytes(staged, initial)
              await assertFileBytes(partOf(move.to, relative), null)
              if (result.kind === 'kept') assert.equal(result.rest, path.basename(partialOf(move)))
              await assertFileBytes(
                path.join(partialOf(move), 'vault.json'),
                before.get('vault.json')!.bytes
              )
              if (change !== 'gone') {
                if (result.kind === 'kept')
                  assert.ok(result.file?.endsWith(path.basename(relative)))
                const replacement = change === 'same-size' ? 'x'.repeat(initial.length) : extended
                await assertFileBytes(source, replacement)
              }
            }
            await assertMoveWhole(directory, before, {
              roots: [move.from, move.to]
            })
          },
          { release: true }
        )
    )
  }
}

test(
  'second and later listings carry arrivals, append-only versions and departed sources',
  { timeout: 19_000 },
  () =>
    withMove('copy', async ({ directory, move }) => {
      const late = '教材/遅い.pdf'
      const later = '教材/さらに遅い.pdf'
      await seed(move.from)
      await put(partOf(move.from, log), initial)
      const before = await capture(move.from)
      const result = await core(
        { directory, points: ['copied:3', 'listed:1', 'listed:2'] },
        async (child) => {
          await child.event('copied:3')
          await put(partOf(move.from, late), 'arrived in first round')
          remember(before, late, 'arrived in first round')
          child.continue('copied:3')
          await child.event('listed:1')
          await appendFile(partOf(move.from, log), ' and more')
          await put(partOf(move.from, later), 'arrived in second round')
          remember(before, later, 'arrived in second round')
          child.continue('listed:1')
          await child.event('listed:2')
          await rm(partOf(move.from, pdf))
          child.continue('listed:2')
        }
      )
      assert.deepEqual(result, { kind: 'moved' })
      await assertFileBytes(partOf(move.to, log), extended)
      for (const name of [pdf, late, later])
        await assertFileBytes(partOf(move.to, name), before.get(name)!.bytes)
      await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
    })
)

test('five unsettled listings stop instead of publishing a stale copy', { timeout: 17_000 }, () =>
  withMove('copy', async ({ directory, move }) => {
    await put(partOf(move.from, log), '0\n')
    const before = await capture(move.from)
    const result = await core(
      {
        directory,
        points: ['copied', 'listed:1', 'listed:2', 'listed:3', 'listed:4']
      },
      async (child) => {
        for (const at of ['copied:1', 'copied:2']) {
          await child.event(at)
          if (
            await stat(path.join(partialOf(move), log)).then(
              () => true,
              () => false
            )
          ) {
            await appendFile(partOf(move.from, log), 'first update\n')
            await child.call('unpause', 'copied')
            child.continue(at)
            break
          }
          child.continue(at)
        }
        for (const at of ['listed:1', 'listed:2', 'listed:3', 'listed:4']) {
          await child.event(at)
          await appendFile(partOf(move.from, log), at + '\n')
          child.continue(at)
        }
      }
    )
    assert.equal(result.kind, 'kept')
    if (result.kind === 'kept') assert.equal(result.why, 'changing')
    await assertFileBytes(partOf(move.to, log), null)
    await assertMoveWhole(directory, before, {
      roots: [move.from, move.to]
    })
  })
)

for (const problem of [
  'no-room',
  'unreadable',
  'foreign-partial',
  'unrecorded-partial',
  'empty-partial',
  'target',
  'source'
] as const) {
  test('copy pending or refused: ' + problem, { timeout: 22_000 }, () =>
    withMove('copy', async ({ directory, move, library }) => {
      await seed(move.from)
      const before = await capture(move.from)
      const partial = partialOf(move)
      const stranger = path.join(move.to, 'Lingo Craft.' + randomUUID() + '.partial')
      const parked = path.join(directory, 'old-source')
      if (problem === 'empty-partial') await mkdir(partial)
      const emptyPlace = problem === 'empty-partial' ? await numberOf(partial) : undefined
      if (problem === 'unrecorded-partial')
        await put(path.join(partial, pdf), 'foreign surviving bytes')
      if (problem === 'foreign-partial') await put(path.join(stranger, pdf), 'other move’s partial')
      const add = problem === 'source' || problem === 'target'
      if (add) {
        const at = problem === 'target' ? 'publishing:1' : 'copied:1'
        await processFor({ directory, mode: 'core', points: [at] }, async (child) => {
          await child.event(at)
          if (problem === 'source') {
            await rename(partOf(move.from), parked)
            await mark(move.from, library)
            await put(partOf(move.from, pdf), 'different directory, same library marker')
          }
          if (problem === 'target') {
            await mark(move.to, library)
            await put(partOf(move.to, pdf), 'new target, same marker')
            // Drive deletion after copying: the partial now holds the only original.
            await rm(partOf(move.from, pdf))
          }
          await child.kill()
        })
      }
      // Fault injection represents an exhausted or temporarily inaccessible filesystem
      // without filling a volume or working on its permissions.
      const result = await core({
        directory,
        faults:
          problem === 'unreadable'
            ? [{ operation: 'read', file: '講義\\.pdf$', code: 'EACCES' }]
            : problem === 'no-room'
              ? [{ operation: 'mkdir', file: '\\.partial$', code: 'ENOSPC' }]
              : []
      })
      if (problem === 'empty-partial') {
        assert.deepEqual(result, { kind: 'moved' })
        assert.equal(await numberOf(partOf(move.to)), emptyPlace)
      } else if (problem === 'foreign-partial') {
        assert.equal(result.kind, 'moved')
        await assertFileBytes(path.join(stranger, pdf), 'other move’s partial')
      } else {
        assert.notEqual(result.kind, 'moved')
        if (problem === 'no-room' || problem === 'unreadable') {
          assert.equal(result.kind, 'kept')
          if (result.kind === 'kept') assert.equal(result.why, problem)
        }
      }
      if (problem === 'unrecorded-partial')
        await assertFileBytes(path.join(partial, pdf), 'foreign surviving bytes')
      if (problem === 'target') {
        await assertFileBytes(partOf(move.to, pdf), 'new target, same marker')
        assert.equal(result.kind, 'ask')
        await assertFileBytes(path.join(partial, pdf), initial)
      }
      await assertMoveWhole(directory, before, {
        roots: [move.from, move.to],
        extras: [parked]
      })
    })
  )
}

for (const restart of [false, true]) {
  test(
    'a partial journal cannot be changed between comparison and replacement, restart=' + restart,
    {
      timeout: 21_000
    },
    () =>
      withMove('copy', async ({ directory, move }) => {
        const source = partOf(move.from, log)
        const staged = path.join(partialOf(move), log)
        await put(source, initial)
        const before = await capture(move.from)
        const points = ['copied']
        const stop = async (child: Parameters<Parameters<typeof processFor>[1]>[0]) => {
          for (let i = 1; i <= 2; i++) {
            const at = 'copied:' + i
            await child.event(at)
            if (
              await import('node:fs/promises')
                .then((fs) => fs.stat(staged))
                .then(
                  () => true,
                  () => false
                )
            )
              return at
            child.continue(at)
          }
          return assert.fail('journal never reached the partial folder')
        }
        const swap = { file: '\\.partial/settings/2027-01\\.jsonl$', point: 'swap-log' }
        const faults = [
          { operation: 'replace', ...swap },
          { operation: 'write', ...swap },
          { operation: 'append', ...swap }
        ] as const
        const race = async (child: Parameters<Parameters<typeof processFor>[1]>[0]) => {
          // This is the disk operation that would actually modify the existing log.
          await child.event('disk:swap-log:1')
          // This write may be denied by a correctly held handle. The appended prefix must
          // survive in either case; if the peer got its write through, its version must stay.
          const peer = 'peer changed staged log'
          const wrote = await put(staged, peer).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              assert.match(error.code ?? '', /EBUSY|EACCES|EPERM/)
              return false
            }
          )
          child.continue('disk:swap-log:1')
          return wrote
        }
        let wrote = false
        let result
        if (restart) {
          await processFor({ directory, mode: 'core', points }, async (child) => {
            await stop(child)
            await child.kill()
          })
          await appendFile(source, ' and more')
          result = await core({ directory, points: ['disk:swap-log:1'], faults }, async (child) => {
            wrote = await race(child)
          })
        } else {
          result = await core(
            { directory, points: [...points, 'disk:swap-log:1'], faults },
            async (child) => {
              const at = await stop(child)
              await appendFile(source, ' and more')
              await child.call('unpause', 'copied')
              child.continue(at)
              wrote = await race(child)
            }
          )
        }
        if (wrote) {
          assert.equal(result.kind, 'kept')
          await assertFileBytes(staged, 'peer changed staged log')
        } else {
          assert.equal(result.kind, 'moved')
          await assertFileBytes(partOf(move.to, log), extended)
        }
        await assertMoveWhole(directory, before, {
          roots: [move.from, move.to]
        })
      })
  )
}

test('import temporaries stay behind during a complete copy', { timeout: 16_000 }, () =>
  withMove('copy', async ({ directory, move }) => {
    const staged = 'files/pdf/.~' + randomUUID() + '.' + randomUUID() + '.import'
    await put(partOf(move.from, staged), 'stranded import bytes')
    const before = await capture(move.from)
    assert.deepEqual(await core({ directory }), { kind: 'moved' })
    await assertFileBytes(partOf(move.from, staged), 'stranded import bytes')
    await assertFileBytes(partOf(move.to, staged), null)
    await assertMoveWhole(directory, before, { roots: [move.from, move.to] })
  })
)
