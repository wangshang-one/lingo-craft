import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseAnchor, parsePosition, parseRange } from '../src/main/modules/reader'
import { serveFolderFile } from '../src/main/asset-files'

// Decision 23: the reader bridge and synced positions now use the saved edition.
// The host behavior is exercised in library-files-reading and library-files-edition.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-reader-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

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
