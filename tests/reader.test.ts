import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder, testClock } from './shared-folder'
import { parseAnchor, parsePosition, parseRange } from '../src/main/modules/reader'
import { serveFolderFile } from '../src/main/asset-files'
import { createReaderBridge } from '../src/main/reader-bridge'
import { openEngine } from '../src/main/database/connection'
import { createResourceStore } from '../src/main/database/resources'
import { createReadingStore } from '../src/main/database/reading'
import { connectDatabase } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import { createResourceOperations } from '../src/main/use-cases/resources'
import { createReadingOperations } from '../src/main/use-cases/reading'
import { assetUrl } from '../src/shared/contracts/reader'

// Reading (0083): anchors, byte ranges, serving files from the source folder,
// saved positions and their sync. Plain Node (0076 two-layer tests).

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-reader-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function library(directory: string, name: string, join?: string, now = () => new Date()) {
  const engine = await openEngine({
    now,
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const resources = createResourceOperations({
    store: createResourceStore(engine),
    newId: randomUUID,
    now: () => new Date()
  })
  const reading = createReadingOperations({
    store: createReadingStore(engine),
    newId: randomUUID,
    now: () => new Date()
  })
  return { engine, resources, reading, device: engine.status.deviceId }
}

const file = (relativePath: string, size: number, kind: 'pdf' | 'audio' = 'pdf') => ({
  relativePath,
  name: relativePath.split('/').pop()!,
  kind,
  size
})

test('anchors are checked and normalized; unknown or out-of-range ones are refused', () => {
  assert.deepEqual(parseAnchor({ kind: 'pdf-page', page: 3 }), { kind: 'pdf-page', page: 3 })
  assert.deepEqual(parseAnchor({ kind: 'pdf-page', page: 12, pageLabel: '8', extra: 1 }), {
    kind: 'pdf-page',
    page: 12,
    pageLabel: '8'
  })
  assert.deepEqual(
    parseAnchor({
      kind: 'pdf-text',
      page: 2,
      text: 'こんにちは',
      rects: [[0.123456, 0.2, 0.3, 0.05]]
    }),
    { kind: 'pdf-text', page: 2, text: 'こんにちは', rects: [[0.1235, 0.2, 0.3, 0.05]] }
  )
  assert.deepEqual(parseAnchor({ kind: 'audio-time', start: 1.23456, end: 4 }), {
    kind: 'audio-time',
    start: 1.235,
    end: 4
  })
  for (const bad of [
    null,
    'pdf-page',
    [],
    { kind: 'pdf-page', page: 0 },
    { kind: 'pdf-page', page: 1.5 },
    { kind: 'pdf-page', page: 100_001 },
    { kind: 'pdf-page', page: 1, pageLabel: '' },
    { kind: 'pdf-text', page: 1, text: '  ', rects: [[0, 0, 0.1, 0.1]] },
    { kind: 'pdf-text', page: 1, text: 'a', rects: [] },
    { kind: 'pdf-text', page: 1, text: 'a', rects: [[0.9, 0, 0.2, 0.1]] },
    { kind: 'pdf-text', page: 1, text: 'a', rects: [[0, 0, Number.NaN, 0.1]] },
    { kind: 'pdf-text', page: 1, text: 'x'.repeat(4001), rects: [[0, 0, 0.1, 0.1]] },
    { kind: 'audio-time', start: -1 },
    { kind: 'audio-time', start: Number.POSITIVE_INFINITY },
    { kind: 'audio-time', start: 5, end: 4 },
    { kind: 'video-time', start: 1 }
  ])
    assert.equal(parseAnchor(bad), null, JSON.stringify(bad))
  // A reading position is a page for PDFs and a point in time for audio.
  assert.ok(parsePosition({ kind: 'pdf-page', page: 2 }, 'pdf'))
  assert.equal(parsePosition({ kind: 'pdf-page', page: 2 }, 'audio'), null)
  assert.equal(parsePosition({ kind: 'audio-time', start: 1, end: 2 }, 'audio'), null)
  assert.equal(
    parsePosition({ kind: 'pdf-text', page: 1, text: 'a', rects: [[0, 0, 0.1, 0.1]] }, 'pdf'),
    null
  )
})

test('byte ranges: single ranges are honoured, malformed ones fall back to the whole file', () => {
  assert.deepEqual(parseRange(null, 100), { kind: 'whole' })
  assert.deepEqual(parseRange('bytes=0-9', 100), { kind: 'partial', start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=90-', 100), { kind: 'partial', start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=-10', 100), { kind: 'partial', start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=-500', 100), { kind: 'partial', start: 0, end: 99 })
  assert.deepEqual(parseRange('bytes=50-500', 100), { kind: 'partial', start: 50, end: 99 })
  assert.deepEqual(parseRange('bytes=100-', 100), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=9-3', 100), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=0-1', 0), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=0-1,5-6', 100), { kind: 'whole' })
  assert.deepEqual(parseRange('items=0-1', 100), { kind: 'whole' })
  assert.deepEqual(parseRange('bytes=-', 100), { kind: 'whole' })
})

test('files are served only from inside the folder, with byte ranges', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(path.join(folder, '第一课'), { recursive: true })
    await writeFile(path.join(folder, '第一课', '音频.mp3'), '0123456789')
    await writeFile(path.join(directory, 'secret.pdf'), 'outside')
    const get = (relativePath: string, headers: Record<string, string> = {}, method = 'GET') =>
      serveFolderFile(
        new Request('lingo-asset://asset/x', { method, headers }),
        folder,
        relativePath
      )

    const whole = await get('第一课/音频.mp3')
    assert.equal(whole.status, 200)
    assert.equal(whole.headers.get('content-type'), 'audio/mpeg')
    assert.equal(whole.headers.get('accept-ranges'), 'bytes')
    assert.equal(whole.headers.get('content-length'), '10')
    assert.equal(await whole.text(), '0123456789')

    const part = await get('第一课/音频.mp3', { range: 'bytes=2-5' })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10')
    assert.equal(await part.text(), '2345')

    const tail = await get('第一课/音频.mp3', { range: 'bytes=-3' })
    assert.equal(await tail.text(), '789')
    const beyond = await get('第一课/音频.mp3', { range: 'bytes=10-' })
    assert.equal(beyond.status, 416)
    assert.equal(beyond.headers.get('content-range'), 'bytes */10')

    const head = await get('第一课/音频.mp3', {}, 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), '10')
    assert.equal((await get('第一课/音频.mp3', {}, 'POST')).status, 405)
    assert.equal((await get('第一课/音频.mp3', {}, 'OPTIONS')).status, 204)

    // Paths that leave the folder, hidden entries and folders are refused.
    for (const bad of [
      '../secret.pdf',
      '第一课/../../secret.pdf',
      '/secret.pdf',
      '.lingo-craft/x',
      'a\\b'
    ])
      assert.equal((await get(bad)).status, 400, bad)
    assert.equal((await get('第一课')).status, 404)
    assert.equal((await get('没有.pdf')).status, 404)

    // A link inside the folder that points outside it is not followed.
    let linked = false
    try {
      await symlink(directory, path.join(folder, 'escape'), 'junction')
      linked = true
    } catch {
      // Creating links may need extra rights on some systems.
    }
    if (linked) assert.equal((await get('escape/secret.pdf')).status, 403)
  }))

test('reading positions: saved per resource, checked by kind, unchanged saves skipped', () =>
  withTemp(async (directory) => {
    const a = await library(directory, 'A')
    try {
      const result = a.resources.register(a.device, [
        file('课/1.pdf', 10),
        file('课/1.mp3', 20, 'audio')
      ])
      assert.equal(result.kind, 'registered')
      if (result.kind !== 'registered') return
      const [pdf, audio] = result.registered.map((item) => item.resourceId)
      assert.equal(a.reading.position(pdf), null)
      assert.deepEqual(a.reading.savePosition(a.device, pdf, { kind: 'pdf-page', page: 3 }), {
        kind: 'saved'
      })
      assert.deepEqual(a.reading.position(pdf), { kind: 'pdf-page', page: 3 })
      assert.deepEqual(a.reading.savePosition(a.device, pdf, { kind: 'pdf-page', page: 3 }), {
        kind: 'unchanged'
      })
      a.reading.savePosition(a.device, pdf, { kind: 'pdf-page', page: 4, pageLabel: 'iv' })
      assert.deepEqual(a.reading.position(pdf), { kind: 'pdf-page', page: 4, pageLabel: 'iv' })
      // A PDF position on an audio file, a malformed one, or an unknown resource.
      assert.equal(
        a.reading.savePosition(a.device, audio, { kind: 'pdf-page', page: 1 }).kind,
        'rejected'
      )
      assert.equal(
        a.reading.savePosition(a.device, pdf, { kind: 'pdf-page', page: -1 }).kind,
        'rejected'
      )
      assert.equal(
        a.reading.savePosition(a.device, 'nope', { kind: 'pdf-page', page: 1 }).kind,
        'rejected'
      )
      a.reading.savePosition(a.device, audio, { kind: 'audio-time', start: 61.5 })
      assert.deepEqual(a.reading.position(audio), { kind: 'audio-time', start: 61.5 })
      const rows = a.engine
        .transaction((db) => db.prepare('SELECT dirty FROM reading_positions').all())
        .map((row) => row.dirty)
      assert.deepEqual(rows, [1, 1])
      // A stored position that is not valid (e.g. from a newer app) reads as none.
      a.engine.transaction((db) =>
        db
          .prepare('UPDATE reading_positions SET position_json = \'{"kind":"x"}\' WHERE id = ?')
          .run(audio)
      )
      assert.equal(a.reading.position(audio), null)
    } finally {
      a.engine.close()
    }
  }))

test('reading positions sync to the other computer; the later saved one wins', () =>
  withTemp(async (directory) => {
    const now = testClock()
    const a = await library(directory, 'A', undefined, now)
    const b = await library(directory, 'B', a.engine.status.libraryId, now)
    const { pass } = sharedFolder(directory)
    try {
      const registered = a.resources.register(a.device, [file('课/1.pdf', 10)])
      if (registered.kind !== 'registered') throw new Error('not registered')
      const resourceId = registered.registered[0].resourceId
      a.reading.savePosition(a.device, resourceId, { kind: 'pdf-page', page: 7 })
      await pass(a.engine)
      await pass(b.engine)
      assert.deepEqual(b.reading.position(resourceId), { kind: 'pdf-page', page: 7 })
      // A saves later, even though B writes its log first.
      b.reading.savePosition(b.device, resourceId, { kind: 'pdf-page', page: 8 })
      a.reading.savePosition(a.device, resourceId, { kind: 'pdf-page', page: 9 })
      await pass(b.engine)
      await pass(a.engine)
      await pass(b.engine)
      assert.deepEqual(b.reading.position(resourceId), { kind: 'pdf-page', page: 9 })
      assert.deepEqual(a.reading.position(resourceId), b.reading.position(resourceId))
      // B moves on again. A sees the new page.
      b.reading.savePosition(b.device, resourceId, { kind: 'pdf-page', page: 12 })
      await pass(b.engine)
      await pass(a.engine)
      assert.deepEqual(a.reading.position(resourceId), { kind: 'pdf-page', page: 12 })
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))

test('the reader bridge opens registered files by asset ID and serves only those', () =>
  withTemp(async (directory) => {
    const folder = path.join(directory, 'source')
    await mkdir(path.join(folder, '第一册'), { recursive: true })
    await writeFile(path.join(folder, '第一册', 'a.pdf'), '%PDF-1.4 test')
    await writeFile(path.join(folder, '第一册', 'b.mp3'), 'audio')
    const pdfjsData = path.join(directory, 'pdfjs')
    await mkdir(path.join(pdfjsData, 'cmaps'), { recursive: true })
    await writeFile(path.join(pdfjsData, 'cmaps', 'UniJIS-UCS2-H.bcmap'), 'cmap')
    await writeFile(path.join(pdfjsData, 'secret.txt'), 'no')
    const { engine, resources, device } = await library(directory, 'A')
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const client = connectDatabase(port1, engine.status, once(port1, 'close'))
    const bridge = createReaderBridge({
      root: async () => folder,
      database: Promise.resolve(client),
      pdfjsData
    })
    try {
      const registered = resources.register(device, [file('第一册/a.pdf', 13)])
      if (registered.kind !== 'registered') throw new Error('not registered')
      const { assetId, resourceId } = registered.registered[0]
      const opened = await bridge.open(assetId)
      assert.ok(opened.ok)
      if (!opened.ok) return
      assert.equal(opened.resource.url, assetUrl(assetId))
      assert.equal(opened.resource.sizeChanged, false)
      assert.equal(opened.position, null)
      const served = await bridge.serve(new Request(opened.resource.url))
      assert.equal(served.status, 200)
      assert.equal(await served.text(), '%PDF-1.4 test')

      assert.deepEqual(await bridge.savePosition(resourceId, { kind: 'pdf-page', page: 2 }), {
        ok: true
      })
      const reopened = await bridge.open(assetId)
      assert.deepEqual(reopened.ok && reopened.position, { kind: 'pdf-page', page: 2 })
      assert.deepEqual(await bridge.savePosition(resourceId, { kind: 'audio-time', start: 1 }), {
        ok: false,
        code: 'invalid_request'
      })

      // The file changed size on disk: still opens, with a warning.
      await writeFile(path.join(folder, '第一册', 'a.pdf'), '%PDF-1.4 replaced')
      const changed = await bridge.open(assetId)
      assert.equal(changed.ok && changed.resource.sizeChanged, true)

      // Unregistered files, unknown IDs and odd addresses get nothing.
      assert.deepEqual(await bridge.open('../../a.pdf'), { ok: false, code: 'invalid_request' })
      assert.deepEqual(await bridge.open(randomUUID()), { ok: false, code: 'not_found' })
      for (const url of [
        `lingo-asset://asset/${randomUUID()}`,
        'lingo-asset://asset/..%2F第一册%2Fb.mp3',
        'lingo-asset://file/第一册/b.mp3',
        'lingo-asset://pdfjs/secret.txt',
        'lingo-asset://pdfjs/cmaps/../secret.txt',
        'lingo-asset://pdfjs/other/x'
      ]) {
        const response = await bridge.serve(new Request(url))
        assert.ok(response.status >= 400, `${url}: ${response.status}`)
      }
      const cmap = await bridge.serve(new Request('lingo-asset://pdfjs/cmaps/UniJIS-UCS2-H.bcmap'))
      assert.equal(await cmap.text(), 'cmap')

      // A registered file that has gone missing from the folder.
      await rm(path.join(folder, '第一册', 'a.pdf'))
      assert.deepEqual(await bridge.open(assetId), { ok: false, code: 'missing_file' })
      assert.equal((await bridge.serve(new Request(assetUrl(assetId)))).status, 404)

      // Without a database nothing opens.
      const offline = createReaderBridge({
        root: async () => folder,
        database: Promise.resolve(null),
        pdfjsData
      })
      assert.deepEqual(await offline.open(assetId), { ok: false, code: 'database_unavailable' })
      assert.equal((await offline.serve(new Request(assetUrl(assetId)))).status, 503)
    } finally {
      await client.close()
    }
  }))
