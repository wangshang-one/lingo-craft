import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm, utimes } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { isWritten } from '../src/main/folder/layout'
import { assertTreeBytes, DAY, lineText, put, treeOf, withWorld } from './folder-support'
import { libraryAt } from './library-support'
import { expectImport, picked, quietProgress, usingFiles } from './library-files-support'

test('6, 8, decision 25: full pass names an orphan, never treats it as material or touches it', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'what the user picked.pdf', 'verified')
    const orphanName = 'orphan-content-must-stay.pdf'
    const orphan = a.part('files/pdf/' + randomUUID() + '/' + orphanName)
    await put(orphan, 'only copy of an unrecorded book')
    const abandoned = 'files/pdf/.~' + randomUUID() + '.' + a.id + '.import'
    const young = 'files/pdf/.~' + randomUUID() + '.' + a.id + '.2.import'
    await put(a.part(abandoned), 'unfinished but unique')
    await put(a.part(young), 'still recent')
    const old = new Date(a.now().getTime() - 2 * DAY)
    await utimes(a.part(abandoned), old, old)
    await utimes(a.part(young), a.now(), a.now())
    await usingFiles(a, async ({ imports, client, bridge }) => {
      const asset = await expectImport(
        a,
        await imports.start([{ source }], quietProgress),
        source,
        'verified'
      )
      assert.ok(isWritten(asset.relativePath))
      const before = await treeOf(a.part('files/pdf'))
      const disk = createDiskFiles()
      let hadList = false
      const pass = libraryAt(a, [], null, {
        ...disk,
        async list(directory) {
          if (directory === path.dirname(orphan)) hadList = true
          return disk.list(directory)
        },
        async names(directory) {
          if (directory === path.dirname(orphan)) hadList = true
          return disk.names(directory)
        },
        async read(file) {
          assert.ok(!file.startsWith(a.part('files/pdf')), 'a pass does not read material content')
          assert.ok(file !== source, 'a pass does not look at the picked source')
          return disk.read(file)
        }
      })
      const report = await pass.pass({ full: true })
      assert.ok(hadList)
      assert.ok(report.material)
      assert.deepEqual(report.material.here, [asset.assetId])
      assert.deepEqual(report.material.missing, [])
      assert.deepEqual(report.material.size, [])
      assert.deepEqual(report.material.unknown, [])
      assert.deepEqual(
        [...report.material.unrecorded].sort(),
        [path.relative(a.part(), orphan).split(path.sep).join('/'), abandoned].sort()
      )
      const listed = await client.call('resources.list', null)
      assert.deepEqual(
        listed.map((one) => one.assetId),
        [asset.assetId]
      )
      assert.deepEqual(await bridge.open(path.basename(path.dirname(orphan))), {
        ok: false,
        code: 'not_found'
      })
      assertTreeBytes(await treeOf(a.part('files/pdf')), before)
      for (const [file, item] of await treeOf(a.part())) {
        assert.ok(!file.includes('chosen-元の場所'), file)
        for (const forbidden of [
          source,
          source.replaceAll('\\', '/'),
          JSON.stringify(source).slice(1, -1),
          'chosen-元の場所'
        ]) {
          assert.ok(
            !item.bytes.includes(Buffer.from(forbidden)),
            'machine-specific data in ' + file
          )
        }
      }
    })
  }))

test('6, decision 25: a pass that cannot list a copy directory cannot report the asset missing', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'unknown-presence.pdf', 'verified')
    const asset = await usingFiles(a, async ({ imports }) =>
      expectImport(a, await imports.start([{ source }], quietProgress), source, 'verified')
    )
    const directory = path.dirname(a.part(asset.relativePath))
    // This Windows sandbox still allows readdir after a verified icacls
    // deny-listing command on the temporary fixture. Deny this directory
    // only at the disk boundary; every other operation reaches the disk.
    const disk = createDiskFiles()
    let blocked = 0
    const unavailable = (file: string) => {
      if (file !== directory) return
      blocked++
      throw Object.assign(new Error('list denied'), { code: 'EACCES' })
    }
    const pass = libraryAt(a, [], null, {
      ...disk,
      async names(file) {
        unavailable(file)
        return disk.names(file)
      },
      async list(file) {
        unavailable(file)
        return disk.list(file)
      }
    })
    const unknown = await pass.pass({ full: true })
    assert.ok(blocked > 0)
    assert.equal(a.resources.find(asset.assetId)?.relativePath, asset.relativePath)
    assert.deepEqual(unknown.material, {
      here: [],
      missing: [],
      size: [],
      unknown: [asset.assetId],
      unrecorded: []
    })
    await put(a.part(asset.relativePath), 'wrong size')
    const wrong = await a.pass({ full: true })
    assert.deepEqual(wrong.material, {
      here: [],
      missing: [],
      size: [asset.assetId],
      unknown: [],
      unrecorded: []
    })
    await rm(a.part(asset.relativePath))
    const missing = await a.pass({ full: true })
    assert.deepEqual(missing.material, {
      here: [],
      missing: [asset.assetId],
      size: [],
      unknown: [],
      unrecorded: []
    })
  }))

test('1, 5, 6: malformed format-2 asset records never stand; an asset may arrive before its item', () =>
  withWorld(async (world) => {
    const a = await world.computer('writer')
    const source = await picked(a, '本-é.pdf', 'verified')
    const asset = await usingFiles(a, async ({ imports }) =>
      expectImport(a, await imports.start([{ source }], quietProgress), source, 'verified')
    )
    await a.pass({ full: true })
    const content = await a.content()
    const valid = content.lines.find((line) => line.kind === 'asset' && line.id === asset.assetId)
    const item = content.lines.find(
      (line) => line.kind === 'resource' && line.id === asset.resourceId
    )
    assert.ok(valid && item)
    assert.equal(valid.format, 2)
    assert.equal(item.format, 1)
    const b = await world.computer('receiver', { library: a.libraryId })
    const clean = b.part('files/index/asset-first.jsonl')
    await put(clean, valid.raw + '\n')
    await b.pass({ full: true })
    await put(b.part('files/index/item-later.jsonl'), item.raw + '\n')
    await b.pass({ full: true })
    assert.equal(b.resources.find(asset.assetId)?.relativePath, asset.relativePath)
    const damages: Record<string, unknown>[] = [
      { relativePath: '../../outside.pdf' },
      { relativePath: '/absolute.pdf' },
      { relativePath: asset.relativePath.replace('/pdf/', '/other/') },
      { relativePath: asset.relativePath.replace('/pdf/', '/audio/') },
      { relativePath: asset.relativePath.replace(asset.copy, 'not-an-id') },
      { relativePath: 'files/pdf/' + asset.copy + '/bad?.pdf' },
      { relativePath: 'files/pdf/' + asset.copy + '/本-e\u0301.pdf' },
      { fingerprint: 'A'.repeat(64) },
      { fingerprint: 'a'.repeat(63) },
      { fingerprint: null },
      { size: -1 },
      { originalName: '本-e\u0301.pdf' }
    ]
    for (const [index, data] of damages.entries()) {
      const file = b.part('files/index/damaged-' + index + '.jsonl')
      const id = randomUUID()
      await put(
        file,
        lineText({ ...valid, id, change: randomUUID(), data: { ...valid.data, ...data } }) + '\n'
      )
    }
    const report = await b.pass({ full: true })
    assert.equal(
      report.skipped.filter(({ file, reason }) => file.includes('damaged-') && reason === 'damaged')
        .length,
      damages.length
    )
    assert.deepEqual(
      b.resources.list().map((one) => one.assetId),
      [asset.assetId]
    )
  }))
