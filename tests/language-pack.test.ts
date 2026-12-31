import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { gzipSync } from 'node:zlib'
import { mkdir, mkdtemp, readdir, rm, writeFile, readFile, rename } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import {
  createJmdictReader,
  foldKey,
  parseQuery,
  type JmdictEntry
} from '../src/main/modules/language-pack'
import { buildPackFile, openPackFile } from '../src/main/language-pack/pack-file'
import { ENTRIES, jmdictXml } from './jmdict-fixture'
import { createLanguagePackService, TASK_KIND } from '../src/main/language-pack/service'
import { openEngine } from '../src/main/database/connection'
import { createTaskStore } from '../src/main/database/tasks'
import { createTaskOperations } from '../src/main/use-cases/tasks'
import { connectDatabase } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'

// JMdict base language pack (0084). Plain Node with generated JMdict files.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-pack-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function read(text: string): { entries: JmdictEntry[]; created: string | null } {
  const entries: JmdictEntry[] = []
  const reader = createJmdictReader((entry) => entries.push(entry))
  reader.write(text)
  return { entries, created: reader.close().created }
}

test('the JMdict reader checks entries and keeps codes, restrictions and inherited parts of speech', () => {
  const { entries, created } = read(jmdictXml())
  assert.equal(created, '2026-11-13')
  assert.equal(entries.length, 5)
  const eat = entries[0]
  assert.equal(eat.seq, 1358280)
  assert.deepEqual(eat.senses[0].pos, ['v1', 'vt'])
  assert.deepEqual(eat.senses[1].pos, ['v1', 'vt'], 'a sense without pos inherits the previous')
  assert.deepEqual(
    eat.senses[0].examples[0].sentences.map((s) => s.language),
    ['jpn', 'eng']
  )
  const raw = entries[4]
  assert.deepEqual(raw.readings[0].restrict, ['生'])
  assert.deepEqual(raw.senses[1].misc, ['uk'])

  for (const [bad, reason] of [
    [jmdictXml().replace('<!ENTITY v1 "Ichidan verb">', '<!ENTITY v1 SYSTEM "http://x/">'), /dtd/],
    [
      jmdictXml(
        ENTRIES +
          '<entry><ent_seq>1080000</ent_seq><r_ele><reb>て</reb></r_ele><sense><gloss>x</gloss></sense></entry>'
      ),
      /duplicate/
    ],
    [
      jmdictXml(
        '<entry><ent_seq>1</ent_seq><r_ele><reb>あ</reb></r_ele><sense><gloss>x</gloss><unknown/></sense></entry>'
      ),
      /unsupported/
    ],
    [
      jmdictXml(
        '<entry><ent_seq>1</ent_seq><r_ele><reb>あ</reb><re_restr>無</re_restr></r_ele><sense><gloss>x</gloss></sense></entry>'
      ),
      /unknown-writing/
    ],
    [jmdictXml('<entry><ent_seq>1</ent_seq><r_ele><reb>あ</reb></r_ele></entry>'), /missing-sense/],
    [jmdictXml().replace('</JMdict>', ''), /incomplete|Unclosed/]
  ] as const)
    assert.throws(() => read(bad), reason)
})

test('lookup keys fold katakana, width and case the same way for words and queries', () => {
  assert.equal(foldKey('テレビ'), 'てれび')
  assert.equal(foldKey(' ＴＶゲーム '), 'tvげーむ')
  assert.equal(foldKey('ヴァ'), 'ゔぁ')
  assert.equal(foldKey('食べる'), '食べる')
  assert.equal(parseQuery('  '), null)
  assert.equal(parseQuery('x'.repeat(65)), null)
  assert.equal(parseQuery(42), null)
  assert.equal(parseQuery('タベル'), 'たべる')
})

test('a pack file is built from the gzip source and answers exact and prefix lookups', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'JMdict_e.gz')
    await writeFile(source, gzipSync(jmdictXml()))
    const output = path.join(directory, 'pack.sqlite')
    const progress: number[] = []
    const built = await buildPackFile(source, output, { sourceDigest: 'a'.repeat(64) }, (n) =>
      progress.push(n)
    )
    assert.deepEqual(built, { created: '2026-11-13', entries: 5 })
    assert.equal(progress.at(-1), 5)
    const pack = openPackFile(output)
    try {
      assert.equal(pack.entries, 5)
      // Kanji, hiragana and katakana all find 食べる; exact matches come first.
      for (const query of ['食べる', 'たべる', 'タベル', '喰べる']) {
        const { entries } = pack.lookup(foldKey(query), 40)
        assert.equal(entries[0].sourceId, 1358280, query)
      }
      const eat = pack.lookup('たべる', 40).entries[0]
      assert.equal(eat.common, true)
      assert.deepEqual(eat.senses[0].pos, [
        { code: 'v1', label: 'Ichidan verb' },
        { code: 'vt', label: 'transitive verb' }
      ])
      assert.deepEqual(eat.senses[0].examples, [
        { japanese: 'ご飯を食べる。', english: 'I eat rice.' }
      ])
      // Prefix: longer words follow; the common one (食べ物) before the rare one.
      const prefix = pack.lookup('たべ', 40).entries.map((entry) => entry.sourceId)
      assert.deepEqual(prefix, [1358280, 1358300, 1358310])
      assert.deepEqual(pack.lookup('てれび', 40).entries[0].senses[0].glosses, ['television', 'TV'])
      const raw = pack.lookup('き', 40).entries[0]
      assert.deepEqual(raw.readings[0].onlyFor, ['生'])
      assert.deepEqual(raw.senses[1].onlyFor, ['き'])
      assert.deepEqual(raw.senses[1].misc, [
        { code: 'uk', label: 'word usually written using kana alone' }
      ])
      assert.deepEqual(pack.lookup('ない', 40), { entries: [], more: false })
      const limited = pack.lookup('たべ', 2)
      assert.equal(limited.entries.length, 2)
      assert.equal(limited.more, true)
    } finally {
      pack.close()
    }

    // A damaged source fails and leaves no half-built file behind.
    const broken = path.join(directory, 'broken.gz')
    const bytes = gzipSync(jmdictXml())
    await writeFile(broken, bytes.subarray(0, bytes.length - 20))
    await assert.rejects(
      buildPackFile(broken, path.join(directory, 'b.sqlite'), { sourceDigest: 'b'.repeat(64) })
    )
    assert.ok(!(await readdir(directory)).includes('b.sqlite'))
    await writeFile(broken, gzipSync('<html>not jmdict</html>'))
    await assert.rejects(
      buildPackFile(broken, path.join(directory, 'b.sqlite'), { sourceDigest: 'b'.repeat(64) })
    )
    assert.throws(() => openPackFile(source), 'a non-pack file is refused')
  }))

test('task records: one running task per kind, checked updates, and unfinished tasks listed', () =>
  withTemp(async (directory) => {
    const engine = await openEngine({
      file: path.join(directory, 'library.sqlite'),
      deviceId: randomUUID(),
      backupDirectory: path.join(directory, 'backups')
    })
    const tasks = createTaskOperations({
      store: createTaskStore(engine),
      newId: randomUUID,
      now: () => new Date()
    })
    try {
      const first = tasks.begin('language-pack.install', { pack: 'jmdict' }, 'download')
      assert.ok(first.kind === 'started')
      const again = tasks.begin('language-pack.install', {}, 'download')
      assert.equal(again.kind === 'existing' && again.task.id, first.task.id)
      assert.deepEqual(tasks.advance(first.task.id, 'build', { sourceDigest: 'x' }), {
        kind: 'updated'
      })
      assert.deepEqual(
        tasks.unfinished().map((t) => [t.stage, t.checkpoint]),
        [['build', { sourceDigest: 'x' }]]
      )
      for (const bad of [
        tasks.begin('Bad Kind', {}, 'download'),
        tasks.begin('ok', {}, 'Bad Stage'),
        tasks.begin('ok', 'x'.repeat(20_000), 'download'),
        tasks.advance(first.task.id, 'build', 'x'.repeat(20_000)),
        tasks.finish(first.task.id, 'maybe', null),
        tasks.finish(first.task.id, 'failed', 'Not A Code')
      ])
        assert.equal(bad.kind, 'rejected')
      assert.deepEqual(tasks.finish(first.task.id, 'failed', 'network'), { kind: 'finished' })
      assert.equal(tasks.finish(first.task.id, 'succeeded', null).kind, 'rejected', 'finished once')
      assert.deepEqual(tasks.unfinished(), [])
      assert.equal(tasks.begin('language-pack.install', {}, 'download').kind, 'started')
    } finally {
      engine.close()
    }
  }))

// The install service with a real database thread and a fake download.
async function world(directory: string) {
  const engine = await openEngine({
    file: path.join(directory, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, 'backups')
  })
  const { port1, port2 } = new MessageChannel()
  serveDatabase(port2 as unknown as ServerPort, engine)
  const client = connectDatabase(port1, engine.status, once(port1, 'close'))
  let body: Uint8Array = gzipSync(jmdictXml())
  let fail: 'network' | 'status' | null = null
  let fetches = 0
  const packDir = path.join(directory, 'packs', 'jmdict')
  const service = (database: Promise<typeof client | null> = Promise.resolve(client)) =>
    createLanguagePackService({
      directory: packDir,
      database,
      fetch: async () => {
        fetches++
        if (fail === 'network') throw new Error('offline')
        if (fail === 'status') return new Response('nope', { status: 503 })
        return new Response(body, { headers: { 'content-length': String(body.length) } })
      },
      build: (input, onProgress) =>
        buildPackFile(input.source, input.output, { sourceDigest: input.sourceDigest }, onProgress),
      maxDownload: 1024 * 1024
    })
  return {
    client,
    packDir,
    service,
    setBody: (value: Uint8Array) => (body = value),
    setFail: (value: typeof fail) => (fail = value),
    fetches: () => fetches
  }
}

test('installing downloads, converts and switches over; failures leave the old pack in use', () =>
  withTemp(async (directory) => {
    const w = await world(directory)
    const service = w.service()
    try {
      assert.deepEqual(await service.lookup('たべる'), { ok: false, code: 'not_installed' })
      let status = await service.install()
      assert.equal(status.task?.state, 'running')
      await service.settled()
      status = await service.status()
      assert.equal(status.task?.state, 'succeeded')
      assert.equal(status.pack?.entries, 5)
      assert.equal(status.pack?.created, '2026-11-13')
      assert.equal(
        status.pack?.sourceDigest,
        createHash('sha256').update(gzipSync(jmdictXml())).digest('hex')
      )
      const found = await service.lookup('タベル')
      assert.equal(found.ok && found.entries[0].sourceId, 1358280)
      assert.deepEqual(await service.lookup(''), { ok: false, code: 'invalid_query' })

      // Same file again: nothing is rebuilt.
      await service.install()
      await service.settled()
      assert.equal((await service.status()).task?.unchanged, true)

      // Failures: offline, server error, too large, not gzip, not JMdict.
      const cases: [() => void, string][] = [
        [() => w.setFail('network'), 'network'],
        [() => w.setFail('status'), 'network'],
        [() => (w.setFail(null), w.setBody(new Uint8Array(2 * 1024 * 1024))), 'too_large'],
        [() => w.setBody(new TextEncoder().encode('plain text')), 'invalid_source'],
        [() => w.setBody(gzipSync('<html/>')), 'invalid_source']
      ]
      for (const [arrange, code] of cases) {
        arrange()
        await service.install()
        await service.settled()
        const failed = await service.status()
        assert.equal(failed.task?.state, 'failed', code)
        assert.equal(failed.task?.error, code)
        // The installed pack keeps working.
        assert.equal(failed.pack?.entries, 5)
        assert.equal((await service.lookup('たべる')).ok, true)
      }
      const leftovers = (await readdir(w.packDir)).filter((name) => /\.(part|building)$/.test(name))
      assert.deepEqual(leftovers, [])

      // A newer source replaces the old pack; the old files are removed.
      w.setBody(gzipSync(jmdictXml(ENTRIES.replace('television', 'telly'))))
      await service.install()
      await service.settled()
      const replaced = await service.lookup('てれび')
      assert.deepEqual(replaced.ok && replaced.entries[0].senses[0].glosses, ['telly', 'TV'])
      const files = await readdir(w.packDir)
      assert.equal(files.filter((name) => name.endsWith('.sqlite')).length, 1)
      assert.equal((await readdir(path.join(w.packDir, 'source'))).length, 1)

      // Without the local database nothing can be installed (no task record).
      const noDatabase = w.service(Promise.resolve(null))
      assert.equal((await noDatabase.status()).canInstall, false)
      assert.equal((await noDatabase.install()).task, null)
      noDatabase.close()
    } finally {
      service.close()
      await w.client.close()
    }
  }))

test('an install interrupted after the download continues at start-up without downloading again', () =>
  withTemp(async (directory) => {
    const w = await world(directory)
    try {
      // A previous run downloaded the file, recorded the checkpoint, then the app quit.
      const gz = gzipSync(jmdictXml())
      const digest = createHash('sha256').update(gz).digest('hex')
      await mkdir(path.join(w.packDir, 'source'), { recursive: true })
      await writeFile(path.join(w.packDir, 'source', `${digest}.gz`), gz)
      await writeFile(
        path.join(w.packDir, `jmdict-${digest.slice(0, 12)}-c1.sqlite.building`),
        'half'
      )
      const begun = await w.client.call('tasks.begin', {
        kind: TASK_KIND,
        input: { pack: 'jmdict' },
        stage: 'download'
      })
      assert.ok(begun.kind === 'started')
      await w.client.call('tasks.advance', {
        id: begun.task.id,
        stage: 'build',
        checkpoint: { sourceDigest: digest }
      })
      const service = w.service()
      try {
        await service.resume()
        assert.equal((await service.status()).task?.stage, 'build')
        await service.settled()
        const status = await service.status()
        assert.equal(status.task?.state, 'succeeded')
        assert.equal(status.pack?.entries, 5)
        assert.equal(w.fetches(), 0, 'the finished download was not repeated')
        assert.deepEqual(await w.client.call('tasks.unfinished', null), [])
        assert.ok(!(await readdir(w.packDir)).some((name) => name.endsWith('.building')))
      } finally {
        service.close()
      }

      // An interruption during the download starts the download again.
      await w.client.call('tasks.begin', { kind: TASK_KIND, input: {}, stage: 'download' })
      await writeFile(path.join(w.packDir, 'stale.part'), 'partial')
      const again = w.service()
      try {
        await again.resume()
        await again.settled()
        assert.equal(w.fetches(), 1)
        assert.equal((await again.status()).task?.unchanged, true)
        assert.ok(!(await readdir(w.packDir)).includes('stale.part'))
      } finally {
        again.close()
      }
    } finally {
      await w.client.close()
    }
  }))

test('L2 rebuilds a legacy index from its cached source without downloading and retains a source-less legacy pack', () =>
  withTemp(async (directory) => {
    const w = await world(directory)
    const first = w.service()
    try {
      await first.install()
      await first.settled()
      first.close()
      const manifestFile = path.join(w.packDir, 'active.json')
      async function legacy() {
        const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
        const db = new DatabaseSync(path.join(w.packDir, manifest.file))
        db.exec(
          "DROP TABLE glosses; PRAGMA user_version = 1; UPDATE meta SET value = '1' WHERE key = 'converter'"
        )
        db.close()
        const oldName = manifest.file.replace('-c2.sqlite', '-c1.sqlite')
        await rename(path.join(w.packDir, manifest.file), path.join(w.packDir, oldName))
        await writeFile(manifestFile, JSON.stringify({ ...manifest, file: oldName, converter: 1 }))
        return manifest.sourceDigest as string
      }
      await legacy()
      w.setFail('network')
      const resumed = w.service()
      try {
        assert.equal((await resumed.lookup('たべる')).ok, true)
        await resumed.resume()
        await resumed.settled()
        const result = await resumed.lookup('eat')
        assert.ok(result.ok && result.entries.some((entry) => entry.sourceId === 1358280))
        assert.equal(w.fetches(), 1)
        assert.equal(JSON.parse(await readFile(manifestFile, 'utf8')).converter, 2)
      } finally {
        resumed.close()
      }
      const digest = await legacy()
      await rm(path.join(w.packDir, 'source', digest + '.gz'))
      const withoutSource = w.service()
      try {
        await withoutSource.resume()
        await withoutSource.settled()
        const result = await withoutSource.lookup('たべる')
        assert.ok(result.ok && result.entries.length > 0 && result.englishIndexAvailable === false)
        assert.equal(w.fetches(), 1)
      } finally {
        withoutSource.close()
      }
    } finally {
      first.close()
      await w.client.close()
    }
  }))
