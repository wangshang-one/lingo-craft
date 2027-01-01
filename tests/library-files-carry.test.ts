import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { assertFileBytes as unchanged, assertBytes, put, withWorld } from './folder-support'
import { bytesAt, folderPath, libraryAt, marker } from './library-support'
import {
  expectImport,
  importRows,
  picked,
  quietProgress,
  usingFiles
} from './library-files-support'

const full = { full: true }

for (const drive of ['confirmed', 'waiting', 'none'] as const) {
  test(
    '7, decision 9: carry an import whose copy ID differs from its asset ID by its copy path; release with drive ' +
      drive,
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const bytes = 'recorded under a new copy'
        const source = await picked(a, 'book.pdf', bytes)
        const asset = await usingFiles(
          a,
          async ({ imports }) => {
            const first = await imports.start([{ source }], quietProgress)
            assert.deepEqual(first.done, [])
            assert.equal(first.problems.length, 1)
            const [row] = importRows(a)
            const imported = await expectImport(
              a,
              await imports.resume(),
              source,
              bytes,
              row.asset_id
            )
            assert.equal(imported.resourceId, row.resource_id)
            return imported
          },
          {
            async step(step) {
              if (step !== 'digest-noted') return
              const [row] = importRows(a)
              await put(a.part('files/pdf/' + row.copy + '/' + row.name), 'another file')
            }
          }
        )
        assert.notEqual(asset.copy, asset.assetId)
        await a.pass(full)
        const oldRoot = a.root
        const former = folderPath(oldRoot, asset.relativePath)
        a.root = path.join(a.directory, 'current')
        await marker(a.root, a.libraryId, 2)
        const target = a.part(asset.relativePath)
        let confirmed = drive === 'confirmed'
        const asked: string[] = []
        const pass = libraryAt(
          a,
          [oldRoot],
          drive === 'none'
            ? null
            : {
                drive: () => ({ name: 'Fixture drive' }),
                ask(file) {
                  asked.push(file)
                  return confirmed ? 'confirmed' : 'unconfirmed'
                }
              }
        )
        // With no previously proved file, a release cannot remove something
        // this pass itself wrote. A named drive uses its own confirmation.
        const carried = await pass.pass({ ...full, release: true })
        await unchanged(target, bytes)
        if (drive !== 'confirmed' || process.platform !== 'win32') await unchanged(former, bytes)
        if (drive !== 'none')
          assert.ok(asked.includes(target), 'confirmation must name the copy path')
        if (drive === 'waiting') {
          await pass.pass({ ...full, release: true })
          await unchanged(former, bytes)
          confirmed = true
          await pass.pass(full)
        }
        if (drive === 'none') {
          const looked = await pass.pass(full)
          assert.ok(looked.former.some(({ waiting }) => waiting > 0))
          await unchanged(former, bytes)
          await pass.pass({ ...full, release: true })
        }
        if (process.platform === 'win32')
          assertBytes(
            await bytesAt(former),
            null,
            'the guarded Windows handle removed this proved copy'
          )
        else await unchanged(former, bytes)
        await unchanged(source, bytes)
        await unchanged(target, bytes)
        assert.ok(carried.material)
        assert.ok(
          !carried.material.missing.includes(asset.assetId),
          'A3: the first pass must not report the carried file missing'
        )
        assert.ok(
          carried.material.here.includes(asset.assetId),
          'the first pass reports the carried file as here'
        )
      })
  )
}
