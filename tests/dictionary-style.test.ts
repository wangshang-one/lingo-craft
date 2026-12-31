import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeDictionary } from './mdict-fixtures.mjs'
import { sharedFolder, testClock } from './shared-folder'
import { handle } from '../src/main/dictionaries/worker'
import type { DictionaryRequest, DictionaryWorker } from '../src/main/dictionaries/worker-client'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import { parseDictionaryStyle } from '../src/main/modules/dictionary'
import { openEngine, type DatabaseEngine } from '../src/main/database/connection'
import { createDictionaryOperations, MAX_STYLE_VERSIONS } from '../src/main/use-cases/dictionaries'
import { createDictionaryStore } from '../src/main/database/dictionaries'
import { connectDatabase } from '../src/main/database'
import { serveDatabase, type ServerPort } from '../src/main/database/worker'
import { frameStyle, escapeStyleText } from '../src/renderer/src/features/dictionary/frame-style'
import {
  DEFAULT_DICTIONARY_STYLE,
  DICTIONARY_CSS_LIMIT,
  type DictionaryStyle
} from '../src/shared/contracts/dictionary'
import type { LibrarySnapshot } from '../src/shared/contracts/library'

// D2 step 2 (0108): display styles of imported dictionaries.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-d2s-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const style = (changes: Partial<DictionaryStyle>): DictionaryStyle => ({
  ...DEFAULT_DICTIONARY_STYLE,
  ...changes
})

function inProcessWorker(): DictionaryWorker {
  const opened = new Set<string>()
  return {
    async call(request: DictionaryRequest) {
      if (request.type === 'open') opened.add(request.spec.id)
      if (request.type === 'close') opened.delete(request.id)
      return handle(request) as never
    },
    isOpen: (id: string) => opened.has(id),
    openIds: () => [...opened],
    async stop() {
      for (const id of opened) handle({ type: 'close', id })
      opened.clear()
    }
  } as DictionaryWorker
}

async function computer(
  directory: string,
  name: string,
  root: string,
  join?: string,
  now = () => new Date()
) {
  const engine = await openEngine({
    now,
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const { port1, port2 } = new MessageChannel()
  serveDatabase(port2 as unknown as ServerPort, engine)
  const client = connectDatabase(port1, engine.status, once(port1, 'close'))
  let picked: string | null = null
  let pickedCss: string | null = null
  const snapshot = { name: 'source', root, files: [], warnings: [], truncated: false }
  const worker = inProcessWorker()
  const library = createDictionaryLibrary({
    database: Promise.resolve(client),
    library: { current: async () => ({ ok: true, library: snapshot as LibrarySnapshot }) },
    worker,
    pickMdx: async () => picked,
    pickCss: async () => pickedCss
  })
  async function importFile(file: string) {
    picked = file
    const proposal = await library.proposeImport()
    assert.ok(proposal.ok)
    const result = await library.confirmImport(proposal.token, [])
    assert.ok(result.ok)
    return result.id
  }
  const close = async () => {
    await library.close()
    await client.close()
  }
  return {
    engine,
    client,
    library,
    worker,
    importFile,
    close,
    pickCss: (file: string | null) => (pickedCss = file)
  }
}

const tables = (engine: DatabaseEngine) =>
  engine.transaction((db) => ({
    styles: db.prepare('SELECT * FROM dictionary_styles ORDER BY id').all(),
    versions: db.prepare('SELECT * FROM dictionary_style_versions ORDER BY rowid').all(),
    dictionaries: db.prepare('SELECT * FROM dictionaries ORDER BY id').all()
  }))

test('a style is accepted only with listed values, and stored the same way every time', () => {
  assert.deepEqual(parseDictionaryStyle(DEFAULT_DICTIONARY_STYLE), DEFAULT_DICTIONARY_STYLE)
  const full = style({
    mode: 'custom',
    fontFamily: 'serif',
    fontScale: 125,
    lineHeight: 1.7,
    contentWidth: 640,
    paragraphSpacing: 0.5,
    imageMaxHeight: 240,
    colors: 'theme',
    css: '.d { color: red }',
    replaceOriginal: true
  })
  // Extra fields are dropped; the order is fixed.
  assert.equal(JSON.stringify(parseDictionaryStyle({ extra: 1, ...full })), JSON.stringify(full))
  for (const bad of [
    null,
    [],
    'original',
    { ...full, mode: 'fancy' },
    { ...full, fontFamily: 'Comic Sans' },
    { ...full, fontScale: 101 },
    { ...full, fontScale: '125' },
    { ...full, lineHeight: 3 },
    { ...full, contentWidth: 10_000 },
    { ...full, paragraphSpacing: -1 },
    { ...full, imageMaxHeight: 1 },
    { ...full, colors: 'dark' },
    { ...full, replaceOriginal: 'yes' },
    { ...full, css: 5 },
    { ...full, css: 'a\0b' },
    // Over the limit in bytes, though not in characters.
    { ...full, css: '語'.repeat(Math.ceil(DICTIONARY_CSS_LIMIT / 3) + 1) }
  ])
    assert.equal(parseDictionaryStyle(bad), null, JSON.stringify(bad)?.slice(0, 60))
  assert.ok(parseDictionaryStyle({ ...full, css: 'a'.repeat(DICTIONARY_CSS_LIMIT) }))
})

test('the frame CSS follows the mode; user CSS cannot leave its style element', () => {
  assert.deepEqual(frameStyle(null, true), { loadOriginal: true, css: '' })
  const adjustments = style({
    mode: 'original',
    fontScale: 150,
    colors: 'theme',
    css: 'b{}',
    replaceOriginal: true
  })
  assert.deepEqual(frameStyle(adjustments, true), { loadOriginal: true, css: '' }, 'kept, unused')

  const adjusted = frameStyle({ ...adjustments, mode: 'adjusted' }, false)
  assert.equal(adjusted.loadOriginal, true, 'replacing applies to custom only')
  assert.match(adjusted.css, /zoom:1\.5/)
  assert.doesNotMatch(adjusted.css, /invert/, 'light app: no inversion')
  assert.doesNotMatch(adjusted.css, /b\{\}/, 'user CSS is for custom only')
  assert.match(frameStyle({ ...adjustments, mode: 'adjusted' }, true).css, /invert\(1\)/)
  assert.equal(
    frameStyle(style({ mode: 'adjusted' }), true).css,
    '',
    'nothing chosen, nothing added'
  )

  const custom = frameStyle(
    { ...adjustments, mode: 'custom', css: 'p{}</STYLE><script>parent.x=1</script>' },
    false
  )
  assert.equal(custom.loadOriginal, false)
  assert.doesNotMatch(custom.css, /<\/style/i)
  assert.match(custom.css, /<\\\/STYLE><script>/)
  assert.equal(escapeStyleText('a</style>b</Style'), 'a<\\/style>b<\\/Style')
})

test('saving styles: conflicts are reported, history is bounded, reads write nothing', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    await mkdir(source, { recursive: true })
    const mdx = path.join(directory, '甲.mdx')
    await writeFile(
      mdx,
      makeDictionary([
        { key: 'あ', body: '<p class="d">最初の項目</p>' },
        { key: '甲', body: '<p class="d">甲の説明</p>' }
      ]).bytes
    )
    const a = await computer(directory, 'A', source)
    try {
      const id = await a.importFile(mdx)
      const initial = await a.library.style(id)
      assert.deepEqual(initial, {
        ok: true,
        style: DEFAULT_DICTIONARY_STYLE,
        revision: null,
        versions: []
      })
      assert.deepEqual(await a.library.style(randomUUID()), { ok: false, code: 'not_found' })

      const bigger = style({ mode: 'adjusted', fontScale: 150 })
      const first = await a.library.saveStyle(id, bigger, null)
      assert.ok(first.ok)
      // A second editor that still holds "nothing saved" is told, not obeyed.
      assert.deepEqual(await a.library.saveStyle(id, DEFAULT_DICTIONARY_STYLE, null), {
        ok: false,
        code: 'changed'
      })
      assert.deepEqual(
        await a.library.saveStyle(
          id,
          { ...bigger, fontScale: 333 } as DictionaryStyle,
          first.revision
        ),
        { ok: false, code: 'invalid_request' }
      )

      // Lookups carry the saved style; the list carries its revision.
      const hits = await a.library.lookup(['甲'])
      assert.deepEqual(hits[0].style, bigger)
      const listed = await a.library.imported()
      assert.ok(listed.ok && listed.dictionaries[0].styleRevision === first.revision)

      // Reading (state, versions, list, lookup, preview) never writes.
      const before = tables(a.engine)
      await a.library.style(id)
      await a.library.imported()
      await a.library.lookup(['甲'])
      await a.library.previewEntry(id, '')
      assert.deepEqual(tables(a.engine), before)

      // Many saves: the newest 20 are kept on this computer.
      let revision = first.revision
      for (let n = 0; n < MAX_STYLE_VERSIONS + 5; n++) {
        const saved = await a.library.saveStyle(
          id,
          style({ mode: 'custom', css: `/* ${n} */` }),
          revision
        )
        assert.ok(saved.ok)
        revision = saved.revision
      }
      const state = await a.library.style(id)
      assert.ok(state.ok)
      assert.equal(state.versions.length, MAX_STYLE_VERSIONS)
      assert.equal(state.versions[0].revision, revision, 'newest first')
      assert.equal(tables(a.engine).versions.length, MAX_STYLE_VERSIONS)
      const older = await a.library.styleVersion(id, state.versions[3].revision)
      assert.ok(older.ok && older.style.css === `/* ${MAX_STYLE_VERSIONS + 5 - 4} */`)
      assert.deepEqual(await a.library.styleVersion(id, randomUUID()), {
        ok: false,
        code: 'not_found'
      })

      // Permanent deletion removes the style (synced tombstone) and the history.
      await a.library.change({ kind: 'trash', id })
      assert.deepEqual(await a.library.style(id).then((s) => s.ok), true, 'editable in the bin')
      assert.ok((await a.library.purge(id)).ok)
      const after = tables(a.engine)
      assert.deepEqual(
        after.styles.map((row) => [row.deleted, row.dirty]),
        [[1, 1]]
      )
      assert.equal(after.versions.length, 0)
    } finally {
      await a.close()
    }
  }))

test('preview entry and CSS import never expose paths and respect the bin', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    await mkdir(source, { recursive: true })
    const mdx = path.join(directory, '甲.mdx')
    await writeFile(
      mdx,
      makeDictionary([
        { key: 'あ', body: '<p>最初の項目</p>' },
        { key: '甲', body: '<p>甲の説明</p>' }
      ]).bytes
    )
    const a = await computer(directory, 'A', source)
    try {
      const id = await a.importFile(mdx)
      const word = await a.library.previewEntry(id, '甲')
      assert.ok(word.ok && word.entry?.key === '甲')
      const fallback = await a.library.previewEntry(id, 'ない')
      assert.ok(fallback.ok && fallback.entry?.key === 'あ', 'unknown word: first entry')
      // A dictionary not used in lookups can be previewed.
      await a.library.change({ kind: 'enable', id, enabled: false })
      assert.ok((await a.library.previewEntry(id, '')).ok)
      // It stays open while previewing (its pictures load through it); the next
      // lookup closes it.
      assert.ok(a.worker.isOpen(id))
      await a.library.lookup(['甲'])
      assert.ok(!a.worker.isOpen(id))
      await a.library.change({ kind: 'trash', id })
      assert.deepEqual(await a.library.previewEntry(id, ''), { ok: false, code: 'not_found' })

      a.pickCss(null)
      assert.deepEqual(await a.library.importCss(), { ok: false, code: 'cancelled' })
      const css = path.join(directory, 'mine.css')
      await writeFile(css, '﻿.d { color: rgb(4, 5, 6) }')
      a.pickCss(css)
      const imported = await a.library.importCss()
      assert.deepEqual(imported, { ok: true, css: '.d { color: rgb(4, 5, 6) }', name: 'mine.css' })
      assert.ok(!JSON.stringify(imported).includes(directory), 'no path reaches the page')
      await writeFile(css, 'a'.repeat(DICTIONARY_CSS_LIMIT + 1))
      assert.deepEqual(await a.library.importCss(), { ok: false, code: 'too_large' })
      await writeFile(css, Buffer.from([0xff, 0xfe, 0x00, 0x41]))
      assert.deepEqual(await a.library.importCss(), { ok: false, code: 'unreadable' })
      const notCss = path.join(directory, 'mine.txt')
      await writeFile(notCss, 'p{}')
      a.pickCss(notCss)
      assert.deepEqual(await a.library.importCss(), { ok: false, code: 'unreadable' })
    } finally {
      await a.close()
    }
  }))

test('styles sync; a local style replaced by sync or by "save anyway" stays in history', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'shared-folder')
    await mkdir(source, { recursive: true })
    const mdx = path.join(directory, '甲.mdx')
    await writeFile(mdx, makeDictionary([{ key: '甲', body: '<p>甲</p>' }]).bytes)
    const { pass } = sharedFolder(directory)
    const now = testClock()
    const a = await computer(directory, 'A', source, undefined, now)
    const b = await computer(directory, 'B', source, a.engine.status.libraryId, now)
    try {
      const id = await a.importFile(mdx)
      const onA = style({ mode: 'adjusted', fontScale: 125 })
      const savedA = await a.library.saveStyle(id, onA, null)
      assert.ok(savedA.ok)
      await pass(a.engine)
      await pass(b.engine)
      const fromA = await b.library.style(id)
      assert.ok(fromA.ok)
      assert.deepEqual([fromA.style, fromA.revision], [onA, savedA.revision])
      assert.deepEqual((await b.library.lookup(['甲']))[0].style, onA)

      // A saves later. B keeps its earlier save in history.
      const onB = style({ mode: 'adjusted', fontScale: 90 })
      const savedB = await b.library.saveStyle(id, onB, savedA.revision)
      assert.ok(savedB.ok)
      const newerA = await a.library.saveStyle(
        id,
        style({ mode: 'adjusted', fontScale: 200 }),
        savedA.revision
      )
      assert.ok(newerA.ok)
      await pass(a.engine)
      await pass(b.engine)
      const onBNow = await b.library.style(id)
      assert.ok(onBNow.ok)
      assert.equal(onBNow.style.fontScale, 200)
      assert.ok(onBNow.versions.some((version) => version.revision === savedB.revision))

      // The earlier save also reaches the computer that never had it.
      await pass(a.engine)
      const earlier = await a.library.styleVersion(id, savedB.revision)
      assert.ok(earlier.ok)
      assert.deepEqual(earlier.style, onB)

      // "Save anyway" over the version that came from A keeps A's in B's history.
      const anyway = await b.library.saveStyle(id, onB, onBNow.revision)
      assert.ok(anyway.ok)
      const kept = await b.library.style(id)
      assert.ok(kept.ok)
      assert.ok(kept.versions.some((version) => version.revision === newerA.revision))
      const loadedBack = await b.library.styleVersion(id, newerA.revision)
      assert.ok(loadedBack.ok && loadedBack.style.fontScale === 200)
    } finally {
      await a.close()
      await b.close()
    }
  }))

test('history keeps the newest saves even when the clock goes back', () =>
  withTemp(async (directory) => {
    const engine = await openEngine({
      file: path.join(directory, 'library.sqlite'),
      deviceId: randomUUID(),
      backupDirectory: path.join(directory, 'backups')
    })
    try {
      // Each save is an hour earlier than the one before.
      let clock = Date.parse('2026-11-15T12:00:00.000Z')
      const ops = createDictionaryOperations({
        store: createDictionaryStore(engine),
        newId: randomUUID,
        now: () => new Date((clock -= 3_600_000))
      })
      const registered = ops.register(engine.status.deviceId, {
        title: '甲',
        files: [{ role: 'mdx', digest: 'a'.repeat(64), size: 1, name: '甲.mdx' }]
      })
      assert.equal(registered.kind, 'registered')
      if (registered.kind !== 'registered') return
      const id = registered.record.id
      let revision: string | null = null
      for (let n = 0; n < MAX_STYLE_VERSIONS + 5; n++) {
        const saved = ops.saveStyle(engine.status.deviceId, {
          id,
          style: style({ mode: 'custom', css: `/* ${n} */` }),
          expectedRevision: revision
        })
        assert.equal(saved.kind, 'saved')
        if (saved.kind === 'saved') revision = saved.revision
      }
      const state = ops.styleOf({ id })
      assert.equal(state.kind, 'found')
      if (state.kind !== 'found') return
      assert.equal(state.versions.length, MAX_STYLE_VERSIONS)
      assert.equal(state.versions[0].revision, revision, 'the last save is first and kept')
      assert.equal(state.style.css, `/* ${MAX_STYLE_VERSIONS + 4} */`)
    } finally {
      engine.close()
    }
  }))

test("a dictionary deleted on another computer takes this computer's style history with it", () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'shared-folder')
    await mkdir(source, { recursive: true })
    const mdx = path.join(directory, '甲.mdx')
    await writeFile(mdx, makeDictionary([{ key: '甲', body: '<p>甲</p>' }]).bytes)
    const { pass } = sharedFolder(directory)
    const a = await computer(directory, 'A', source)
    const b = await computer(directory, 'B', source, a.engine.status.libraryId)
    try {
      const id = await a.importFile(mdx)
      await pass(a.engine)
      await pass(b.engine)
      assert.ok(
        (await b.library.saveStyle(id, style({ mode: 'adjusted', fontScale: 90 }), null)).ok
      )
      assert.equal(tables(b.engine).versions.length, 1)
      await pass(b.engine)
      await pass(a.engine)
      await a.library.change({ kind: 'trash', id })
      assert.ok((await a.library.purge(id)).ok)
      await pass(a.engine)
      await pass(b.engine)
      assert.equal(tables(b.engine).versions.length, 0)
      assert.deepEqual(await b.library.styleVersion(id, randomUUID()), {
        ok: false,
        code: 'not_found'
      })
    } finally {
      await a.close()
      await b.close()
    }
  }))
