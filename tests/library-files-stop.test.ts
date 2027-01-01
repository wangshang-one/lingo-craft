import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { createDiskFiles } from '../src/main/folder'
import { open, rename, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { ImportStep } from '../src/main/folder/imports'
import type { Imports } from '../src/main/folder/imports'
import {
  assertBytes,
  assertSomeFileBytes,
  DAY,
  put,
  withDiskFaults,
  withWorld,
  type Computer
} from './folder-support'
import { bytesAt } from './library-support'
import {
  assertSurvives,
  noImportCopies,
  assertWholeRecords,
  copiesOnDisk,
  digest,
  expectImport,
  importRows,
  picked,
  quietProgress,
  replaceSameSizeAndTime,
  stagedFile,
  streamedDigest,
  usingFiles
} from './library-files-support'
import type { ImportWork } from './library-files-stop-worker'

const steps: readonly ImportStep[] = [
  'noted',
  'copying',
  'copied',
  'digest-noted',
  'published',
  'recorded'
]
const bytes = Buffer.alloc(2 * 1024 * 1024, 0x61)
const alien = Buffer.alloc(bytes.length, 0x62)
const oldTime = new Date('2026-11-01T10:00:00Z')

async function worker(
  a: Computer,
  source: string,
  options: {
    stop?: ImportStep
    resume?: boolean
    expectedDigest?: string
    beforeRestart?: () => Promise<void>
  }
) {
  const { stop, expectedDigest, beforeRestart } = options
  const work: ImportWork = {
    directory: a.directory,
    root: a.root,
    device: a.deviceId,
    source,
    stop,
    resume: options.resume,
    expectedDigest
  }
  const input = path.join(a.directory, 'import-work.json')
  await put(input, JSON.stringify(work))
  a.close()
  const child = spawn(
    process.execPath,
    [
      '--max-old-space-size=96',
      '--import',
      'tsx',
      path.join(import.meta.dirname, 'library-files-stop-worker.ts'),
      input
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let output = ''
  let errors = ''
  let killed = false
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk
    if (!killed && stop && output.includes(JSON.stringify({ stop }) + '\n'))
      killed = child.kill('SIGKILL')
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    errors += chunk
  })
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('error', (error) => {
      errors += String(error)
    })
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
  try {
    const { code, signal } = await closed
    if (stop) {
      assert.ok(killed, 'worker failed to reach ' + stop + '\n' + errors)
      assert.equal(signal, 'SIGKILL', errors)
    } else assert.deepEqual({ code, signal }, { code: 0, signal: null }, errors)
    await beforeRestart?.()
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill('SIGKILL')
      await closed
    }
    await a.open()
  }
}

test(
  '2: a 128 MiB import streams under its 96 MiB additional memory allowance',
  { timeout: 25_000 },
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'large.pdf', 'first block')
      const handle = await open(source, 'r+')
      try {
        await handle.write(Buffer.from('middle'), 0, 6, 64 * 1024 * 1024)
        await handle.write(Buffer.from('last block'), 0, 10, 128 * 1024 * 1024 - 10)
      } finally {
        await handle.close()
      }
      await worker(a, source, { expectedDigest: await streamedDigest(source) })
    })
)

for (const step of steps) {
  for (const sourceState of ['there', 'overwritten', 'same attributes', 'gone'] as const) {
    test('3: kill at ' + step + '; original ' + sourceState, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'interrupted.pdf', bytes)
        await utimes(source, oldTime, oldTime)
        // Before a complete copy exists, preserve the picked file under another name.
        // The user can move it away, but the importer must never use the replacement.
        const noWholeCopy = step === 'noted' || step === 'copying'
        const savedOriginal = source + '.user-kept'
        await worker(a, source, {
          stop: step,
          async beforeRestart() {
            await assertSurvives(a, noWholeCopy ? source : null, bytes)
            if (sourceState !== 'there' && noWholeCopy) await rename(source, savedOriginal)
            if (sourceState === 'overwritten') await put(source, 'wrong bytes')
            if (sourceState === 'same attributes') {
              if (noWholeCopy) {
                await put(source, alien)
                await utimes(source, oldTime, oldTime)
                const [saved, replacement] = await Promise.all([
                  stat(savedOriginal, { bigint: true }),
                  stat(source, { bigint: true })
                ])
                assert.deepEqual(
                  [replacement.size, replacement.mtimeNs],
                  [saved.size, saved.mtimeNs]
                )
                assert.notEqual(replacement.ino, saved.ino)
              } else await replaceSameSizeAndTime(source, alien)
            }
            if (sourceState === 'gone' && !noWholeCopy) await rm(source)
          }
        })
        const row = importRows(a)[0]
        assert.equal(!!row, step !== 'recorded')
        if (step === 'copying') {
          const count = (await stat(stagedFile(a, row))).size
          assert.ok(count > 0 && count < bytes.length, 'actually killed inside the copy')
        }
        await usingFiles(a, async ({ imports }) => {
          const result = await imports.resume()
          if (step === 'recorded') {
            assert.deepEqual(result.done, [])
            assert.equal(a.resources.list().length, 1)
            await noImportCopies(a)
          } else if (sourceState === 'there' || step === 'digest-noted' || step === 'published') {
            const record = await expectImport(a, result, source, bytes, row.asset_id)
            assert.equal(record.resourceId, row.resource_id)
            await noImportCopies(a)
            assert.deepEqual(importRows(a), [])
          } else {
            assert.deepEqual(result.done, [])
            assert.deepEqual(result.problems, [
              {
                source,
                problem: sourceState === 'gone' ? 'unreadable' : 'changed'
              }
            ])
            assert.deepEqual(a.resources.list(), [])
            if (step === 'noted') {
              assert.deepEqual(
                importRows(a),
                [row],
                'the row retains its IDs even when temporarily empty'
              )
              assert.deepEqual((await imports.resume()).problems, [])
              const late = stagedFile(a, row)
              await put(late, bytes)
              await expectImport(a, await imports.keep(row.copy), late, bytes)
              assert.deepEqual(importRows(a), [])
            } else assert.deepEqual(importRows(a), [row])
            if (step === 'copied') assertBytes(await bytesAt(stagedFile(a, row)), bytes)
          }
          if (noWholeCopy && sourceState !== 'there')
            assertBytes(await bytesAt(savedOriginal), bytes)
          else
            await assertSurvives(
              a,
              noWholeCopy && a.resources.list().length === 0 ? source : null,
              bytes
            )
          await assertWholeRecords(a)
        })
      })
    )
  }
}

for (const alteration of ['half', 'missing'] as const) {
  test(
    '3: digest noted, ' +
      alteration +
      ' staging; do not accept another digest from an apparently unchanged source',
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'restored-time.pdf', bytes)
        await utimes(source, oldTime, oldTime)
        await worker(a, source, { stop: 'digest-noted' })
        const [row] = importRows(a)
        assert.equal(row.digest, digest(bytes))
        await assertSurvives(a, null, bytes)
        const staged = stagedFile(a, row)
        if (alteration === 'half') await truncate(staged, bytes.length / 2)
        else await rm(staged)
        const real = await stat(source, { bigint: true })
        await writeFile(source, alien)
        await utimes(source, oldTime, oldTime)
        const changed = await stat(source, { bigint: true })
        assert.deepEqual(
          [changed.ino, changed.mtimeNs, changed.size],
          [real.ino, real.mtimeNs, real.size]
        )
        await usingFiles(a, async ({ imports }) => {
          const result = await imports.resume()
          assert.deepEqual(result.problems, [{ source, problem: 'changed' }])
          assert.deepEqual(result.done, [])
          assert.deepEqual(a.resources.list(), [])
          assert.equal(importRows(a)[0].digest, digest(bytes))
          if (alteration === 'half')
            assertBytes(await bytesAt(staged), bytes.subarray(0, bytes.length / 2))
          assertBytes(await bytesAt(source), alien)
        })
      })
  )
}

test('3: old .import files survive this computer and a second computer’s full passes, then keep saves an explicit new entry', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'stranded.pdf', bytes)
    await worker(a, source, { stop: 'copied' })
    const [row] = importRows(a)
    const stage = stagedFile(a, row)
    await rm(source)
    await assertSurvives(a, null, bytes)
    await utimes(
      stage,
      new Date(a.now().getTime() - 3 * DAY),
      new Date(a.now().getTime() - 3 * DAY)
    )
    const own = await a.pass({ full: true })
    assert.deepEqual(own.material?.unrecorded, [])
    const b = await world.computer('B', { library: a.libraryId, root: a.root })
    const peer = await b.pass({ full: true })
    assert.deepEqual(peer.material?.unrecorded, [row.staged])
    assertBytes(await bytesAt(stage), bytes)
    await usingFiles(a, async ({ imports }) => {
      assert.deepEqual((await imports.resume()).problems, [{ source, problem: 'unreadable' }])
      const result = await imports.keep(row.copy)
      const asset = await expectImport(a, result, stage, bytes)
      assert.notEqual(asset.assetId, row.asset_id)
      assert.notEqual(asset.resourceId, row.resource_id)
      assert.equal(asset.originalName, row.name)
      assert.deepEqual(importRows(a), [])
      assertBytes(await bytesAt(stage), null)
    })
  }))

test('3: keep can save a half copy as a new file and leaves a different file put at its temporary name', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'half.pdf', bytes)
    await worker(a, source, { stop: 'copying' })
    const [row] = importRows(a)
    const stage = stagedFile(a, row)
    const half = await bytesAt(stage)
    assert.ok(half && half.length > 0 && half.length < bytes.length)
    await assertSurvives(a, source, bytes)
    await rm(source)
    await usingFiles(
      a,
      async ({ imports }) => {
        const kept = await expectImport(a, await imports.keep(row.copy), stage, half)
        assert.notEqual(kept.assetId, row.asset_id)
        assertBytes(await bytesAt(stage), Buffer.alloc(half.length, 0x48))
        assert.deepEqual(importRows(a), [])
      },
      {
        async step(step, file) {
          if (step === 'published' && file === stage)
            await put(stage, Buffer.alloc(half.length, 0x48))
        }
      }
    )
  }))

test('3: resume compares the contents of a taken place, leaves its occupant and publishes the sole copy elsewhere', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'collision.pdf', bytes)
    await worker(a, source, { stop: 'digest-noted' })
    const [row] = importRows(a)
    await rm(source)
    const occupied = a.part('files/pdf/' + row.copy + '/collision.pdf')
    await put(occupied, alien)
    await assertSurvives(a, source, bytes)
    await usingFiles(a, async ({ imports }) => {
      const actual = await expectImport(a, await imports.resume(), source, bytes, row.asset_id)
      assert.equal(actual.resourceId, row.resource_id)
      assert.notEqual(actual.copy, row.copy)
      assertBytes(await bytesAt(stagedFile(a, row)), null)
      assertBytes(await bytesAt(occupied), alien)
      assert.deepEqual(importRows(a), [])
      await assertWholeRecords(a)
    })
  }))

for (const when of ['digest-noted'] as const) {
  test('3: replacing the staged file before read-back cannot record the impostor', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'impostor.pdf', bytes)
      let replaced: string | undefined
      await usingFiles(
        a,
        async ({ imports }) => {
          const report = await imports.start([{ source }], quietProgress)
          assert.ok(replaced)
          assert.deepEqual(report.done, [])
          assert.deepEqual(a.resources.list(), [])
          await assertSurvives(a, source, bytes)
        },
        {
          async step(step) {
            if (step !== when) return
            const [row] = importRows(a)
            replaced = stagedFile(a, row)
            await put(replaced, alien)
          }
        }
      )
    }))
}

for (const when of ['copying', 'copied'] as const) {
  test('2, 3: cancel at ' + when + ' stops the batch and preserves the picked bytes', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'cancel.pdf', bytes)
      const second = await picked(a, 'never-started.pdf', 'next file')
      let importer: Imports
      let cancelled = false
      await usingFiles(
        a,
        async ({ imports }) => {
          importer = imports
          const report = await imports.start([{ source }, { source: second }], quietProgress)
          assert.ok(cancelled)
          assert.ok(report.done.every((one) => one.source !== second))
          assert.deepEqual(report.problems, [], 'what the user stopped has not failed')
          assert.ok(!a.resources.list().some((asset) => asset.originalName === 'never-started.pdf'))
          if (when === 'copied') await expectImport(a, report, source, bytes)
          else assert.deepEqual(report.done, [])
          await assertSurvives(a, when === 'copied' ? null : source, bytes)
        },
        {
          step(step) {
            if (step !== when || cancelled) return
            if (when === 'copying') assert.ok(importRows(a)[0].digest === null)
            cancelled = true
            importer.cancel()
          }
        }
      )
    })
  )
}

test('3: a real complete copy stays when flush fails after the source disappears', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'flush-error.pdf', bytes)
    // The bytes and handles are real. The disk error is injected at flush because a
    // normal fixture volume cannot be forced to fail that one physical flush.
    let flushFailed = false
    await withDiskFaults(
      {
        flushFails: (file) => {
          if (!file.endsWith('.import')) return false
          rmSync(source)
          flushFailed = true
          return true
        }
      },
      async () => {
        await usingFiles(a, async ({ imports }) => {
          const result = await imports.start([{ source }], quietProgress)
          assert.deepEqual(result.done, [])
          assert.equal(result.problems.length, 1)
          assert.ok(flushFailed)
          assertBytes(await bytesAt(source), null)
          assert.equal(importRows(a)[0].digest, null)
          assertSomeFileBytes(
            [...(await copiesOnDisk(a))]
              .filter(([name]) => name.endsWith('.import'))
              .map(([, file]) => file.bytes),
            bytes,
            'a complete temporary survives the failed flush'
          )
        })
      }
    )
  }))

for (const change of ['removed', 'overwritten', 'replaced'] as const) {
  test('3: original ' + change + ' between the last byte and checking the open source', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'at-last-byte.pdf', bytes)
      await utimes(source, oldTime, oldTime)
      let acted = false
      await usingFiles(
        a,
        async ({ imports }) => {
          const result = await imports.start([{ source }], quietProgress)
          assert.ok(acted)
          await assertSurvives(a, null, bytes)
          await assertWholeRecords(a)
          await expectImport(a, result, source, bytes)
        },
        {
          async step(step) {
            if (step !== 'copied' || acted) return
            if (change === 'removed') await rm(source)
            else if (change === 'overwritten') await writeFile(source, alien)
            else await replaceSameSizeAndTime(source, alien)
            acted = true
          }
        }
      )
    })
  )
}

for (const damaged of ['half', 'absent'] as const) {
  test(
    '3: resume after a lost or shortened staged file (' +
      damaged +
      ') reuses the IDs and verifies the still-present source',
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'try-again.pdf', bytes)
        await worker(a, source, { stop: 'digest-noted' })
        await assertSurvives(a, null, bytes)
        const [row] = importRows(a)
        const staged = stagedFile(a, row)
        if (damaged === 'half') await truncate(staged, bytes.length / 2)
        else await rm(staged)
        await usingFiles(a, async ({ imports }) => {
          const asset = await expectImport(a, await imports.resume(), source, bytes, row.asset_id)
          assert.equal(asset.resourceId, row.resource_id)
          assert.deepEqual(importRows(a), [])
          await assertSurvives(a, source, bytes)
        })
      })
  )
}

test('3: recopy compares against the durable digest even when the source identity still matches', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'digest-proof.pdf', bytes)
    await worker(a, source, { stop: 'digest-noted' })
    await assertSurvives(a, null, bytes)
    const [row] = importRows(a)
    await rm(stagedFile(a, row))
    // Simulate durable metadata for different bytes while the filesystem reports
    // the original identity and times. This isolates comparison of the recopy
    // from the earlier identity guard, including filesystems that track ctime.
    a.engine.transaction((db) =>
      db.prepare('UPDATE file_imports SET digest = ? WHERE copy = ?').run(digest(alien), row.copy)
    )
    await usingFiles(a, async ({ imports }) => {
      const result = await imports.resume()
      assert.deepEqual(result.done, [])
      assert.deepEqual(result.problems, [{ source, problem: 'changed' }])
      assert.deepEqual(a.resources.list(), [])
      assert.equal(importRows(a)[0].digest, digest(alien))
      await assertSurvives(a, source, bytes)
    })
  }))

for (const earlier of ['prefix', 'whole match', 'shorter', 'equal', 'longer'] as const) {
  test('3: re-copy verifies an earlier temporary before clearing: ' + earlier, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'recopy.pdf', bytes)
      await worker(a, source, { stop: 'copying' })
      const [row] = importRows(a)
      const originalStage = stagedFile(a, row)
      const size =
        earlier === 'shorter'
          ? bytes.length / 2
          : earlier === 'longer'
            ? bytes.length + 1
            : bytes.length
      const replacement =
        earlier === 'prefix' || earlier === 'whole match' ? null : Buffer.alloc(size, 0x62)
      const expectedSecond = row.staged.slice(0, -'.import'.length) + '.2.import'
      let copied = false
      await usingFiles(
        a,
        async ({ imports }) => {
          const retained = replacement ? [row.staged] : []
          await expectImport(a, await imports.resume(), source, bytes, row.asset_id, retained)
          assert.ok(copied)
          assertBytes(await bytesAt(originalStage), replacement)
          await noImportCopies(a, undefined, retained)
        },
        {
          async step(step) {
            if (step !== 'copied') return
            assertBytes(await bytesAt(a.part(expectedSecond)), bytes)
            assert.ok(await bytesAt(originalStage), 'earlier temporary still exists before record')
            if (earlier === 'whole match') await put(originalStage, bytes)
            else if (replacement) await put(originalStage, replacement)
            copied = true
          }
        }
      )
    })
  )
}

for (const secondStop of ['copied', 'digest-noted'] as const) {
  test(
    '3: a second stop at ' +
      secondStop +
      ' leaves the larger staging file recoverable without the original',
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'twice-stopped.pdf', bytes)
        await worker(a, source, { stop: 'copying' })
        const [first] = importRows(a)
        const firstFile = stagedFile(a, first)
        const prefix = await bytesAt(firstFile)
        assert.ok(prefix && prefix.length > 0 && prefix.length < bytes.length)
        const secondName = first.staged.slice(0, -'.import'.length) + '.2.import'
        const secondFile = a.part(secondName)
        await worker(a, source, {
          resume: true,
          stop: secondStop,
          async beforeRestart() {
            await rm(source)
            assertBytes(await bytesAt(firstFile), prefix)
            assertBytes(await bytesAt(secondFile), bytes)
            await assertSurvives(a, null, bytes)
          }
        })
        const [pending] = importRows(a)
        assert.equal(pending.asset_id, first.asset_id)
        assert.equal(pending.resource_id, first.resource_id)
        assert.equal(pending.digest, secondStop === 'digest-noted' ? digest(bytes) : null)
        await usingFiles(a, async ({ imports }) => {
          const result = await imports.resume()
          if (secondStop === 'digest-noted') {
            const asset = await expectImport(a, result, source, bytes, first.asset_id)
            assert.equal(asset.resourceId, first.resource_id)
            await noImportCopies(a)
          } else {
            assert.deepEqual(result.done, [])
            assert.deepEqual(result.problems, [{ source, problem: 'unreadable' }])
            assert.deepEqual(importRows(a), [pending])
            assertBytes(await bytesAt(firstFile), prefix)
            assertBytes(await bytesAt(secondFile), bytes)
            const peer = await world.computer('peer', { root: a.root, library: a.libraryId })
            const old = new Date(peer.now().getTime() - 2 * DAY)
            for (const file of [firstFile, secondFile]) await utimes(file, old, old)
            const report = await peer.pass({ full: true })
            assert.deepEqual(
              [...(report.material?.unrecorded ?? [])].sort(),
              [first.staged, secondName].sort()
            )
            const kept = await expectImport(a, await imports.keep(first.copy), secondFile, bytes)
            assert.notEqual(kept.assetId, first.asset_id)
            assert.notEqual(kept.resourceId, first.resource_id)
            assert.equal(kept.originalName, first.name)
            assertBytes(await bytesAt(secondFile), null)
          }
          assert.deepEqual(importRows(a), [])
          await assertSurvives(a, null, bytes)
        })
      })
  )
}

test('3: a pending import resumes after moving the library with only its staged copy', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'movable.pdf', bytes)
    await worker(a, source, { stop: 'digest-noted' })
    const [row] = importRows(a)
    const previousStage = stagedFile(a, row)
    const previousRoot = a.root
    const newRoot = path.join(world.directory, 'moved cloud')
    a.close()
    try {
      await rename(previousRoot, newRoot)
      a.root = newRoot
      await rm(source)
    } finally {
      await a.open()
    }
    assertBytes(await bytesAt(previousStage), null)
    assertBytes(await bytesAt(stagedFile(a, row)), bytes)
    await usingFiles(a, async ({ imports }) => {
      const saved = await expectImport(a, await imports.resume(), source, bytes, row.asset_id)
      assert.equal(saved.resourceId, row.resource_id)
      await noImportCopies(a)
      assert.deepEqual(importRows(a), [])
      await assert.rejects(stat(previousRoot), { code: 'ENOENT' })
    })
  }))

test('3: a byte-identical earlier temporary replaced after its cleanup read stays', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'cleanup-race.pdf', bytes)
    await worker(a, source, { stop: 'copying' })
    const [row] = importRows(a)
    const staged = stagedFile(a, row)
    const prefix = await bytesAt(staged)
    assert.ok(prefix && prefix.length > 0 && prefix.length < bytes.length)
    const time = new Date('2026-11-01T10:00:00Z')
    await utimes(staged, time, time)
    const sibling = await picked(a, 'replacement.pdf', prefix)
    await utimes(sibling, time, time)
    const before = await stat(staged, { bigint: true })
    const replacement = await stat(sibling, { bigint: true })
    assert.notEqual(before.ino, replacement.ino)
    const { open: diskOpen, readFile: diskRead } = fs
    const disk = createDiskFiles()
    let replaced = false
    let resuming = false
    async function afterRead(file: unknown) {
      if (!resuming || file !== staged || replaced || importRows(a).length !== 0) return
      replaced = true
      await rename(sibling, staged)
    }
    fs.readFile = (async (
      file: Parameters<typeof diskRead>[0],
      options: Parameters<typeof diskRead>[1]
    ) => {
      const data = await diskRead(file, options)
      await afterRead(file)
      return data
    }) as typeof diskRead
    fs.open = async (file, flags, mode) => {
      const handle = await diskOpen(file, flags, mode)
      if (file === staged) {
        let read = false
        const handleRead = handle.read
        const handleReadFile = handle.readFile.bind(handle)
        const close = handle.close.bind(handle)
        handle.read = (async (...args: unknown[]) => {
          const result = await Reflect.apply(handleRead, handle, args)
          read = true
          return result
        }) as typeof handle.read
        handle.readFile = (async (options: Parameters<typeof handleReadFile>[0]) => {
          const result = await handleReadFile(options)
          read = true
          return result
        }) as typeof handle.readFile
        handle.close = async () => {
          await close()
          if (read) await afterRead(file)
        }
      }
      return handle
    }
    syncBuiltinESMExports()
    try {
      await usingFiles(
        a,
        async ({ imports }) => {
          resuming = true
          const result = await imports.resume().finally(() => {
            resuming = false
          })
          assert.ok(replaced, 'the cleanup read is followed by the replacement')
          await expectImport(a, result, source, bytes, row.asset_id, [row.staged])
          assertBytes(await bytesAt(staged), prefix)
          assert.equal((await stat(staged, { bigint: true })).ino, replacement.ino)
          assert.deepEqual(importRows(a), [])
        },
        {
          files: {
            ...disk,
            async read(file) {
              const data = await disk.read(file)
              await afterRead(file)
              return data
            }
          }
        }
      )
    } finally {
      Object.assign(fs, { open: diskOpen, readFile: diskRead })
      syncBuiltinESMExports()
    }
  }))

for (const stop of ['noted', 'copying'] as const) {
  for (const gone of [false, true]) {
    test('B1: failure at ' + stop + ', source then ' + (gone ? 'gone' : 'changed'), () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'interrupted.pdf', bytes)
        let writable = true
        let fired = false
        await usingFiles(
          a,
          async ({ imports }) => {
            const failed = await imports.start([{ source }], quietProgress)
            assert.ok(fired)
            assert.equal(failed.done.length, 0)
            assert.equal(failed.problems.length, 1)
            const [row] = importRows(a)
            assert.ok(row)
            assert.equal(row.digest, null)
            const file = stagedFile(a, row)
            const prefix = await bytesAt(file)
            if (stop === 'copying') {
              assert.ok(prefix && prefix.length > 0 && prefix.length < bytes.length)
              assertBytes(prefix, bytes.subarray(0, prefix.length))
            } else assertBytes(prefix, null)
            if (gone) await rm(source)
            else await writeFile(source, 'another file')
            writable = true
            const problem = { source, problem: gone ? 'unreadable' : 'changed' }
            const first = await imports.resume()
            assert.deepEqual(first.done, [])
            assert.deepEqual(first.problems, [problem])
            if (prefix) {
              assert.deepEqual(importRows(a), [row])
              assertBytes(await bytesAt(file), prefix)
              assert.deepEqual((await imports.resume()).problems, [problem])
            } else {
              assert.deepEqual(
                (await imports.resume()).problems,
                [],
                'an empty row is reported only once'
              )
              assert.deepEqual(importRows(a), [row])
              await put(file, bytes)
            }
            const kept = await expectImport(a, await imports.keep(row.copy), file, prefix ?? bytes)
            assert.notEqual(kept.assetId, row.asset_id)
            assert.notEqual(kept.resourceId, row.resource_id)
          },
          {
            mayWrite: async () => writable,
            async step(step) {
              if (step !== stop || fired) return
              fired = true
              // Simulate the library becoming unwritable while the interrupted copy is still there.
              writable = false
              throw Object.assign(new Error('interrupted fixture'), { code: 'EIO' })
            }
          }
        )
      })
    )
  }
}

test('B1: a digest row whose source and copy are away keeps its IDs when the copy returns', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'away.pdf', bytes)
    await worker(a, source, { stop: 'digest-noted' })
    const [row] = importRows(a)
    const file = stagedFile(a, row)
    const away = path.join(a.directory, 'away')
    await rename(file, away)
    await rm(source)
    await usingFiles(a, async ({ imports }) => {
      assert.deepEqual((await imports.resume()).problems, [{ source, problem: 'unreadable' }])
      assert.deepEqual(importRows(a), [row])
      await rename(away, file)
      const asset = await expectImport(a, await imports.resume(), source, bytes, row.asset_id)
      assert.equal(asset.resourceId, row.resource_id)
    })
  }))

test('F2: a failed recopy after a restart removes only its own incomplete file', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'retry.pdf', bytes)
    await worker(a, source, { stop: 'copying' })
    const [row] = importRows(a)
    const original = stagedFile(a, row)
    const prefix = await bytesAt(original)
    assert.ok(prefix && prefix.length > 0 && prefix.length < bytes.length)
    const stagedNames = async () =>
      [...(await copiesOnDisk(a)).keys()].filter((name) => name.endsWith('.import')).sort()
    const before = await stagedNames()
    assert.equal(before.length, 1)
    let second = false
    await usingFiles(
      a,
      async ({ imports }) => {
        const report = await imports.resume()
        assert.ok(second, 'the resumed copy wrote a new temporary file')
        assert.equal(report.done.length, 0)
        assert.equal(report.problems.length, 1)
        assert.deepEqual(importRows(a), [row])
        assertBytes(await bytesAt(original), prefix)
        assert.deepEqual(
          await stagedNames(),
          before,
          'the failed recopy leaves no additional partial file'
        )
      },
      {
        async step(step) {
          if (step !== 'copying') return
          second = (await stagedNames()).length === 2
          throw Object.assign(new Error('interrupted recopy'), { code: 'EIO' })
        }
      }
    )
  }))

test('A4: keep chooses the later of two equal-size temporaries and leaves the earlier bytes', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'equal.pdf', bytes)
    await worker(a, source, { stop: 'copying' })
    const [row] = importRows(a)
    const first = Buffer.from('old partial')
    const later = Buffer.from('new partial')
    const laterName = row.staged.slice(0, -'.import'.length) + '.2.import'
    await put(stagedFile(a, row), first)
    await put(a.part(laterName), later)
    await utimes(stagedFile(a, row), oldTime, oldTime)
    await rm(source)
    await usingFiles(a, async ({ imports }) => {
      const kept = await expectImport(
        a,
        await imports.keep(row.copy),
        a.part(laterName),
        later,
        undefined,
        [row.staged]
      )
      assert.notEqual(kept.assetId, row.asset_id)
      assertBytes(await bytesAt(stagedFile(a, row)), first)
      assertBytes(await bytesAt(a.part(laterName)), null)
    })
  }))

test('2: a change under the open source handle after the final read is detected before publication', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'last-read.pdf', 'original bytes')
    const diskOpen = fs.open
    let changed = false
    // There is no checkpoint between the last read and the stat of that open handle.
    // Delay delivery of the final read until a real append has changed the source.
    fs.open = async (file, flags, mode) => {
      const handle = await diskOpen(file, flags, mode)
      if (file === source && flags === 'r') {
        const read = handle.read
        handle.read = (async (...args: unknown[]) => {
          const result = await Reflect.apply(read, handle, args)
          await fs.appendFile(source, ' appended')
          changed = true
          return result
        }) as typeof handle.read
      }
      return handle
    }
    syncBuiltinESMExports()
    try {
      await usingFiles(a, async ({ imports }) => {
        const report = await imports.start([{ source }], quietProgress)
        assert.ok(changed, 'the append occurred before the final source check')
        assert.deepEqual(report.problems, [{ source, problem: 'changed' }])
        assert.deepEqual(report.done, [])
        assert.deepEqual(a.resources.list(), [])
        assertBytes(await bytesAt(source), Buffer.from('original bytes appended'))
      })
    } finally {
      fs.open = diskOpen
      syncBuiltinESMExports()
    }
  }))

for (const stop of ['copied', 'digest-noted'] as const) {
  test('3: an unlistable temporary directory preserves the row after a stop at ' + stop, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'unlistable.pdf', bytes)
      await worker(a, source, { stop })
      const [pending] = importRows(a)
      const rowBefore = a.sql('SELECT * FROM file_imports')
      assert.ok(rowBefore[0].source_file)
      const records = a.resources.list()
      const stage = stagedFile(a, pending)
      assert.equal(pending.digest, stop === 'digest-noted' ? digest(bytes) : null)
      assertBytes(await bytesAt(stage), bytes)
      await rm(source)
      const disk = createDiskFiles()
      let unlistable = 0
      await usingFiles(
        a,
        async ({ imports }) => {
          const report = await imports.resume()
          assert.ok(unlistable > 0, 'the importer tried to list the temporary directory')
          assert.deepEqual(report.done, [])
          assert.deepEqual(report.problems, [{ source, problem: 'unreadable' }])
          assert.deepEqual(
            a.sql('SELECT * FROM file_imports'),
            rowBefore,
            'unknown contents do not release or delete the row'
          )
          assert.deepEqual(a.resources.list(), records)
          assertBytes(await bytesAt(stage), bytes)
        },
        {
          files: {
            ...disk,
            async list(directory) {
              if (directory !== path.dirname(stage)) return disk.list(directory)
              // The disk port cannot list the directory. Its files still exist.
              unlistable++
              return null
            }
          }
        }
      )
      await a.restart()
      await usingFiles(a, async ({ imports }) => {
        const report = await imports.resume()
        if (pending.digest) {
          const recovered = await expectImport(a, report, source, bytes, pending.asset_id)
          assert.equal(recovered.resourceId, pending.resource_id)
        } else {
          assert.deepEqual(report.done, [])
          assert.deepEqual(report.problems, [{ source, problem: 'unreadable' }])
          assert.deepEqual(a.sql('SELECT * FROM file_imports'), rowBefore)
          const recovered = await expectImport(a, await imports.keep(pending.copy), stage, bytes)
          assert.notEqual(recovered.assetId, pending.asset_id)
          assert.notEqual(recovered.resourceId, pending.resource_id)
        }
        assert.deepEqual(importRows(a), [])
      })
    })
  )
}
