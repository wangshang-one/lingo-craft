import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import fs, { mkdir, open, rename, rm, symlink, utimes } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout } from 'node:timers/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createReaderBridge } from '../src/main/reader-bridge'
import { assetUrl } from '../src/shared/contracts/reader'
import { assertBytes, put, withWorld } from './folder-support'
import {
  exchange,
  expectImport,
  openFile,
  picked,
  quietProgress,
  replaceSameSizeAndTime,
  usingFiles
} from './library-files-support'

test('6, decision 25: size mismatch and same-size wrong bytes refuse opening; missing is a different result', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'page.pdf', '0123456789')
    await usingFiles(a, async ({ imports, bridge }) => {
      const asset = await expectImport(
        a,
        await imports.start([{ source }], quietProgress),
        source,
        '0123456789'
      )
      const file = a.part(asset.relativePath)
      await put(file, 'different size')
      assert.deepEqual(await bridge.open(asset.assetId), { ok: false, code: 'other_content' })
      await put(file, '9876543210')
      assert.deepEqual(await bridge.open(asset.assetId), { ok: false, code: 'other_content' })
      await put(file, '0123456789')
      await openFile(bridge, asset.assetId)
      await rm(file)
      assert.deepEqual(await bridge.open(asset.assetId), { ok: false, code: 'missing_file' })
    })
  }))

test('6, decision 23: a reader URL is pinned to the verified file version, including a same-size/time replacement', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'reader.mp3', '0123456789')
    await usingFiles(a, async ({ imports, bridge }) => {
      const asset = await expectImport(
        a,
        await imports.start([{ source }], quietProgress),
        source,
        '0123456789'
      )
      const file = a.part(asset.relativePath)
      await utimes(file, 1_800_000_000, 1_800_000_000)
      const opened = await openFile(bridge, asset.assetId)
      assert.equal(opened.resource.url, assetUrl(asset.assetId, asset.copy))
      assert.equal(opened.resource.edition, asset.fingerprint)
      assert.equal(opened.resource.copy, asset.copy)
      const get = () =>
        bridge.serve(new Request(opened.resource.url, { headers: { range: 'bytes=2-5' } }))
      const range = await get()
      assert.equal(range.status, 206)
      assert.equal(await range.text(), '2345')
      await replaceSameSizeAndTime(file, Buffer.from('9876543210'))
      const stale = await get()
      assert.equal(stale.status, 409)
      assert.ok(!(await stale.text()).includes('7654'))
      assert.deepEqual(await bridge.open(asset.assetId), { ok: false, code: 'other_content' })
    })
  }))

test('6, decision 23 replaces sizeChanged: reader IDs and PDF.js paths remain constrained; only verified bytes are served', (t) =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'a.pdf', '%PDF-1.4 test')
    const pdfjsData = path.join(a.directory, 'pdfjs')
    await put(path.join(pdfjsData, 'cmaps', 'UniJIS-UCS2-H.bcmap'), 'cmap')
    await put(path.join(pdfjsData, 'secret.txt'), 'side file')
    await usingFiles(a, async ({ imports, bridge }) => {
      const asset = await expectImport(
        a,
        await imports.start([{ source }], quietProgress),
        source,
        '%PDF-1.4 test'
      )
      const opened = await openFile(bridge, asset.assetId)
      assert.equal(
        await (await bridge.serve(new Request(opened.resource.url))).text(),
        '%PDF-1.4 test'
      )
      assert.deepEqual(
        await bridge.savePosition(
          asset.resourceId,
          { kind: 'pdf-page', page: 2 },
          opened.resource.edition
        ),
        { ok: true }
      )
      assert.deepEqual((await openFile(bridge, asset.assetId)).position, {
        kind: 'pdf-page',
        page: 2
      })
      assert.deepEqual(
        await bridge.savePosition(
          asset.resourceId,
          { kind: 'audio-time', start: 1 },
          opened.resource.edition
        ),
        { ok: false, code: 'invalid_request' }
      )
      assert.deepEqual(await bridge.open('../../a.pdf'), { ok: false, code: 'invalid_request' })
      assert.deepEqual(await bridge.open(randomUUID()), { ok: false, code: 'not_found' })
      for (const url of [
        assetUrl(randomUUID(), asset.copy),
        assetUrl(asset.assetId, randomUUID()),
        'lingo-asset://asset/..%2Fasset/%2Fsecret.pdf',
        'lingo-asset://file/secret.pdf',
        'lingo-asset://pdfjs/secret.txt',
        'lingo-asset://pdfjs/cmaps/../secret.txt',
        'lingo-asset://pdfjs/other/x'
      ])
        assert.ok((await bridge.serve(new Request(url))).status >= 400, url)
      const cmap = await bridge.serve(new Request('lingo-asset://pdfjs/cmaps/UniJIS-UCS2-H.bcmap'))
      assert.equal(await cmap.text(), 'cmap')
      const outside = path.join(a.directory, 'untrusted')
      const publishedDir = path.dirname(a.part(asset.relativePath))
      await mkdir(outside)
      await put(path.join(outside, 'a.pdf'), '%PDF-1.4 test')
      await rm(publishedDir, { recursive: true })
      await t.test('a junction cannot redirect a reader URL', async (junction) => {
        try {
          await symlink(outside, publishedDir, 'junction')
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException
          if (code !== 'EPERM' && code !== 'EACCES') throw error
          junction.skip('junction creation refused: ' + code)
          return
        }
        assert.equal((await bridge.serve(new Request(opened.resource.url))).status, 409)
      })
      const disconnected = createReaderBridge({
        root: async () => a.part(),
        database: Promise.resolve(null),
        pdfjsData
      })
      assert.deepEqual(await disconnected.open(asset.assetId), {
        ok: false,
        code: 'database_unavailable'
      })
      assert.equal((await disconnected.serve(new Request(opened.resource.url))).status, 503)
    })
  }))

test('6, decision 23: positions are per item, validated by kind, and an unchanged save creates no change', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const pdf = await picked(a, 'one.pdf', 'pdf bytes')
    const audio = await picked(a, 'one.mp3', 'audio bytes')
    await usingFiles(a, async ({ imports, bridge }) => {
      const pdfAsset = await expectImport(
        a,
        await imports.start([{ source: pdf }], quietProgress),
        pdf,
        'pdf bytes'
      )
      const audioAsset = await expectImport(
        a,
        await imports.start([{ source: audio }], quietProgress),
        audio,
        'audio bytes'
      )
      const openedPdf = await openFile(bridge, pdfAsset.assetId)
      const openedAudio = await openFile(bridge, audioAsset.assetId)
      const page = { kind: 'pdf-page' as const, page: 3, pageLabel: 'iv' }
      const time = { kind: 'audio-time' as const, start: 61.5 }
      assert.equal(openedPdf.position, null)
      assert.equal(openedAudio.position, null)
      assert.deepEqual(
        await bridge.savePosition(pdfAsset.resourceId, page, openedPdf.resource.edition),
        { ok: true }
      )
      assert.deepEqual(
        await bridge.savePosition(audioAsset.resourceId, time, openedAudio.resource.edition),
        { ok: true }
      )
      const saved = a.sql('SELECT * FROM reading_positions ORDER BY id')
      assert.equal(saved.length, 2)
      assert.ok(saved.every((row) => row.dirty === 1))
      assert.deepEqual(
        await bridge.savePosition(pdfAsset.resourceId, page, openedPdf.resource.edition),
        { ok: true }
      )
      assert.deepEqual(a.sql('SELECT * FROM reading_positions ORDER BY id'), saved)
      for (const [resourceId, anchor] of [
        [audioAsset.resourceId, page],
        [pdfAsset.resourceId, { ...page, page: -1 }],
        [randomUUID(), page]
      ] as const) {
        const result = await bridge.savePosition(resourceId, anchor, openedPdf.resource.edition)
        assert.equal(result.ok, false)
      }
      assert.deepEqual((await openFile(bridge, pdfAsset.assetId)).position, page)
      assert.deepEqual((await openFile(bridge, audioAsset.assetId)).position, time)
      a.engine.transaction((db) =>
        db
          .prepare('UPDATE reading_positions SET position_json = ? WHERE id = ?')
          .run('{"kind":"x"}', audioAsset.resourceId)
      )
      assert.equal((await openFile(bridge, audioAsset.assetId)).position, null)
    })
  }))

test('6, decision 23: the latest position for the same edition wins on both computers', (t) =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    t.mock.timers.enable({ apis: ['Date'], now: world.time })
    const file = await picked(a, 'book.pdf', 'same bytes')
    const asset = await usingFiles(a, async ({ imports }) =>
      expectImport(a, await imports.start([{ source: file }], quietProgress), file, 'same bytes')
    )
    await a.pass({ full: true })
    const b = await world.join(a, 'B')
    await b.pass({ full: true })
    await usingFiles(a, async (left) =>
      usingFiles(b, async (right) => {
        const position = (page: number) => ({ kind: 'pdf-page' as const, page })
        const opened = await openFile(left.bridge, asset.assetId)
        for (const [services, page] of [
          [left, 7],
          [right, 8],
          [left, 9]
        ] as const) {
          world.tick()
          t.mock.timers.setTime(world.time)
          assert.deepEqual(
            await services.bridge.savePosition(
              asset.resourceId,
              position(page),
              opened.resource.edition
            ),
            { ok: true }
          )
        }
        for (const [from, to] of [
          [b, a],
          [a, b]
        ] as const) {
          await from.pass({ full: true })
          await exchange(
            from,
            to,
            (name) => name.startsWith('learning/reading/') && name.includes('.' + from.id + '.')
          )
          await to.pass({ full: true })
        }
        assert.deepEqual((await openFile(left.bridge, asset.assetId)).position, position(9))
        assert.deepEqual((await openFile(right.bridge, asset.assetId)).position, position(9))
        world.tick()
        t.mock.timers.setTime(world.time)
        assert.deepEqual(
          await right.bridge.savePosition(asset.resourceId, position(12), opened.resource.edition),
          { ok: true }
        )
        await b.pass({ full: true })
        await exchange(
          b,
          a,
          (name) => name.startsWith('learning/reading/') && name.includes('.' + b.id + '.')
        )
        await a.pass({ full: true })
        assert.deepEqual((await openFile(left.bridge, asset.assetId)).position, position(12))
      })
    )
  }))

for (const ending of ['range', 'whole', 'cancel'] as const) {
  test(
    'S3: a ' + ending + ' response denies writing but allows the file to be replaced by name',
    { skip: process.platform !== 'win32' && 'requires Windows file sharing' },
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const chunk = 256 * 1024
        const bytes = Buffer.alloc(3 * chunk + 23)
        for (let index = 0; index < bytes.length; index++)
          bytes[index] = index ^ (index >>> 8) ^ (index >>> 16)
        const first = 4103
        const last = 2 * chunk + 41
        const replacement = Buffer.alloc(bytes.length, 0x62)
        const source = await picked(a, 'stream.pdf', bytes)
        await usingFiles(a, async ({ imports, bridge }) => {
          const asset = await expectImport(
            a,
            await imports.start([{ source }], quietProgress),
            source,
            bytes
          )
          const file = a.part(asset.relativePath)
          const moved = path.join(a.directory, 'moved.pdf')
          const opened = await openFile(bridge, asset.assetId)
          const request = () =>
            new Request(
              opened.resource.url,
              ending === 'whole' ? undefined : { headers: { range: 'bytes=' + first + '-' + last } }
            )
          const answer = await bridge.serve(request())
          try {
            assert.equal(answer.status, ending === 'whole' ? 200 : 206)
            assert.ok(answer.body)
            assert.equal(
              answer.headers.get('content-length'),
              String(ending === 'whole' ? bytes.length : last - first + 1)
            )
            if (ending !== 'whole')
              assert.equal(
                answer.headers.get('content-range'),
                'bytes ' + first + '-' + last + '/' + bytes.length
              )
            let writeAllowed = false
            try {
              closeSync(openSync(file, 'r+'))
              writeAllowed = true
            } catch (error) {
              const { code } = error as NodeJS.ErrnoException
              if (!['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '')) throw error
            }
            await rename(file, moved)
            await put(file, replacement)
            const stale = await bridge.serve(request())
            try {
              assert.equal(stale.status, 409)
            } finally {
              await stale.body?.cancel()
            }
            if (ending === 'cancel') await answer.body.cancel()
            else
              assertBytes(
                Buffer.from(await answer.arrayBuffer()),
                ending === 'whole' ? bytes : bytes.subarray(first, last + 1)
              )
            // Response cancellation can precede the asynchronous native close.
            let released = false
            for (let attempt = 0; attempt < 50 && !released; attempt++) {
              const after = await open(moved, 'r+').catch((error: NodeJS.ErrnoException) => {
                if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code ?? '')) return null
                throw error
              })
              if (after) {
                await after.close()
                released = true
              } else await setTimeout(10)
            }
            assert.ok(released, 'a completed or cancelled body closes its reader handle')
            assert.ok(
              !writeAllowed,
              'a competing open for writing must be refused during the response'
            )
          } finally {
            if (!answer.bodyUsed) await answer.body?.cancel()
          }
        })
      })
  )
}

test(
  'S3: a file already held for writing returns 409',
  { skip: process.platform !== 'win32' && 'requires Windows file sharing' },
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'busy.pdf', 'verified bytes')
      await usingFiles(a, async ({ imports, bridge }) => {
        const asset = await expectImport(
          a,
          await imports.start([{ source }], quietProgress),
          source,
          'verified bytes'
        )
        const opened = await openFile(bridge, asset.assetId)
        const writer = await open(a.part(asset.relativePath), 'r+')
        try {
          const answer = await bridge.serve(
            new Request(opened.resource.url, { headers: { range: 'bytes=0-3' } })
          )
          await answer.body?.cancel()
          assert.equal(answer.status, 409)
        } finally {
          await writer.close()
        }
      })
    })
)

test('F8: reader.open distinguishes a file changed during comparison from a missing file', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'compare.pdf', 'verified bytes')
    await usingFiles(a, async ({ imports, bridge }) => {
      const asset = await expectImport(
        a,
        await imports.start([{ source }], quietProgress),
        source,
        'verified bytes'
      )
      const file = a.part(asset.relativePath)
      const diskOpen = fs.open
      let changed = false
      // There is no public hook between the read and the version check.
      // Pause that read to append real bytes through a separate file handle.
      fs.open = async (name, flags, mode) => {
        const handle = await diskOpen(name, flags, mode)
        if (name !== file || flags !== 'r') return handle
        const read = handle.read.bind(handle)
        handle.read = (async (...args: unknown[]) => {
          const result = await Reflect.apply(read, handle, args)
          if (!changed) {
            await fs.appendFile(file, ' appended')
            changed = true
          }
          return result
        }) as typeof handle.read
        return handle
      }
      syncBuiltinESMExports()
      let answer
      try {
        answer = await bridge.open(asset.assetId)
      } finally {
        fs.open = diskOpen
        syncBuiltinESMExports()
      }
      assert.ok(changed, 'comparison read was followed by a real write')
      await rm(file)
      assert.deepEqual(await bridge.open(asset.assetId), { ok: false, code: 'missing_file' })
      assert.deepEqual(answer, { ok: false, code: 'other_content' })
    })
  }))
