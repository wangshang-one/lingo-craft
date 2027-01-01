import assert from 'node:assert/strict'
import { rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import type { PendingFile } from '../src/main/database'
import type { ImportReport, ImportStep } from '../src/main/folder/imports'
import { mark, partOf, query } from './folder-app-support'
import { assertFileBytes, put } from './folder-support'
import { digest } from './library-files-support'
import {
  assertMoveWhole,
  capture,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState,
  type Running
} from './folder-move-support'

// Case 6: each kind of interrupted import on each computer; source independently present
// or gone; keep interrupted at every step; no reuse of an unrelated entry's content as proof.
const originalBytes = Buffer.alloc(512 * 1024, 0x43)
const importSteps: readonly ImportStep[] = [
  'noted',
  'copying',
  'copied',
  'digest-noted',
  'published',
  'recorded'
]
type Fixture = Parameters<Parameters<typeof withMove>[1]>[0]
type Nature = 'published' | 'digest-noted' | 'copied' | 'copying'
type Asset = { relativePath: string; fingerprint: string }
type DoneRow = PendingFile & { done: string | null }

function binding(f: Fixture, root: string, release = false) {
  return {
    format: 2 as const,
    root,
    library: f.library,
    former:
      root === f.move.from
        ? []
        : [
            {
              root: f.move.from,
              library: f.library,
              moved: 'copy',
              ...(release ? { release: true as const } : {})
            }
          ]
  }
}

const dbOf = (f: Fixture, profile: string) =>
  path.join(profile, 'userData', 'data', 'vaults', f.library, 'library.sqlite')
const rows = (f: Fixture, profile: string) =>
  query<DoneRow>(dbOf(f, profile), 'SELECT * FROM file_imports')
const importPoint = (step: ImportStep) => 'import-' + step + ':1'
const finished = (row: PendingFile) => ['files', row.kind, row.copy, row.name].join('/')
const atStep = (child: Running, point: string, importing: Promise<ImportReport>) =>
  Promise.race([
    child.event(point),
    importing.then((report) =>
      assert.fail('former import never reached ' + point + ': ' + JSON.stringify(report))
    )
  ])

async function opened(child: Running) {
  await child.event('ready')
  await child.call('open-for-import')
}
async function close(child: Running) {
  await child.call('close')
  await child.exit()
}

async function interrupt(f: Fixture, profile: string, step: Nature, original: string) {
  await put(original, originalBytes)
  await mark(f.move.from, f.library)
  await writeChoice(profile, binding(f, f.move.from))
  await processFor(
    { directory: profile, mode: 'app', points: [importPoint(step)] },
    async (child) => {
      await opened(child)
      const started = child.call('import', original)
      void started.catch(() => {})
      await child.event(importPoint(step))
      await child.kill()
    }
  )
  const [row] = await rows(f, profile)
  assert.ok(row, 'the killed import has a real SQLite row')
  assert.equal(!!row.digest, step === 'published' || step === 'digest-noted')
  const file = step === 'published' ? finished(row) : row.staged
  const inventory = await capture(f.move.from)
  const input = inventory.get(file)?.bytes
  assert.ok(input, 'the killed import has ' + file)
  assert.equal(input.length === originalBytes.length, step !== 'copying')
  await assertFileBytes(partOf(f.move.from, file), originalBytes.subarray(0, input.length))
  return { row, file, inventory, bytes: input }
}

async function asset(child: Running, report: ImportReport, wanted: Buffer, root: string) {
  assert.deepEqual(report.problems, [])
  assert.equal(report.done.length, 1, 'one recovered import')
  const id = report.done[0].assetId
  const record = await child.call<Asset | null>('find-asset', id)
  assert.ok(record, 'the result has a committed asset')
  assert.equal(record.fingerprint, digest(wanted))
  await assertFileBytes(partOf(root, record.relativePath), wanted)
  return { id, record }
}

for (const when of ['between publish and record', 'during a later pass'] as const) {
  test('M5 a hidden former place retains the done row ' + when, { timeout: 25_000 }, () =>
    withMove('rename', async (f) => {
      const { directory, move, library } = f
      const original = path.join(directory, 'hidden.pdf')
      const { file, row, inventory, bytes } = await interrupt(
        f,
        directory,
        'digest-noted',
        original
      )
      const parked = path.join(directory, 'former-away')
      await rm(original)
      await mark(move.to, library)
      await writeChoice(directory, binding(f, move.to))
      const duringRecord = when === 'between publish and record'
      const at = importPoint('published')
      const aliases: Record<string, string[]> = {}
      await processFor(
        { directory, mode: 'app', points: duringRecord ? [at] : [] },
        async (child) => {
          await opened(child)
          const taking = child.call<ImportReport>('resume-import')
          void taking.catch(() => {})
          if (duringRecord) {
            await atStep(child, at, taking)
            await rename(partOf(move.from), parked)
            child.continue(at)
          }
          const made = await asset(child, await taking, bytes, move.to)
          aliases[file] = [made.record.relativePath]
          if (!duringRecord) {
            assert.equal(
              (await rows(f, directory)).find((item) => item.copy === row.copy)?.done,
              made.id
            )
            await rename(partOf(move.from), parked)
            await child.call('pass') // Force a fresh enumeration with the former place hidden.
          }
          assert.equal(
            (await rows(f, directory)).find((item) => item.copy === row.copy)?.done,
            made.id,
            'a hidden former place is not evidence of absence'
          )
          await assertFileBytes(path.join(parked, file), bytes)
          await rename(parked, partOf(move.from))
          const report = await child.call<AppState['status']>('pass')
          await assertFileBytes(partOf(move.from, file), bytes)
          await child.call('release', report.report)
          await child.call('pass')
          await assertFileBytes(partOf(move.from, file), null)
          assert.ok(!(await rows(f, directory)).some((item) => item.copy === row.copy))
          await close(child)
        }
      )
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to], aliases })
    })
  )
}

describe('interrupted imports at a former place', { concurrency: 2 }, () => {
  for (const step of ['published', 'digest-noted', 'copied', 'copying'] as const) {
    for (const originalThere of [false, true]) {
      test(
        'former import ' + step + ', original there=' + originalThere + ', two computers',
        {
          timeout: 33_000
        },
        () =>
          withMove('rename', async (f) => {
            const { directory, move, library } = f
            await mark(move.to, library)
            // Each profile has its own persisted row and device, sharing only the old folder.
            for (const computer of ['A', 'B']) {
              const profile = path.join(directory, computer)
              const source = path.join(profile, computer + '.pdf')
              const interrupted = await interrupt(f, profile, step, source)
              const { row, file, inventory, bytes } = interrupted
              if (!originalThere) await rm(source)
              await writeChoice(profile, binding(f, move.to))
              const aliases: Record<string, string[]> = {}
              await processFor({ directory: profile, mode: 'app' }, async (child) => {
                await opened(child)
                const before = await child.call<AppState['status']>('pass')
                // Even issuing the old-files order cannot remove a pending import's only proof.
                await child.call('release', before.report)
                await assertFileBytes(partOf(move.from, file), bytes)
                const hasDigest = step === 'published' || step === 'digest-noted'
                if (!hasDigest) {
                  const unfinished =
                    await child.call<{ copy: string; whole: boolean }[]>('unfinished-imports')
                  assert.ok(
                    unfinished.some(
                      (item) => item.copy === row.copy && item.whole === (step === 'copied')
                    ),
                    'former staging is missing from unfinished imports'
                  )
                  const pending = await child.call<ImportReport>('resume-import')
                  assert.deepEqual(
                    pending.done,
                    [],
                    'without a digest the former file awaits the user'
                  )
                }
                const report = await child.call<ImportReport>(
                  hasDigest ? 'resume-import' : 'keep-import',
                  hasDigest ? undefined : row.copy
                )
                const recovered = await asset(child, report, bytes, move.to)
                aliases[file] = [recovered.record.relativePath]
                if (hasDigest) assert.equal(recovered.id, row.asset_id)
                await assertFileBytes(partOf(move.from, file), bytes)
                const saved = await rows(f, profile)
                assert.ok(
                  saved.some((item) => item.done === recovered.id),
                  'the original row keeps its completed asset'
                )
                assert.deepEqual(
                  (await child.call<ImportReport>('resume-import')).done,
                  [],
                  'done is never imported again'
                )
                // Removal waits for the same new bytes and a user's order in a place with no named drive.
                await child.call('pass')
                await assertFileBytes(partOf(move.from, file), bytes)
                const release = await child.call<AppState['status']>('pass')
                await child.call('release', release.report)
                await assertFileBytes(partOf(move.from, file), null)
                await child.call('pass')
                assert.ok(!(await rows(f, profile)).some((item) => item.done === recovered.id))
                await close(child)
              })
              if (originalThere) await assertFileBytes(source, originalBytes)
              await assertMoveWhole(profile, inventory, { roots: [move.from, move.to], aliases })
            }
            // The shared fixture record is still valid for the original profile too.
            assert.equal((await readChoice(directory)).library, library)
          })
      )
    }
  }

  for (const at of importSteps) {
    test('keep former import killed after ' + at + ', then restarted', { timeout: 28_000 }, () =>
      withMove('rename', async (f) => {
        const { directory, move, library } = f
        const original = path.join(directory, 'pick.pdf')
        const { row, file, inventory, bytes } = await interrupt(f, directory, 'copied', original)
        await rm(original)
        await mark(move.to, library)
        await writeChoice(directory, binding(f, move.to))
        const point = importPoint(at)
        await processFor({ directory, mode: 'app', points: [point] }, async (child) => {
          await opened(child)
          const keeping = child.call<ImportReport>('keep-import', row.copy)
          void keeping.catch(() => {})
          await atStep(child, point, keeping)
          await assertFileBytes(partOf(move.from, file), bytes)
          await child.kill()
        })
        await processFor({ directory, mode: 'app' }, async (child) => {
          await opened(child)
          await child.call('resume-import')
          // The design leaves retry vs automatic completion of a keep without a digest open.
          // Either way a single explicit keep must recover it, and the former source remains.
          const saved = (await rows(f, directory)).find((item) => item.copy === row.copy)
          if (!saved?.done) {
            const remaining = await child.call<{ copy: string }[]>('unfinished-imports')
            if (remaining.some((item) => item.copy === row.copy))
              await asset(
                child,
                await child.call<ImportReport>('keep-import', row.copy),
                bytes,
                move.to
              )
          }
          const recorded = (await rows(f, directory)).find((item) => item.copy === row.copy)?.done
          assert.ok(
            recorded,
            'a single accounted-for keep remains associated with the former source'
          )
          const found = await child.call<Asset | null>('find-asset', recorded)
          assert.ok(found)
          await assertFileBytes(partOf(move.to, found.relativePath), bytes)
          await assertFileBytes(partOf(move.from, file), bytes)
          await close(child)
        })
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
      })
    )
  }

  test(
    'same bytes registered by the other computer cannot discharge this former temporary file',
    {
      timeout: 29_000
    },
    () =>
      withMove('rename', async (f) => {
        const { directory, move, library } = f
        const peer = path.join(directory, 'peer')
        const ownerSource = path.join(directory, 'owner.pdf')
        const peerSource = path.join(peer, 'peer.pdf')
        const { row, file, inventory, bytes } = await interrupt(
          f,
          directory,
          'digest-noted',
          ownerSource
        )
        await rm(ownerSource)
        await mark(move.to, library)
        await put(peerSource, bytes)
        await writeChoice(peer, binding(f, move.to, true))
        await writeChoice(directory, binding(f, move.to, true))
        await processFor({ directory: peer, mode: 'app' }, async (child) => {
          await opened(child)
          const own = await asset(
            child,
            await child.call<ImportReport>('import', peerSource),
            bytes,
            move.to
          )
          assert.notEqual(own.id, row.asset_id)
          for (let pass = 0; pass < 3; pass++) await child.call('pass')
          await assertFileBytes(partOf(move.from, file), bytes)
          await close(child)
        })
        const aliases: Record<string, string[]> = {}
        await processFor(
          { directory, mode: 'app', points: [importPoint('published')] },
          async (child) => {
            await opened(child)
            const resuming = child.call<ImportReport>('resume-import')
            void resuming.catch(() => {})
            await atStep(child, importPoint('published'), resuming)
            await child.call('pass')
            await assertFileBytes(partOf(move.from, file), bytes)
            child.continue(importPoint('published'))
            const own = await asset(child, await resuming, bytes, move.to)
            assert.equal(own.id, row.asset_id)
            aliases[file] = [own.record.relativePath]
            for (let pass = 0; pass < 4; pass++) await child.call('pass')
            await assertFileBytes(partOf(move.from, file), null)
            await close(child)
          }
        )
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to], aliases })
      })
  )

  test(
    'the old import file waits for confirmation of its recorded destination bytes',
    {
      timeout: 24_000
    },
    () =>
      withMove('rename', async (f) => {
        const { directory, move, library } = f
        const original = path.join(directory, 'not-uploaded.pdf')
        const { file, inventory, bytes } = await interrupt(f, directory, 'digest-noted', original)
        await rm(original)
        await mark(move.to, library)
        await writeChoice(directory, binding(f, move.to))
        const drive = { root: move.to, name: 'Dropbox', unconfirmed: 'not-uploaded.pdf' }
        const aliases: Record<string, string[]> = {}
        await processFor({ directory, mode: 'app', passDrive: drive }, async (child) => {
          await opened(child)
          const resumed = await asset(
            child,
            await child.call<ImportReport>('resume-import'),
            bytes,
            move.to
          )
          aliases[file] = [resumed.record.relativePath]
          const unconfirmed = await child.call<AppState['status']>('pass')
          await child.call('release', unconfirmed.report)
          await assertFileBytes(partOf(move.from, file), bytes)
          await child.call('drive', { root: move.to, name: 'Dropbox' })
          for (let pass = 0; pass < 4; pass++) await child.call('pass')
          await assertFileBytes(partOf(move.from, file), null)
          await close(child)
        })
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to], aliases })
      })
  )
})
