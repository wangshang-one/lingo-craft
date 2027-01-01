import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { assetUrl } from '../src/shared/contracts/reader'
import { assertFileBytes, latest, lineText, put, withWorld } from './folder-support'
import {
  digest,
  exchange,
  expectImport,
  picked,
  quietProgress,
  usingFiles
} from './library-files-support'
import { libraryAt } from './library-support'

for (const order of ['earlier', 'later'] as const) {
  test('4: a format-1 asset with a plausible library copy is invalid (' + order + ')', () =>
    withWorld(async (world) => {
      const { a, b } = await world.pair()
      const bytes = 'the valid material'
      const source = await picked(a, 'valid.pdf', bytes)
      const modern = await usingFiles(a, async ({ imports }) =>
        expectImport(a, await imports.start([{ source }], quietProgress), source, bytes)
      )
      await a.pass({ full: true })
      const own = await a.content()
      const asset = latest(own.lines, 'asset', modern.assetId)!
      const item = latest(own.lines, 'resource', modern.resourceId)!
      assert.ok(asset && item)
      const sourceCopy = world.newId()
      const relativePath = 'files/pdf/' + sourceCopy + '/old.pdf'
      const oldBytes = 'not part of a record'
      await put(b.part(relativePath), oldBytes)
      const log = b.part('files/index/format-1-' + order + '.jsonl')
      const oldAsset =
        lineText({
          ...asset,
          format: 1,
          change: world.newId(),
          time: world.iso(order === 'earlier' ? -60_000 : 60_000),
          data: {
            ...asset.data,
            relativePath,
            originalName: 'old.pdf',
            size: Buffer.byteLength(oldBytes),
            fingerprint: digest(oldBytes)
          }
        }) + '\n'
      await put(b.part('files/index/item.jsonl'), item.raw + '\n')
      if (order === 'later') {
        await put(b.part('files/index/current.jsonl'), asset.raw + '\n')
        await put(b.part(modern.relativePath), bytes)
        await b.pass({ full: true })
      }
      const before = b.resources.list()
      await put(log, oldAsset)
      const oldPath = path.resolve(b.part(relativePath))
      const reads: string[] = []
      function accessed(file: unknown) {
        if (typeof file === 'string' && path.resolve(file) === oldPath) reads.push(file)
      }
      const { open, readFile } = fs
      const disk = createDiskFiles()
      fs.open = new Proxy(open, {
        apply(target, receiver, args) {
          accessed(args[0])
          return Reflect.apply(target, receiver, args)
        }
      })
      fs.readFile = new Proxy(readFile, {
        apply(target, receiver, args) {
          accessed(args[0])
          return Reflect.apply(target, receiver, args)
        }
      })
      syncBuiltinESMExports()
      const observed = async () => {
        const report = await libraryAt(b, [], undefined, {
          ...disk,
          read(file) {
            accessed(file)
            return disk.read(file)
          }
        }).pass({ full: true })
        const reader = await usingFiles(b, async ({ bridge }) => {
          const result = await bridge.open(modern.assetId)
          const response = await bridge.serve(new Request(assetUrl(modern.assetId, sourceCopy)))
          return { result, status: response.status, responseText: await response.text() }
        })
        return { report, ...reader }
      }
      const { report, result, status, responseText } = await observed().finally(() => {
        Object.assign(fs, { open, readFile })
        syncBuiltinESMExports()
      })
      await assertFileBytes(log, oldAsset)
      await assertFileBytes(b.part(relativePath), oldBytes)
      assert.deepEqual(b.resources.list(), before, 'the format-1 line has no effect')
      assert.ok(
        report.skipped.some(
          ({ file, reason }) =>
            file.endsWith('format-1-' + order + '.jsonl') && reason === 'damaged'
        ),
        'the format-1 line is invalid, even after a valid edition'
      )
      assert.deepEqual(reads, [], 'the path of a format-1 asset is never opened')
      if (order === 'earlier') assert.deepEqual(result, { ok: false, code: 'not_found' })
      else {
        assert.ok(result.ok)
        assert.equal(result.resource.copy, modern.copy)
      }
      assert.ok(status >= 400)
      assert.ok(!responseText.includes(oldBytes))
    })
  )
}

test('a speaking attempt with no material file is reconstructed from its folder record alone', () =>
  withWorld(async (world) => {
    const { a, b } = await world.pair()
    const attempt = a.speak('unprompted speaking', { kind: 'no_speech', engine: 'fixture' })
    await a.pass({ full: true })
    const record = latest((await a.content()).lines, 'speaking-attempt', attempt)
    assert.ok(record)
    assert.equal(record.data.source ?? null, null)
    assert.ok(!b.speaking.get(attempt))
    await exchange(a, b, (name) => name === record.file)
    await b.pass({ full: true })
    const restored = b.speaking.get(attempt)
    assert.ok(restored)
    assert.equal(restored.text, 'unprompted speaking')
    assert.equal(restored.source ?? null, null)
    assert.deepEqual(b.resources.list(), [])
  }))
