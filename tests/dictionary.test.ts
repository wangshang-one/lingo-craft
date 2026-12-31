import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { MDX } from 'js-mdict'
import { makeDictionary, resourceEntries, textEntries } from './mdict-fixtures.mjs'
import {
  STORED,
  dictionariesIn,
  endable,
  quietly,
  storedIn,
  type Moments
} from './dictionary-support'
import { sharedFolder } from './shared-folder'
import {
  companionNames,
  parseFiles,
  parseHeader,
  planSegments,
  redirectTarget,
  resourceKey
} from '../src/main/modules/dictionary'
import { openMdictFile } from '../src/main/dictionaries/mdict-file'
import { handle } from '../src/main/dictionaries/worker'
import type { DictionaryRequest, DictionaryWorker } from '../src/main/dictionaries/worker-client'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import { createDictionaryApi } from '../src/main/dictionaries/api'
import { openEngine } from '../src/main/database/connection'
import { connectDatabase } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'
import type { LibrarySnapshot } from '../src/shared/contracts/library'

// Imported MDict dictionaries (0085). Plain Node with generated MDX/MDD files.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-dict-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const japanese = [
  {
    key: '食べる',
    body: '<div class="jc"><b>たべる</b> 吃；生活。<a href="entry://食べ物">食べ物</a></div>'
  },
  { key: '食べ物', body: '<div class="jc">食物。</div>' },
  { key: 'カキ', body: '<p>柿。</p>' }
]

test('the file header is checked before the parser sees the file', () => {
  const mdx = makeDictionary(textEntries).bytes
  const header = parseHeader(mdx)
  assert.ok(header.ok)
  assert.equal(header.ok && header.header.kind, 'mdx')
  assert.equal(header.ok && header.header.caseSensitive, true)
  const mdd = parseHeader(makeDictionary(resourceEntries, { resource: true }).bytes)
  assert.equal(mdd.ok && mdd.header.kind, 'mdd')
  const broken = Buffer.from(mdx)
  broken[20] ^= 0xff
  assert.deepEqual(parseHeader(broken), { ok: false, problem: 'checksum' })
  assert.deepEqual(parseHeader(mdx.subarray(0, 12)), { ok: false, problem: 'too_short' })
  assert.deepEqual(parseHeader(makeDictionary(textEntries, { encrypted: '1' }).bytes), {
    ok: false,
    problem: 'protected'
  })
  assert.equal(parseHeader(makeDictionary(textEntries, { encrypted: '2' }).bytes).ok, true)
  assert.deepEqual(parseHeader(Buffer.from('%PDF-1.4 not a dictionary at all')).ok, false)
})

test('records are split at block boundaries; paths and redirects are checked', () => {
  const blocks = [
    { start: 0, size: 10 },
    { start: 10, size: 10 },
    { start: 20, size: 5 }
  ]
  assert.deepEqual(planSegments(2, 8, blocks), [{ block: 0, start: 2, end: 8 }])
  assert.deepEqual(planSegments(8, 22, blocks), [
    { block: 0, start: 8, end: 10 },
    { block: 1, start: 10, end: 20 },
    { block: 2, start: 20, end: 22 }
  ])
  assert.deepEqual(planSegments(5, 5, blocks), [])
  assert.equal(planSegments(20, 30, blocks), null, 'beyond the last block')
  assert.equal(planSegments(-1, 3, blocks), null)
  assert.equal(redirectTarget('@@@LINK=apple\r\n\0'), 'apple')
  assert.equal(redirectTarget('<p>@@@LINK=x</p>'), null)
  assert.equal(resourceKey('images/petal.png'), '\\images\\petal.png')
  assert.equal(resourceKey('%E5%9B%BE/a.png'), '\\图\\a.png')
  for (const bad of ['../secret', 'a/../../b', '', 'c:/x', 'a//b', '%zz'])
    assert.equal(resourceKey(bad), null, bad)
})

test('the wrapper reads records that cross blocks in full, which js-mdict alone cuts short', () =>
  withTemp(async (directory) => {
    const file = path.join(directory, 'split.mdx')
    await writeFile(
      file,
      makeDictionary(
        [
          { key: 'apple', body: '<p>A record that crosses a block boundary.</p>' },
          { key: 'bank', body: '<p>bank</p>' }
        ],
        { splitRecordAt: 12, recordBlockSize: 1 }
      ).bytes
    )
    const raw = new MDX(file)
    assert.equal(raw.lookup('apple').definition, '<p>A record ', 'the known upstream truncation')
    raw.close()
    const dictionary = openMdictFile(file)
    try {
      assert.deepEqual(dictionary.lookup('apple', 5), [
        { key: 'apple', html: '<p>A record that crosses a block boundary.</p>' }
      ])
    } finally {
      dictionary.close()
    }
  }))

test('keys follow the dictionary settings and fold kana; duplicates and redirects work', () =>
  withTemp(async (directory) => {
    const exact = path.join(directory, 'exact.mdx')
    await writeFile(exact, makeDictionary(textEntries).bytes)
    const loose = path.join(directory, 'loose.mdx')
    await writeFile(
      loose,
      makeDictionary(
        [
          ...japanese,
          { key: 'apple-pie', body: '<p>pie</p>' },
          { key: 'Pear', body: '<p>pear</p>' }
        ],
        { caseSensitive: 'No', stripKey: 'Yes' }
      ).bytes
    )
    const a = openMdictFile(exact)
    const b = openMdictFile(loose)
    try {
      assert.equal(a.lookup('bank', 5).length, 2, 'both entries with the same key')
      assert.deepEqual(
        a.lookup('redirect', 5).map((entry) => entry.key),
        ['apple']
      )
      assert.deepEqual(a.lookup('Apple', 5), [], 'this dictionary is case sensitive')
      assert.match(a.lookup('語', 5)[0].html, /<script>neverRun\(\)<\/script>/, 'kept as written')
      assert.deepEqual(
        b.lookup('PEAR', 5).map((entry) => entry.key),
        ['Pear']
      )
      assert.deepEqual(
        b.lookup('applepie', 5).map((entry) => entry.key),
        ['apple-pie']
      )
      assert.deepEqual(
        b.lookup('かき', 5).map((entry) => entry.key),
        ['カキ']
      )
      assert.deepEqual(
        b.lookup('食べる', 5).map((entry) => entry.key),
        ['食べる']
      )
      assert.equal(b.lookup('ない', 5).length, 0)
    } finally {
      a.close()
      b.close()
    }
    // Resources, including one stored across two blocks.
    const mdd = path.join(directory, 'res.mdd')
    const big = Buffer.alloc(300, 7)
    await writeFile(
      mdd,
      makeDictionary([...resourceEntries, { key: '\\big.png', body: big }], {
        resource: true,
        recordBlockSize: 1,
        splitRecordAt: 10
      }).bytes
    )
    const resources = openMdictFile(mdd)
    try {
      assert.deepEqual(
        resources.resource('IMAGES/petal.png'),
        new Uint8Array(resourceEntries[0].body as Buffer)
      )
      assert.deepEqual(resources.resource('big.png'), new Uint8Array(big))
      assert.equal(resources.resource('../style.css'), null)
      assert.equal(resources.resource('missing.png'), null)
    } finally {
      resources.close()
    }
  }))

test('a dictionary package names exactly one MDX; companions are offered, not assumed', () => {
  const digest = 'a'.repeat(64)
  assert.ok(parseFiles([{ role: 'mdx', digest, size: 1, name: '日汉.mdx' }]))
  for (const bad of [
    [],
    [{ role: 'mdd', digest, size: 1, name: 'x.mdd' }],
    [{ role: 'mdx', digest, size: 1, name: '../x.mdx' }],
    [{ role: 'mdx', digest, size: 1, name: 'x.mdd' }],
    [{ role: 'mdx', digest: 'zz', size: 1, name: 'x.mdx' }],
    [
      { role: 'mdx', digest, size: 1, name: 'x.mdx' },
      { role: 'mdx', digest, size: 1, name: 'y.mdx' }
    ]
  ])
    assert.equal(parseFiles(bad), null, JSON.stringify(bad))
  assert.deepEqual(
    companionNames('日汉.mdx', [
      '日汉.mdd',
      '日汉.1.mdd',
      '日汉.2.MDD',
      'other.mdd',
      'style.css',
      'notes.txt',
      '日汉.mdx'
    ]),
    ['style.css', '日汉.1.mdd', '日汉.2.MDD', '日汉.mdd'].sort((a, b) => a.localeCompare(b))
  )
})

// The service with a real database thread; the dictionary thread's handling runs in-process.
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

async function computer(directory: string, name: string, root: string, join?: string) {
  const engine = await openEngine({
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: join
  })
  const { port1, port2 } = new MessageChannel()
  serveDatabase(port2 as unknown as ServerPort, engine)
  const client = connectDatabase(port1, engine.status, once(port1, 'close'))
  let picked: string | null = null
  const snapshot = {
    name: 'source',
    root,
    files: [],
    warnings: [],
    truncated: false
  } as LibrarySnapshot
  const moments: Moments = {}
  // One start of the program.
  function start() {
    const { end, ...stands } = endable(
      client,
      async () => ({ ok: true, library: snapshot }),
      moments
    )
    const library = createDictionaryLibrary({
      ...stands,
      worker: inProcessWorker(),
      pickMdx: async () => picked
    })
    return { library, end }
  }
  const self = {
    ...start(),
    engine,
    client,
    moments,
    pick: (file: string | null) => (picked = file),
    // The program ends where it stands, and comes again.
    async restart() {
      self.end()
      await self.library.close()
      for (const moment of ['before', 'after', 'asked'] as const) delete moments[moment]
      Object.assign(self, start())
    },
    files: () => storedIn(root, engine.status.libraryId)
  }
  return self
}

test('importing copies the chosen files into the source folder by digest and registers them', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, '网盘', '日语资料')
    const downloads = path.join(directory, 'Downloads')
    await mkdir(source, { recursive: true })
    await mkdir(downloads, { recursive: true })
    const mdxBytes = makeDictionary(japanese, { caseSensitive: 'No' }).bytes
    await writeFile(path.join(downloads, '日汉.mdx'), mdxBytes)
    await writeFile(
      path.join(downloads, '日汉.mdd'),
      makeDictionary(resourceEntries, { resource: true }).bytes
    )
    await writeFile(path.join(downloads, '日汉.1.mdd'), 'not a real mdd')
    await writeFile(path.join(downloads, 'jc.css'), '.jc { color: rgb(1, 2, 3); }')
    await writeFile(path.join(downloads, 'other.mdx'), 'unrelated')
    const a = await computer(directory, 'A', source)
    try {
      a.pick(null)
      assert.deepEqual(await a.library.proposeImport(), { ok: false, code: 'cancelled' })
      a.pick(path.join(downloads, 'other.mdx'))
      assert.equal((await a.library.proposeImport()).ok, false)
      a.pick(path.join(downloads, '日汉.mdx'))
      const proposal = await a.library.proposeImport()
      assert.ok(proposal.ok)
      assert.equal(proposal.entries, 3)
      assert.deepEqual(
        proposal.companions.map((item) => [item.name, item.role, item.usable]),
        [
          ['jc.css', 'css', true],
          ['日汉.1.mdd', 'mdd', false],
          ['日汉.mdd', 'mdd', true]
        ]
      )
      assert.ok(!JSON.stringify(proposal).includes(downloads), 'no paths reach the page')
      // Only offered, usable files can be included.
      assert.deepEqual(await a.library.confirmImport(proposal.token, ['日汉.1.mdd']), {
        ok: false,
        code: 'expired'
      })
      a.pick(path.join(downloads, '日汉.mdx'))
      const again = await a.library.proposeImport()
      assert.ok(again.ok)
      const imported = await a.library.confirmImport(again.token, ['jc.css', '日汉.mdd'])
      assert.ok(imported.ok)
      assert.deepEqual(await a.library.confirmImport(again.token, []), {
        ok: false,
        code: 'expired'
      })

      const stored = await a.files()
      const digest = createHash('sha256').update(mdxBytes).digest('hex')
      assert.equal(stored.length, 3)
      assert.ok(stored.includes(`${imported.id}/${digest}.mdx`))
      assert.ok(
        stored.every((file) => {
          const [id, name, ...more] = file.split('/')
          return id === imported.id && STORED.test(name) && !more.length
        }),
        'no leftovers'
      )
      assert.equal(
        (await readFile(path.join(downloads, '日汉.mdx'))).length,
        mdxBytes.length,
        'original stays'
      )
      const list = await a.library.imported()
      assert.ok(list.ok)
      assert.deepEqual(
        list.dictionaries.map((item) => [
          item.title,
          item.available,
          item.files.map((f) => f.name)
        ]),
        [['Lingo Craft synthetic fixture', true, ['日汉.mdx', 'jc.css', '日汉.mdd']]]
      )

      // The same main file again is recognized.
      a.pick(path.join(downloads, '日汉.mdx'))
      const third = await a.library.proposeImport()
      assert.ok(third.ok)
      assert.deepEqual(await a.library.confirmImport(third.token, []), {
        ok: false,
        code: 'duplicate'
      })

      // Lookup through the page entry point: たべる finds the entry keyed 食べる via
      // the base pack's written form.
      const api = createDictionaryApi(
        {
          status: async () => ({ canInstall: true, pack: null, task: null }),
          install: async () => ({ canInstall: true, pack: null, task: null }),
          lookup: async () => ({
            ok: true,
            query: 'たべる',
            more: false,
            entries: [
              {
                sourceId: 1,
                common: true,
                writings: [{ text: '食べる', common: true, info: [] }],
                readings: [{ text: 'たべる', common: true, info: [], onlyFor: [], noKanji: false }],
                senses: []
              }
            ]
          })
        },
        a.library
      )
      const found = await api.lookup('たべる')
      assert.ok(found.ok)
      assert.equal(found.dictionaries.length, 1)
      assert.deepEqual(
        found.dictionaries[0].entries.map((entry) => entry.key),
        ['食べる']
      )
      assert.deepEqual(found.dictionaries[0].styles, ['jc.css'])

      // Its own CSS and MDD resources are served; nothing else is.
      const id = imported.id
      const css = await a.library.serve(new Request(`lingo-asset://dict/${id}/jc.css`))
      assert.equal(css.status, 200)
      assert.equal(css.headers.get('content-type'), 'text/css')
      assert.match(await css.text(), /rgb\(1, 2, 3\)/)
      const image = await a.library.serve(new Request(`lingo-asset://dict/${id}/images/petal.png`))
      assert.equal(image.status, 200)
      assert.match(image.headers.get('content-security-policy') ?? '', /default-src 'none'/)
      assert.deepEqual(
        new Uint8Array(await image.arrayBuffer()),
        new Uint8Array(resourceEntries[0].body as Buffer)
      )
      for (const url of [
        `lingo-asset://dict/${id}/../../library.sqlite`,
        `lingo-asset://dict/${id}/style.js`,
        `lingo-asset://dict/${randomUUID()}/jc.css`,
        `lingo-asset://dict/${id}/missing.png`,
        `lingo-asset://dict/${id}/`
      ])
        assert.ok((await a.library.serve(new Request(url))).status >= 400, url)
    } finally {
      await a.library.close()
      await a.client.close()
    }
  }))

test('an import left unfinished is redone at start-up; the record syncs to another computer', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'shared-folder')
    const downloads = path.join(directory, 'Downloads')
    await mkdir(source, { recursive: true })
    await mkdir(downloads, { recursive: true })
    await writeFile(path.join(downloads, 'jc.mdx'), makeDictionary(japanese).bytes)
    const a = await computer(directory, 'A', source)
    const { pass } = sharedFolder(directory)
    try {
      // The app quit in the middle of the import: a copy lies there under a name of its own.
      const copies = async () =>
        (await a.files()).filter((file) => !STORED.test(path.posix.basename(file)))
      a.moments.asked = async () => {
        if ((await copies()).length) a.end()
      }
      a.pick(path.join(downloads, 'jc.mdx'))
      const proposal = await a.library.proposeImport()
      assert.ok(proposal.ok)
      assert.equal((await quietly(() => a.library.confirmImport(proposal.token, []))).ok, false)
      assert.equal((await a.files()).length, 1)
      assert.equal((await copies()).length, 1, 'it was asked whose the folder is before the name')
      const [folder] = await readdir(dictionariesIn(source, a.engine.status.libraryId))
      await a.restart()
      await a.library.resume()
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
      const list = await a.library.imported()
      assert.ok(list.ok && list.dictionaries.length === 1 && list.dictionaries[0].available)
      const { id } = list.dictionaries[0]
      assert.equal(id, folder, 'it has kept its id')
      const digest = createHash('sha256').update(makeDictionary(japanese).bytes).digest('hex')
      assert.deepEqual(await a.files(), [`${id}/${digest}.mdx`], 'the half copy is gone')

      // Computer B uses the same cloud folder: the record arrives by sync and the
      // files are already there.
      await pass(a.engine)
      const b = await computer(directory, 'B', source, a.engine.status.libraryId)
      try {
        await pass(b.engine)
        const onB = await b.library.imported()
        assert.ok(onB.ok)
        assert.deepEqual(
          onB.dictionaries.map((item) => [item.title, item.available]),
          [['Lingo Craft synthetic fixture', true]]
        )
        // Before the cloud drive delivered the files it would show as not here.
        const elsewhere = await computer(
          directory,
          'C',
          path.join(directory, 'empty'),
          a.engine.status.libraryId
        )
        try {
          await pass(elsewhere.engine)
          const onC = await elsewhere.library.imported()
          assert.deepEqual(onC.ok && onC.dictionaries.map((item) => item.available), [false])
          const api = await elsewhere.library.lookup(['食べる'])
          assert.deepEqual(api, [], 'missing files are not read')
        } finally {
          await elsewhere.library.close()
          await elsewhere.client.close()
        }
      } finally {
        await b.library.close()
        await b.client.close()
      }
    } finally {
      await a.library.close()
      await a.client.close()
    }
  }))
