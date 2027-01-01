import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import fsPromises, {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeDictionary } from './mdict-fixtures.mjs'
import {
  STORED,
  dictionariesIn,
  endable,
  quietly,
  storedIn,
  type Moments
} from './dictionary-support'
import { latest, lineText, printOf, put, readPart, treeOf } from './folder-support'
import { Program, ownOf, query, say } from './folder-app-support'
import { threadHere } from './folder-app-dictionaries'
import { createDictionaryLibrary, PURGE_TASK_KIND } from '../src/main/dictionaries/service'
import { currentDatabaseFormat } from '../src/main/database'
import { openEngine, type DatabaseEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { MAX_DICTIONARIES, POSITION_STEP } from '../src/main/use-cases/dictionaries'
import { connectDatabase } from '../src/main/database'
import { serveDatabase, type ServerPort } from '../src/main/database/worker'
import type { LibrarySnapshot } from '../src/shared/contracts/library'

// D2 step 1 (0108): naming, enabling, ordering, the recycle bin and permanent
// deletion of imported dictionaries. Plain Node, generated MDX files.

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-d2-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const digestOf = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const mdx = (word: string) =>
  makeDictionary([{ key: word, body: `<p class="d">${word} の説明</p>` }]).bytes

async function computer(directory: string, name: string, root: string) {
  const engine = await openEngine({
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups')
  })
  const { port1, port2 } = new MessageChannel()
  serveDatabase(port2 as unknown as ServerPort, engine)
  const client = connectDatabase(port1, engine.status, once(port1, 'close'))
  let picked: string | null = null
  const snapshot = { name: 'source', root, files: [], warnings: [], truncated: false }
  const moments: Moments = {}
  // One start of the program.
  function start() {
    const worker = threadHere()
    const { end, ...stands } = endable(
      client,
      async () => ({ ok: true, library: snapshot as LibrarySnapshot }),
      moments
    )
    const library = createDictionaryLibrary({ ...stands, worker, pickMdx: async () => picked })
    return { worker, library, end }
  }
  // Picks `file` and imports it with the named same-folder companions.
  async function importFile(file: string, include: string[] = []) {
    picked = file
    const proposal = await self.library.proposeImport()
    if (!proposal.ok) return proposal
    return self.library.confirmImport(proposal.token, include)
  }
  const close = async () => {
    await self.library.close()
    await client.close()
  }
  const self = {
    ...start(),
    engine,
    client,
    moments,
    importFile,
    close,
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

// Everything D2 keeps in the library, for "this did not write" checks.
const snapshot = (engine: DatabaseEngine) =>
  engine.transaction((db) =>
    ['dictionaries', 'dictionary_styles', 'dictionary_style_versions', 'tasks'].map((table) =>
      db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
    )
  )

const rows = (engine: DatabaseEngine) =>
  engine.transaction((db) =>
    db
      .prepare('SELECT * FROM dictionaries ORDER BY id')
      .all()
      .map((row) => ({ ...row }))
  )

test('D2 upgrades a format-15 library: dictionaries keep import order; old writers are refused', () =>
  withTemp(async (directory) => {
    const file = path.join(directory, 'library.sqlite')
    const backupDirectory = path.join(directory, 'backups')
    const deviceId = randomUUID()
    const old = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 15)
    })
    const insert = (id: string, createdAt: string) =>
      old.transaction((db) =>
        db
          .prepare(
            `INSERT INTO dictionaries (id, title, files_json, created_at, server_seq, change_id,
             dirty, deleted, device_id, updated_at, format_version)
             VALUES (?, ?, ?, ?, 4, ?, 0, 0, ?, ?, 1)`
          )
          .run(id, id, '[]', createdAt, randomUUID(), deviceId, createdAt)
      )
    try {
      // IDs in the opposite order to import time.
      insert('b-second', '2026-11-02T00:00:00.000Z')
      insert('z-first', '2026-11-01T00:00:00.000Z')
    } finally {
      old.close()
    }
    const current = await openEngine({ file, backupDirectory, deviceId })
    try {
      assert.equal(current.status.formatVersion, currentDatabaseFormat)
      const upgraded = rows(current)
      assert.deepEqual(
        upgraded.map((row) => [row.id, row.position, row.enabled, row.trashed_at, row.dirty]),
        [
          ['b-second', 2 * POSITION_STEP, 1, null, 0],
          ['z-first', POSITION_STEP, 1, null, 0]
        ],
        'import order kept; not marked for sync'
      )
      current.transaction((db) => {
        db.prepare('SELECT * FROM dictionary_styles').all()
        db.prepare('SELECT * FROM dictionary_style_versions').all()
      })
    } finally {
      current.close()
    }
    assert.ok((await readdir(backupDirectory)).some((name) => name.includes('before-format-16')))
    await assert.rejects(
      openEngine({ file, backupDirectory, deviceId, migrations: migrations.slice(0, 15) }),
      /newer|Format/
    )
  }))

test('organizing: rename, enable, order and recycle bin; reads and no-op requests write nothing', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    const downloads = path.join(directory, 'Downloads')
    await mkdir(source, { recursive: true })
    await mkdir(downloads, { recursive: true })
    for (const word of ['甲', '乙', '丙'])
      await writeFile(path.join(downloads, `${word}.mdx`), mdx(word))
    await writeFile(path.join(downloads, 'look.css'), '.d { color: rgb(9, 9, 9) }')
    const a = await computer(directory, 'A', source)
    try {
      const ids: string[] = []
      for (const word of ['甲', '乙', '丙']) {
        const result = await a.importFile(
          path.join(downloads, `${word}.mdx`),
          word === '乙' ? ['look.css'] : []
        )
        assert.ok(result.ok, JSON.stringify(result))
        ids.push(result.id)
      }
      const [first, second, third] = ids
      const listed = async () => {
        const list = await a.library.imported()
        assert.ok(list.ok)
        return list.dictionaries.map((item) => [
          item.id,
          item.title,
          item.enabled,
          !!item.trashedAt
        ])
      }
      const looked = async (...words: string[]) =>
        (await a.library.lookup(words)).map((hit) => hit.id)
      const fixture = 'Lingo Craft synthetic fixture'
      assert.deepEqual(await listed(), [
        [first, fixture, true, false],
        [second, fixture, true, false],
        [third, fixture, true, false]
      ])

      // Reading never writes: list, lookup and resources leave every row as it was.
      const before = snapshot(a.engine)
      await a.library.imported()
      await a.library.lookup(['甲', '乙'])
      await a.library.serve(new Request(`lingo-asset://dict/${second}/look.css`))
      assert.deepEqual(snapshot(a.engine), before)

      // Rename; the same name again changes nothing; bad requests are refused.
      assert.deepEqual(await a.library.change({ kind: 'rename', id: second, title: ' 乙辞典 ' }), {
        ok: true
      })
      const renamed = rows(a.engine)
      assert.deepEqual(await a.library.change({ kind: 'rename', id: second, title: '乙辞典' }), {
        ok: true
      })
      assert.deepEqual(rows(a.engine), renamed, 'an unchanged name writes nothing')
      for (const bad of [
        { kind: 'rename', id: second, title: '   ' },
        { kind: 'rename', id: second, title: 'x'.repeat(201) },
        { kind: 'enable', id: second, enabled: 'yes' },
        { kind: 'move', id: second, direction: 'left' },
        { kind: 'drop', id: second },
        { kind: 'trash', id: '../x' }
      ])
        assert.deepEqual(await a.library.change(bad as never), {
          ok: false,
          code: 'invalid_request'
        })
      assert.deepEqual(await a.library.change({ kind: 'trash', id: randomUUID() }), {
        ok: false,
        code: 'not_found'
      })

      // Order: move the third up; the first cannot go further up.
      assert.deepEqual(await a.library.change({ kind: 'move', id: third, direction: 'up' }), {
        ok: true
      })
      assert.deepEqual(await a.library.change({ kind: 'move', id: first, direction: 'up' }), {
        ok: true
      })
      assert.deepEqual(
        (await listed()).map(([id]) => id),
        [first, third, second]
      )
      assert.deepEqual(
        await looked('乙', '丙', '甲'),
        [first, third, second],
        'lookup follows order'
      )

      // Equal positions (as sync can leave them) are numbered again, then swapped.
      // With all equal, import order applies: first, second, third.
      a.engine.transaction((db) => db.prepare('UPDATE dictionaries SET position = 7').run())
      assert.deepEqual(await a.library.change({ kind: 'move', id: first, direction: 'down' }), {
        ok: true
      })
      const positions = rows(a.engine).map((row) => Number(row.position))
      assert.equal(new Set(positions).size, 3, 'no ties left')
      assert.deepEqual(
        (await listed()).map(([id]) => id),
        [second, first, third]
      )

      // Disabled: not looked up, closed in the thread, still listed.
      await looked('甲')
      assert.ok(a.worker.isOpen(first))
      assert.deepEqual(await a.library.change({ kind: 'enable', id: first, enabled: false }), {
        ok: true
      })
      assert.ok(!a.worker.isOpen(first), 'closed in the dictionary thread')
      assert.deepEqual(await looked('甲'), [])

      // Recycle bin: not looked up, no resources, cannot be enabled or moved; restorable.
      assert.deepEqual(await a.library.change({ kind: 'trash', id: second }), { ok: true })
      assert.deepEqual(await looked('乙'), [])
      assert.equal(
        (await a.library.serve(new Request(`lingo-asset://dict/${second}/look.css`))).status,
        404
      )
      for (const blocked of [
        { kind: 'enable', id: second, enabled: true },
        { kind: 'move', id: second, direction: 'up' }
      ] as const)
        assert.deepEqual(await a.library.change(blocked), { ok: false, code: 'in_trash' })
      assert.ok((await listed()).find(([id]) => id === second)?.[3], 'listed as in the bin')
      assert.deepEqual(await a.library.change({ kind: 'restore', id: second }), { ok: true })
      assert.deepEqual(await looked('乙'), [second])
      assert.equal(
        (await a.library.serve(new Request(`lingo-asset://dict/${second}/look.css`))).status,
        200
      )
      // Every organizing change is marked for sync with the new format.
      assert.ok(
        rows(a.engine).every((row) => row.format_version === 2),
        'written rows use format 2'
      )
    } finally {
      await a.close()
    }
  }))

test('permanent deletion: only from the bin, keeps the files of others, continues after a restart', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    const downloads = path.join(directory, 'Downloads')
    await mkdir(source, { recursive: true })
    await mkdir(downloads, { recursive: true })
    const shared = '.d { color: rgb(1, 2, 3) }'
    await writeFile(path.join(downloads, '甲.mdx'), mdx('甲'))
    await writeFile(path.join(downloads, '乙.mdx'), mdx('乙'))
    await writeFile(path.join(downloads, 'shared.css'), shared)
    await writeFile(path.join(downloads, 'extra.css'), '.extra {}')
    const a = await computer(directory, 'A', source)
    const { files } = a
    try {
      const first = await a.importFile(path.join(downloads, '甲.mdx'), ['shared.css'])
      const second = await a.importFile(path.join(downloads, '乙.mdx'), ['shared.css'])
      assert.ok(first.ok && second.ok)
      const css = `${digestOf(shared)}.css`
      const ofSecond = [`${second.id}/${css}`, `${second.id}/${digestOf(mdx('乙'))}.mdx`].sort()
      assert.deepEqual(
        await files(),
        [`${first.id}/${css}`, `${first.id}/${digestOf(mdx('甲'))}.mdx`, ...ofSecond].sort(),
        'each has its own'
      )

      assert.deepEqual(await a.library.purge(first.id), { ok: false, code: 'not_in_trash' })
      assert.deepEqual(await a.library.purge('../x'), { ok: false, code: 'invalid_request' })
      assert.deepEqual(await a.library.change({ kind: 'trash', id: first.id }), { ok: true })
      await a.library.lookup(['甲'])
      assert.deepEqual(await a.library.purge(first.id), { ok: true, filesKept: 0 })
      assert.deepEqual(await files(), ofSecond)
      const list = await a.library.imported()
      assert.ok(list.ok)
      assert.deepEqual(
        list.dictionaries.map((item) => item.id),
        [second.id]
      )
      const tombstone = rows(a.engine).find((row) => row.id === first.id)!
      assert.deepEqual([tombstone.deleted, tombstone.dirty], [1, 1], 'deletion is synced')
      assert.deepEqual(await a.library.purge(first.id), { ok: false, code: 'not_found' })
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])

      // Importing the main file of a dictionary in the bin points there; a
      // companion this attempt copied is removed again, the existing ones stay.
      assert.deepEqual(await a.library.change({ kind: 'trash', id: second.id }), { ok: true })
      assert.deepEqual(await a.importFile(path.join(downloads, '乙.mdx'), ['extra.css']), {
        ok: false,
        code: 'in_trash'
      })
      assert.deepEqual(await files(), ofSecond, 'extra.css not left behind')

      // The app closed after the tombstone was written: the files go on restart.
      const record = (await a.client.call('dictionaries.list', null)).find(
        (item) => item.id === second.id
      )!
      await a.client.call('tasks.begin', {
        kind: PURGE_TASK_KIND,
        input: {
          id: second.id,
          files: record.files.map(({ digest, role }) => ({ digest, role }))
        },
        stage: 'remove'
      })
      assert.equal((await a.client.call('dictionaries.purge', { id: second.id })).kind, 'purged')
      await a.library.resume()
      assert.deepEqual(await files(), [])
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])

      // A permanently deleted dictionary can be imported again as a new one.
      const again = await a.importFile(path.join(downloads, '甲.mdx'))
      assert.ok(again.ok && again.id !== first.id)
      assert.deepEqual(await files(), [`${again.id}/${digestOf(mdx('甲'))}.mdx`])
    } finally {
      await a.close()
    }
  }))

test(`at most ${MAX_DICTIONARIES} dictionaries, recycle bin included`, () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    await mkdir(source, { recursive: true })
    await writeFile(path.join(directory, '甲.mdx'), mdx('甲'))
    const a = await computer(directory, 'A', source)
    try {
      const digest = (n: number) => n.toString(16).padStart(64, '0')
      for (let n = 0; n < MAX_DICTIONARIES; n++) {
        const result = await a.client.call('dictionaries.register', {
          title: `D${n}`,
          files: [{ role: 'mdx', digest: digest(n), size: 1, name: 'd.mdx' }]
        })
        assert.equal(result.kind, 'registered')
      }
      const extra = await a.client.call('dictionaries.register', {
        title: 'one more',
        files: [{ role: 'mdx', digest: digest(MAX_DICTIONARIES), size: 1, name: 'd.mdx' }]
      })
      assert.deepEqual(extra, { kind: 'rejected', reason: 'too_many' })
      assert.deepEqual(await a.importFile(path.join(directory, '甲.mdx')), {
        ok: false,
        code: 'too_many'
      })
    } finally {
      await a.close()
    }
  }))

test('organizing and permanent deletion reach the other computer; format-1 dictionaries take the defaults', () =>
  withTemp(async (directory) => {
    const { a, downloads, another, send } = await sharing(directory)
    const b = await another()
    try {
      const first = await imported(a, path.join(downloads, '甲.mdx'), [])
      const second = await imported(a, path.join(downloads, '乙.mdx'), [])
      await a.library.change({ kind: 'rename', id: first, title: '甲辞典' })
      await a.library.change({ kind: 'enable', id: first, enabled: false })
      await a.library.change({ kind: 'move', id: second, direction: 'up' })
      await send(a, b)
      const listed = async () => {
        const list = await b.library.imported()
        assert.ok(list.ok)
        return list.dictionaries.map((item) => [item.id, item.title, item.enabled])
      }
      assert.deepEqual(await listed(), [
        [second, 'Lingo Craft synthetic fixture', true],
        [first, '甲辞典', false]
      ])
      await deleted(a, first)
      await send(a, b)
      assert.deepEqual(await listed(), [[second, 'Lingo Craft synthetic fixture', true]])

      // A record written by the 0085 app (format 1) has no organization fields.
      const legacy = randomUUID()
      const line = lineText({
        library: a.client.status.libraryId,
        kind: 'dictionary',
        id: legacy,
        change: randomUUID(),
        time: b.program.clock.now().toISOString(),
        data: {
          title: '旧词典',
          files: JSON.stringify([
            { role: 'mdx', digest: digestOf('legacy'), size: 6, name: 'old.mdx' }
          ]),
          createdAt: '2026-11-13T00:00:00.000Z'
        }
      })
      const legacyJournal = `index/2026-12.${randomUUID()}.jsonl`
      a.journals.add(legacyJournal)
      await put(
        ownOf(a.root, a.client.status.libraryId, `dictionaries/${legacyJournal}`),
        `${line}\n`
      )
      await b.program.pass()
      const [found] = await query(
        b.client.status.file,
        'SELECT title, enabled, position, trashed_at FROM dictionaries WHERE id = ?',
        legacy
      )
      assert.deepEqual(found, { title: '旧词典', enabled: 1, position: 0, trashed_at: null })
    } finally {
      await a.close()
      await b.close()
    }
  }))

test('deletion after a restart, and files that cannot be removed are tried again (review fixes)', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    await mkdir(source, { recursive: true })
    for (const word of ['甲', '乙', '丙'])
      await writeFile(path.join(directory, `${word}.mdx`), mdx(word))
    const a = await computer(directory, 'A', source)
    const stored = dictionariesIn(source, a.engine.status.libraryId)
    const { files } = a
    const tasks = () =>
      a.engine.transaction((db) =>
        db
          .prepare(`SELECT state, error, checkpoint_json FROM tasks WHERE kind = ? ORDER BY rowid`)
          .all(PURGE_TASK_KIND)
          .map((row) => ({ ...row }))
      )
    try {
      const first = await a.importFile(path.join(directory, '甲.mdx'))
      const second = await a.importFile(path.join(directory, '乙.mdx'))
      const third = await a.importFile(path.join(directory, '丙.mdx'))
      assert.ok(first.ok && second.ok && third.ok)
      for (const id of [first.id, second.id, third.id])
        assert.deepEqual(await a.library.change({ kind: 'trash', id }), { ok: true })

      // Closed after the task was recorded, before the delete mark (one-folder-app.md,
      // decision 13): nothing goes on by itself, and the user can delete it again.
      const record = (await a.client.call('dictionaries.list', null)).find(
        (r) => r.id === first.id
      )!
      await a.client.call('tasks.begin', {
        kind: PURGE_TASK_KIND,
        input: { id: first.id, files: record.files.map(({ digest, role }) => ({ digest, role })) },
        stage: 'remove'
      })
      await a.library.resume()
      assert.equal(rows(a.engine).find((row) => row.id === first.id)?.deleted, 0)
      assert.ok((await files()).some((file) => file.startsWith(first.id)))
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
      assert.deepEqual(await a.library.purge(first.id), { ok: true, filesKept: 0 })
      assert.equal(rows(a.engine).find((row) => row.id === first.id)?.deleted, 1)
      assert.ok(!(await files()).some((file) => file.startsWith(first.id)))
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])

      // A file that cannot be removed now (a folder stands in its place) stays;
      // the dictionary is gone and the task waits for the next start.
      const blocked = path.join(stored, second.id, `${digestOf(mdx('乙'))}.mdx`)
      await rm(blocked)
      await mkdir(blocked)
      assert.deepEqual(await a.library.purge(second.id), { ok: true, filesKept: 1 })
      const waiting = tasks().at(-1)!
      assert.equal(waiting.state, 'running')
      assert.match(String(waiting.checkpoint_json), /"attempts":1/)
      // At the next start it can be removed.
      await rmdir(blocked)
      await writeFile(blocked, 'released')
      await a.library.resume()
      assert.ok(!(await files()).some((file) => file.startsWith(second.id)))
      assert.equal(tasks().at(-1)!.state, 'succeeded')

      // Held for good: tried a bounded number of times, then given up (the file stays).
      const held = path.join(stored, third.id, `${digestOf(mdx('丙'))}.mdx`)
      await rm(held)
      await mkdir(held)
      assert.deepEqual(await a.library.purge(third.id), { ok: true, filesKept: 1 })
      for (let start = 0; start < 6; start++) await a.library.resume()
      const gaveUp = tasks().at(-1)!
      assert.deepEqual([gaveUp.state, gaveUp.error], ['failed', 'files_left'])
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
    } finally {
      await a.close()
    }
  }))

test('a deletion still waiting gives way to a new one; dictionaries out of use are closed', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'source')
    await mkdir(source, { recursive: true })
    for (const word of ['甲', '乙', '丙'])
      await writeFile(path.join(directory, `${word}.mdx`), mdx(word))
    const a = await computer(directory, 'A', source)
    const stored = dictionariesIn(source, a.engine.status.libraryId)
    try {
      const first = await a.importFile(path.join(directory, '甲.mdx'))
      const second = await a.importFile(path.join(directory, '乙.mdx'))
      const third = await a.importFile(path.join(directory, '丙.mdx'))
      assert.ok(first.ok && second.ok && third.ok)
      await a.library.change({ kind: 'trash', id: first.id })
      await a.library.change({ kind: 'trash', id: second.id })
      const held = path.join(stored, first.id, `${digestOf(mdx('甲'))}.mdx`)
      await rm(held)
      await mkdir(held)
      assert.deepEqual(await a.library.purge(first.id), { ok: true, filesKept: 1 })
      assert.deepEqual(await a.library.purge(second.id), { ok: true, filesKept: 0 })
      assert.equal((await a.client.call('tasks.unfinished', null)).length, 0)

      // Opened only for a style preview, or turned off elsewhere: closed at the next lookup.
      await a.library.change({ kind: 'enable', id: third.id, enabled: false })
      assert.ok((await a.library.previewEntry(third.id, '')).ok)
      assert.ok(a.worker.isOpen(third.id), 'kept open while previewing')
      await a.library.lookup(['丙'])
      assert.ok(!a.worker.isOpen(third.id))
    } finally {
      await a.close()
    }
  }))

test('an import cut short and then failing removes the copies it had made', () =>
  withTemp(async (directory) => {
    const { a, downloads } = await sharing(directory)
    try {
      // The app closed after the first of two files; the originals in Downloads have since been
      // deleted, so the import now fails.
      const ends = async () => {
        if ((await a.files()).some((file) => STORED.test(path.posix.basename(file)))) a.end()
      }
      Object.assign(a.moments, { before: ends, asked: ends })
      const cut = await quietly(() => a.importFile(path.join(downloads, '甲.mdx'), ['same.css']))
      assert.equal(cut.ok, false)
      const copied = await a.files()
      assert.deepEqual(
        copied.map((file) => path.posix.basename(file)),
        [`${digestOf(mdx('甲'))}.mdx`],
        'the first file is copied, the second one not'
      )
      await rm(downloads, { recursive: true })
      await a.restart()
      await quietly(() => a.library.resume())
      assert.deepEqual(await a.files(), [])
      assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
      assert.deepEqual(await a.client.call('dictionaries.list', null), [])
    } finally {
      await a.close()
    }
  }))

// --- each dictionary has a folder of its own (0136, decision 13, F1) -----------------------------

const CSS = '.d { color: rgb(1, 2, 3) }'
// Two computers with one library in one folder: two programs of the tests, each with the real
// thread of its database and the real passes of the folder. The records of the one reach the other
// with `send`, its files at once: "no database can know it while the record of another computer
// is on its way".
interface DictionaryJournals {
  writers: { program: Program; journal: string }[]
  delivered: Set<string>
}

async function machine(
  directory: string,
  name: string,
  root: string,
  answer: 'start' | 'open',
  journals: DictionaryJournals
) {
  const program = new Program(directory, path.join(directory, name))
  let picked: string | null = null
  const moments: Moments = {}
  // One start of the service, as the main process makes it.
  function begin() {
    const worker = threadHere()
    const { end, ...stands } = endable(
      program.db,
      async () => {
        const mine = await program.app.mayWrite()
        const found = { name: 'source', root: mine!, files: [], warnings: [], truncated: false }
        return { ok: true, library: mine ? found : null }
      },
      moments
    )
    const library = createDictionaryLibrary({ ...stands, worker, pickMdx: async () => picked })
    return { worker, library, end, client: program.db }
  }
  async function importFile(file: string, include: readonly string[] = []) {
    picked = file
    const proposal = await self.library.proposeImport()
    if (!proposal.ok) return proposal
    return self.library.confirmImport(proposal.token, include)
  }
  try {
    await program.start()
    await program.choose(root, answer)
    const [{ computer }] = await query<{ computer: string }>(
      program.db.status.file,
      'SELECT computer FROM folder_state'
    )
    const month = program.clock.now().toISOString().slice(0, 7)
    journals.writers.push({ program, journal: `index/${month}.${computer}.jsonl` })
  } catch (error) {
    await program.clean()
    throw error
  }
  const self = {
    ...begin(),
    program,
    root,
    moments,
    importFile,
    async close() {
      try {
        await self.library.close()
        await program.close()
        await program.finish()
      } finally {
        await program.clean()
      }
    },
    // The program ends where it stands, and comes again. Nothing goes on before `resume`.
    async restart() {
      self.end()
      await self.library.close()
      for (const moment of ['before', 'after', 'asked'] as const) delete moments[moment]
      await program.restart()
      Object.assign(self, begin())
    },
    journals: journals.delivered,
    async files() {
      const files = await storedIn(root, self.client.status.libraryId)
      const dir = dictionariesIn(root, self.client.status.libraryId)
      const written = journals.writers.filter(({ program, journal }) => {
        const log = path.join(dir, journal)
        return program.board
          .events()
          .some(
            ({ what, when, file }) =>
              what === 'append' && when === 'after' && path.normalize(file) === log
          )
      })
      const expected = new Set([...written.map(({ journal }) => journal), ...journals.delivered])
      assert.deepEqual(
        files.filter((file) => file.startsWith('index/')),
        [...expected].sort(),
        'the index contains exactly the appended and delivered journals'
      )
      return files.filter((file) => !expected.has(file))
    }
  }
  return self
}
type Machine = Awaited<ReturnType<typeof machine>>
async function sharing(directory: string) {
  const source = path.join(directory, 'source')
  const downloads = path.join(directory, 'Downloads')
  await mkdir(source, { recursive: true })
  await mkdir(downloads, { recursive: true })
  for (const word of ['甲', '乙']) await writeFile(path.join(downloads, `${word}.mdx`), mdx(word))
  for (const [name, css] of [
    ['same.css', CSS],
    ['more.css', '.more {}'],
    ['other.css', '.other {}']
  ])
    await writeFile(path.join(downloads, name), css)
  const journals: DictionaryJournals = { writers: [], delivered: new Set() }
  const a = await machine(directory, 'A', source, 'start', journals)
  return {
    a,
    downloads,
    another: () => machine(directory, 'B', source, 'open', journals),
    async send(from: Machine, to: Machine) {
      await from.program.sent()
      // What the other one does next comes after this.
      const time = Math.max(from.program.board.time, to.program.board.time)
      for (const { program } of [from, to]) program.board.time = time
      await to.program.pass()
    },
    // Every file in the folder of the user, wherever it lies, by its name.
    async find(name: string) {
      const found = [...(await treeOf(source)).keys()].filter(
        (file) => path.posix.basename(file) === name
      )
      assert.equal(found.length, 1, `one file ${name}`)
      return path.join(source, found[0])
    }
  }
}
async function imported(at: Machine, file: string, include: string[]) {
  at.program.clock.tick()
  const result = await at.importFile(file, include)
  assert.ok(result.ok, JSON.stringify(result))
  return result.id
}
async function deleted(at: Machine, id: string) {
  at.program.clock.tick()
  assert.deepEqual(await at.library.change({ kind: 'trash', id }), { ok: true })
  at.program.clock.tick()
  assert.deepEqual(await at.library.purge(id), { ok: true, filesKept: 0 })
}
// The dictionary has all its files: it is available, its CSS is served and it looks words up.
async function works(at: Machine, id: string, word: string, css = CSS) {
  const list = await at.library.imported()
  assert.ok(list.ok)
  const found = list.dictionaries.find((item) => item.id === id)
  assert.ok(found, 'the dictionary is there')
  assert.equal(found.available, true, 'the dictionary has all its files')
  const looked = await at.library.lookup([word])
  assert.ok(
    looked.some((item) => item.id === id && item.entries.length === 1),
    'it looks words up'
  )
  const served = await at.library.serve(new Request(`lingo-asset://dict/${id}/same.css`))
  assert.equal(served.status, 200, 'its CSS is served')
  assert.equal(await served.text(), css)
}
// Exactly the files of these dictionaries, each in its own folder.
async function onlyThese(at: Machine, ids: readonly string[], root: string) {
  const records = await at.client.call('dictionaries.list', null)
  assert.deepEqual(records.map((record) => record.id).sort(), [...ids].sort(), 'the records')
  assert.deepEqual(
    await at.files(),
    records
      .flatMap(({ id, files }) => files.map(({ digest, role }) => `${id}/${digest}.${role}`))
      .sort(),
    'each dictionary has its files in a folder of its own, and nothing else is there'
  )
  const directory = dictionariesIn(root, at.client.status.libraryId)
  const folders = ids.length ? await readdir(directory) : []
  assert.deepEqual(folders.filter((name) => ids.includes(name)).sort(), [...ids].sort())
}

const HARMS: Record<
  string,
  (a: Machine, downloads: string, second: () => Promise<void>) => Promise<void>
> = {
  async 'a deletion for good'(a, downloads, second) {
    const id = await imported(a, path.join(downloads, '甲.mdx'), ['same.css'])
    await second()
    await deleted(a, id)
  },
  async 'a deletion for good that goes on at the start'(a, downloads, second) {
    const id = await imported(a, path.join(downloads, '甲.mdx'), ['same.css'])
    await second()
    assert.deepEqual(await a.library.change({ kind: 'trash', id }), { ok: true })
    // The program ends after the mark of the deletion, before the files.
    a.moments.after = (command) => command === 'dictionaries.purge' && a.end()
    await quietly(() => a.library.purge(id))
    await a.restart()
    await a.library.resume()
    assert.deepEqual(await a.client.call('tasks.unfinished', null), [], 'it has gone on')
  },
  async 'an import that fails'(a, downloads, second) {
    // Its files are copied, those of the second one come, and the database refuses the record.
    a.moments.before = async (command, input) => {
      if (command !== 'dictionaries.register') return
      delete a.moments.before
      await second()
      return { ...(input as object), files: [] }
    }
    const result = await quietly(() => a.importFile(path.join(downloads, '甲.mdx'), ['same.css']))
    assert.equal(result.ok, false)
  }
}
const SECOND = { 'two dictionaries with the same CSS': '乙', 'the same dictionary twice': '甲' }
for (const [what, harm, both, word] of Object.entries(HARMS).flatMap(([what, harm]) =>
  Object.entries(SECOND).map(([both, word]) => [what, harm, both, word] as const)
))
  test(`T1 ${both}, the record of the second not here yet: ${what} leaves its files`, () =>
    withTemp(async (directory) => {
      const { a, downloads, another, send } = await sharing(directory)
      const b = await another()
      try {
        let id = ''
        await harm(a, downloads, async () => {
          id ||= await imported(b, path.join(downloads, `${word}.mdx`), ['same.css'])
        })
        assert.ok(id, 'the second one came in the middle')
        await works(b, id, word)
        await send(b, a)
        await works(a, id, word)
        await onlyThese(a, [id], path.join(directory, 'source'))
      } finally {
        await a.close()
        await b.close()
      }
    }))

test('T1 the same dictionary imported on two computers: one is deleted for good, the other one works', () =>
  withTemp(async (directory) => {
    const { a, downloads, another, send } = await sharing(directory)
    const b = await another()
    try {
      const file = path.join(downloads, '甲.mdx')
      const [first, second] = [
        await imported(a, file, ['same.css']),
        await imported(b, file, ['same.css'])
      ]
      await send(a, b)
      await send(b, a)
      for (const at of [a, b]) {
        for (const id of [first, second]) await works(at, id, '甲')
        await onlyThese(at, [first, second], path.join(directory, 'source'))
      }
      await deleted(a, first)
      await works(a, second, '甲')
      await works(b, second, '甲')
      await send(a, b)
      for (const at of [a, b]) {
        await works(at, second, '甲')
        await onlyThese(at, [second], path.join(directory, 'source'))
      }
    } finally {
      await a.close()
      await b.close()
    }
  }))

// The record of an import is written, and the service does not hear of it.
const UNHEARD: Record<string, (a: Machine) => void> = {
  'the program ends before its task is finished': (a) => a.end(),
  'the reply of the registration is lost, and the program ends': (a) => {
    a.moments.before = () => a.end()
    throw new Error('The reply is lost (test)')
  },
  'the reply of the registration is lost': () => {
    throw new Error('The reply is lost (test)')
  }
}
const unheard = (a: Machine, happens: (a: Machine) => void) => {
  a.moments.after = (command) => {
    if (command !== 'dictionaries.register') return
    delete a.moments.after
    happens(a)
  }
}
const importTasks = async (a: Machine) =>
  (
    await query<{ state: string }>(
      a.client.status.file,
      "SELECT state FROM tasks WHERE kind = 'dictionary.import' ORDER BY rowid"
    )
  ).map((row) => row.state)
for (const [what, happens] of Object.entries(UNHEARD))
  test(`T1 an import whose record was written, and ${what}: at the start it has succeeded, also without the original file`, () =>
    withTemp(async (directory) => {
      const { a, downloads } = await sharing(directory)
      try {
        unheard(a, happens)
        await quietly(() => a.importFile(path.join(downloads, '甲.mdx'), ['same.css']))
        const [record, ...more] = await a.client.call('dictionaries.list', null)
        assert.ok(record && !more.length, 'its record is written')
        await rm(downloads, { recursive: true })
        await a.restart()
        await quietly(() => a.library.resume())
        await works(a, record.id, '甲')
        assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
        assert.deepEqual(await importTasks(a), ['succeeded'], 'the import has succeeded')
        await onlyThese(a, [record.id], path.join(directory, 'source'))
      } finally {
        await a.close()
      }
    }))

for (const original of ['still there', 'gone'])
  test(`T1 the same, and the dictionary was deleted for good meanwhile, the original file ${original}: neither record nor file comes back`, () =>
    withTemp(async (directory) => {
      const { a, downloads, another, send } = await sharing(directory)
      const b = await another()
      try {
        unheard(a, (at) => at.end())
        await quietly(() => a.importFile(path.join(downloads, '甲.mdx'), ['same.css']))
        await send(a, b)
        const [record] = await b.client.call('dictionaries.list', null)
        assert.ok(record, 'its record is written')
        await deleted(b, record.id)
        await send(b, a)
        if (original === 'gone') await rm(downloads, { recursive: true })
        await a.restart()
        await quietly(() => a.library.resume())
        assert.deepEqual(await a.client.call('dictionaries.list', null), [], 'no record comes back')
        assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
        await onlyThese(a, [], path.join(directory, 'source'))
      } finally {
        await a.close()
        await b.close()
      }
    }))

// The same main file once more: "files that the record of the one that is there names, by role and
// digest, and that are missing are brought back into its folder".
for (const [beside, whole] of [
  [['same.css', 'other.css'], true],
  [['other.css'], false]
] as const)
  test(`T1 a dictionary whose files are missing is imported again with ${beside.join(' and ')}: only the files its record names come back`, () =>
    withTemp(async (directory) => {
      const { a, downloads, find } = await sharing(directory)
      try {
        const file = path.join(downloads, '甲.mdx')
        const id = await imported(a, file, ['same.css', 'more.css'])
        const before = await a.client.call('dictionaries.list', null)
        const stays = await find(`${digestOf('.more {}')}.css`)
        await writeFile(stays, '.MORE {}')
        const { mtimeMs } = await stat(stays)
        await a.library.close()
        await rm(await find(`${digestOf(mdx('甲'))}.mdx`))
        await rm(await find(`${digestOf(CSS)}.css`))
        await a.restart()
        assert.deepEqual(await a.importFile(file, [...beside]), { ok: false, code: 'duplicate' })
        assert.deepEqual(await a.client.call('dictionaries.list', null), before, 'the record stays')
        assert.equal(await readFile(stays, 'utf8'), '.MORE {}', 'it is not replaced')
        assert.equal((await stat(stays)).mtimeMs, mtimeMs)
        await find(`${digestOf(mdx('甲'))}.mdx`)
        assert.deepEqual(await a.client.call('tasks.unfinished', null), [])
        const names = [mdx('甲'), ...(whole ? [CSS] : [])].map(digestOf)
        if (whole) {
          const looked = await a.library.lookup(['甲'])
          assert.ok(
            !looked.some((item) => item.id === id && item.entries.length),
            'same-length corruption is rejected by the reader'
          )
          await writeFile(stays, '.more {}')
          await works(a, id, '甲')
        }
        assert.deepEqual(
          await a.files(),
          [`${names[0]}.mdx`, ...names.slice(1).map((name) => `${name}.css`), path.basename(stays)]
            .map((name) => `${id}/${name}`)
            .sort(),
          'in the folder of the one that is there, and nothing beside it'
        )
        const folders = await readdir(
          dictionariesIn(path.join(directory, 'source'), a.client.status.libraryId)
        )
        assert.deepEqual(folders.sort(), [id, 'index'].sort(), 'no second folder')
      } finally {
        await a.close()
      }
    }))

test('T1 a file of another size keeps the dictionary unavailable until its original is given', () =>
  withTemp(async (directory) => {
    const { a, downloads, find } = await sharing(directory)
    try {
      const file = path.join(downloads, '甲.mdx')
      const id = await imported(a, file, ['same.css', 'more.css'])
      const before = await a.files()
      const short = await find(`${digestOf('.more {}')}.css`)
      await writeFile(short, '.more')
      assert.deepEqual(await a.importFile(file, ['same.css', 'other.css']), {
        ok: false,
        code: 'duplicate'
      })
      const list = await a.library.imported()
      assert.ok(list.ok)
      assert.equal(list.dictionaries.find((item) => item.id === id)?.available, false)
      assert.equal(await readFile(short, 'utf8'), '.more')
      assert.deepEqual(await a.files(), before)
      assert.deepEqual(await a.importFile(file, ['more.css', 'other.css']), {
        ok: false,
        code: 'duplicate'
      })
      assert.equal(await readFile(short, 'utf8'), '.more {}')
      assert.deepEqual(await a.files(), before)
      await works(a, id, '甲')
    } finally {
      await a.close()
    }
  }))

const isStored = (name: string) => STORED.test(name)
const MISSING = [`${digestOf(mdx('甲'))}.mdx`, `${digestOf(CSS)}.css`]
// What lies under the name of a digest is whole: it has that digest.
async function noHalves(at: Machine) {
  const directory = dictionariesIn(at.root, at.client.status.libraryId)
  for (const file of await at.files()) {
    const name = path.posix.basename(file)
    if (STORED.test(name))
      assert.equal(
        digestOf(await readFile(path.join(directory, file))),
        name.split('.')[0],
        'no file lies half under its final name'
      )
  }
}
const nothingUnderWay = async (at: Machine, what: string) =>
  assert.deepEqual(await at.client.call('tasks.unfinished', null), [], `${what}: no task`)

// What the service writes in the folder of the dictionaries, seen at the calls to the disk
// themselves, which it makes through `node:fs/promises`: every file whose writing begins or that
// gets its name. At one moment of it a test does something, and the program ends there or goes on.
// The ends are made by the test in place of the calls to the system: the process itself cannot be
// ended inside them here. From then on no call changes anything there any more. A write that is
// cut off has written its first half.
type Moment = 'in the middle of a copy' | 'before the move' | 'after the move'
interface Meeting {
  readonly moment: Moment
  // Of the copies, or of the moves: the first one if nothing is said.
  readonly at?: number
  // `final`: the name that the file gets with this move.
  readonly happens?: (final: string) => Promise<unknown>
  readonly ends?: Moment
}
async function onDisk<T>(a: Machine, run: () => Promise<T>, meeting?: Meeting) {
  const real = { ...fsPromises }
  const inside = (file: unknown) => {
    const relative = path.relative(dictionariesIn(a.root, a.client.status.libraryId), String(file))
    return (
      relative !== '' &&
      !relative.startsWith('..') &&
      !path.isAbsolute(relative) &&
      relative.split(path.sep)[0] !== 'index'
    )
  }
  const wanted = (meeting?.at ?? 1) - 1
  let [copies, moves] = [0, 0]
  let [met, happening, ended] = [false, false, false]
  const broken: unknown[] = []
  // Without a meeting all of it, otherwise what begins after it.
  const written: string[] = []
  const over = () => {
    if (ended) throw new Error('The program has ended (test)')
  }
  async function reached(moment: Moment, final = '') {
    if (moment === meeting?.moment && !met) {
      met = true
      happening = true
      // A check that fails here reaches the test, and not only the program.
      await meeting.happens?.(final).catch((error: unknown) => broken.push(error))
      happening = false
    }
    if (met && moment === meeting?.ends) {
      ended = true
      a.end()
      over()
    }
  }
  const noted = (file: unknown) => {
    over()
    if (!meeting || met) written.push(path.basename(String(file)))
  }
  const half = (data: unknown) => {
    const bytes = typeof data === 'string' ? Buffer.from(data) : (data as Uint8Array)
    const middle = Math.floor(bytes.length / 2)
    return [bytes.subarray(0, middle), bytes.subarray(middle)]
  }
  const seen = (file: unknown) => !happening && inside(file)
  // The copy of the wanted number stops after its first half.
  async function copied(target: string, data: unknown) {
    noted(target)
    if (copies++ !== wanted || meeting?.moment !== 'in the middle of a copy')
      return real.writeFile(target, data as Uint8Array)
    const [first, rest] = half(data)
    await real.writeFile(target, first)
    await reached('in the middle of a copy')
    await real.appendFile(target, rest)
  }
  const refused = Object.fromEntries(
    (['mkdir', 'rm', 'rmdir', 'unlink', 'appendFile'] as const).map((name) => [
      name,
      async (...args: unknown[]) => {
        if (seen(args[0])) over()
        return Reflect.apply(real[name], real, args)
      }
    ])
  )
  Object.assign(fsPromises, refused, {
    async open(...args: Parameters<typeof real.open>) {
      if (!seen(args[0]) || args[1] === undefined || args[1] === 'r') return real.open(...args)
      noted(args[0])
      const handle = await real.open(...args)
      if (copies++ !== wanted || meeting?.moment !== 'in the middle of a copy') return handle
      const write = handle.write.bind(handle)
      let first = true
      async function writing(data: Uint8Array) {
        if (!first) return write(data)
        first = false
        const [begin, rest] = half(data)
        await write(begin)
        await reached('in the middle of a copy').catch(async (error) => {
          await handle.close()
          throw error
        })
        await write(rest)
        return { bytesWritten: data.length, buffer: data }
      }
      return Object.assign(handle, { write: writing, writeFile: writing, appendFile: writing })
    },
    async writeFile(...args: Parameters<typeof real.writeFile>) {
      if (!seen(args[0])) return real.writeFile(...args)
      await copied(String(args[0]), args[1])
    },
    async copyFile(...args: Parameters<typeof real.copyFile>) {
      if (!seen(args[1])) return real.copyFile(...args)
      await copied(String(args[1]), await real.readFile(args[0]))
    },
    async rename(...args: Parameters<typeof real.rename>) {
      if (!seen(args[1])) return real.rename(...args)
      noted(args[1])
      const here = moves++ === wanted || met
      const final = path.basename(String(args[1]))
      if (here) await reached('before the move', final)
      await real.rename(...args)
      if (here) await reached('after the move', final)
    }
  })
  syncBuiltinESMExports()
  let result: T
  try {
    result = await quietly(run)
  } finally {
    Object.assign(fsPromises, real)
    syncBuiltinESMExports()
  }
  if (broken.length) throw broken[0]
  if (meeting) assert.ok(met, `the case is met: ${meeting.moment}`)
  if (meeting?.ends) assert.ok(ended, `the case is met: the program ended ${meeting.ends}`)
  return { result, written }
}
const endsAt = (a: Machine, moment: Moment, run: () => Promise<unknown>) =>
  onDisk(a, run, { moment, ends: moment })

// "This keeps no task: when it ends in the middle, the dictionary lacks what it lacked before, the
// originals are where the user has them, and the user imports again."
for (const moment of ['in the middle of a copy', 'before the move', 'after the move'] as const)
  for (const then of ['the next import', 'a deletion for good'] as const)
    test(`T1 the program ends ${moment} while missing files are brought back, twice: nothing goes on at the start, and ${then} leaves nothing of it`, () =>
      withTemp(async (directory) => {
        const { a, downloads, find } = await sharing(directory)
        try {
          const file = path.join(downloads, '甲.mdx')
          const id = await imported(a, file, ['same.css'])
          for (const name of MISSING) await rm(await find(name))
          for (const time of ['the first end', 'the second end']) {
            const left = (await a.files()).filter((name) => STORED.test(path.posix.basename(name)))
            await endsAt(a, moment, () => a.importFile(file, ['same.css']))
            await a.restart()
            await nothingUnderWay(a, `after ${time}`)
            await noHalves(a)
            const before = await a.files()
            assert.ok(before.length <= left.length + 1, `${time}: one unfinished file at most`)
            await a.library.resume()
            assert.deepEqual(await a.files(), before, `${time}: nothing goes on at the start`)
            await nothingUnderWay(a, `after ${time}`)
          }
          if (then === 'the next import') {
            assert.deepEqual(await a.importFile(file, ['same.css']), {
              ok: false,
              code: 'duplicate'
            })
            await works(a, id, '甲')
            await onlyThese(a, [id], a.root)
          } else {
            await deleted(a, id)
            await onlyThese(a, [], a.root)
          }
          await nothingUnderWay(a, 'at the end')
        } finally {
          await a.close()
        }
      }))

// At every moment of such an import at which the service asks the database or whose the folder is.
// "The program reads the digest of the original and asks the library before it copies anything":
// so once a file of it lies in the folder it has looked, and at every later moment too. Only a
// deletion before that look may end in a new dictionary.
test('T1 that dictionary is deleted for good while its files are brought back: nothing of it comes back', () =>
  withTemp(async (directory) => {
    const { a, downloads, another, send, find } = await sharing(directory)
    const b = await another()
    let moment = 0
    let copied = 0
    let refused = ''
    try {
      for (let passed = false; !passed; moment++) {
        assert.ok(moment < 80, 'the import has an end')
        const file = path.join(downloads, '甲.mdx')
        const id = await imported(a, file, ['same.css'])
        await send(a, b)
        for (const name of MISSING) await rm(await find(name))
        let count = 0
        let begun = false
        const now = async () => {
          if (count++ !== moment) return
          begun = (await a.files()).length > 0
          await deleted(b, id)
          await send(b, a)
        }
        Object.assign(a.moments, { before: now, after: now, asked: now })
        const result = await quietly(() => a.importFile(file, ['same.css']))
        for (const at of ['before', 'after', 'asked'] as const) delete a.moments[at]
        passed = count <= moment
        if (passed) break
        const at = `deleted at moment ${moment}`
        const list = await a.client.call('dictionaries.list', null)
        assert.ok(!list.some((record) => record.id === id), `${at}: its record does not come back`)
        if (begun) copied++
        if (result.ok) {
          assert.ok(!begun, `${at}, when a file of it was in the folder: no new dictionary`)
          assert.equal(refused, '', `${at}: no new dictionary, as before`)
        } else refused ||= at
        const ids = result.ok ? [result.id] : []
        if (result.ok) await works(a, result.id, '甲')
        await onlyThese(a, ids, a.root).catch((error) => assert.fail(`${at}: ${String(error)}`))
        await nothingUnderWay(a, at)
        for (const made of ids) await deleted(a, made)
      }
      assert.ok(moment > 4, `it was deleted at ${moment} moments`)
      assert.ok(copied > 0, 'also when a file of it was in the folder')
    } finally {
      await a.close()
      await b.close()
    }
  }))

// "Directly before the move the record is asked for again, and once more after it: when the
// dictionary is deleted for good, what was brought is taken away again …; when it is held for a
// newer program, nothing more is copied and the answer is `record_newer`. What was brought before
// that is seen stays, also a file whose move came directly after the last look." Both come by a
// real pass.
const COMES: Record<string, (a: Machine, b: Machine, id: string) => Promise<void>> = {
  // The other program has written the deletion and has not removed a file yet: whatever lies there
  // afterwards was left by this one.
  async 'the dictionary is deleted for good'(a, b, id) {
    for (const command of ['dictionaries.change', 'dictionaries.purge'] as const) {
      b.program.clock.tick()
      const { kind } = await b.client.call(command, { kind: 'trash', id })
      assert.equal(kind, command === 'dictionaries.change' ? 'changed' : 'purged')
    }
    await b.program.sent()
  },
  async 'its record goes under a newer program'(a, b, id) {
    b.program.clock.tick()
    const library = a.client.status.libraryId
    const line = latest((await readPart(a.root, library)).lines, 'dictionary', id)!
    const journal = `index/2026-12.${randomUUID()}.jsonl`
    a.journals.add(journal)
    await put(
      ownOf(a.root, library, `dictionaries/${journal}`),
      `${lineText({
        library: library,
        kind: 'dictionary',
        id,
        format: 99,
        change: randomUUID(),
        time: b.program.clock.now().toISOString(),
        data: { ...line.data, later: { of: 'a newer program' } }
      })}\n`
    )
  },
  // What the newer program says of it counts, not the deletion of before.
  async 'the dictionary is deleted for good and its record then goes under a newer program'(
    a,
    b,
    id
  ) {
    await COMES['the dictionary is deleted for good'](a, b, id)
    a.program.board.time = Math.max(a.program.board.time, b.program.board.time)
    await a.program.pass()
    const gone = await a.client.call('dictionaries.status', id)
    assert.equal(gone, 'deleted', 'the deletion has come first')
    await COMES['its record goes under a newer program'](a, b, id)
  }
}
const MEETINGS: readonly (Pick<Meeting, 'moment' | 'at' | 'ends'> & { readonly name: string })[] = [
  ...(['in the middle of a copy', 'before the move', 'after the move'] as const).flatMap(
    (moment) => [
      { name: `${moment}, and the program goes on`, moment },
      { name: `${moment} of the second file, and the program goes on`, moment, at: 2 },
      { name: `${moment}, and the program ends there`, moment, ends: moment }
    ]
  ),
  {
    name: 'between the last look and the move, and the program ends after the move',
    moment: 'before the move',
    ends: 'after the move'
  }
]
for (const [what, comes] of Object.entries(COMES))
  for (const { name, ...meeting } of MEETINGS)
    test(`T1 missing files are brought back, and ${what} ${name}`, () =>
      withTemp(async (directory) => {
        const { a, downloads, another, send, find } = await sharing(directory)
        const b = await another()
        const isDeleted = what === 'the dictionary is deleted for good'
        const isHeld = async () =>
          !!(
            await query(
              a.client.status.file,
              "SELECT 1 FROM folder_newer WHERE kind = 'dictionary' AND id = ?",
              id
            )
          ).length
        let id = ''
        try {
          const file = path.join(downloads, '甲.mdx')
          id = await imported(a, file, ['same.css'])
          await send(a, b)
          for (const missing of MISSING) await rm(await find(missing))
          // What has its name when it comes, whichever was brought first. Before a move the last
          // look has been: that move still comes, unless the program ends there.
          const names = async () =>
            (await a.files()).map((stored) => path.posix.basename(stored)).filter(isStored)
          let stays: string[] = []
          const { result, written } = await onDisk(a, () => a.importFile(file, ['same.css']), {
            ...meeting,
            async happens(final) {
              stays = await names()
              if (meeting.moment === 'before the move' && meeting.ends !== 'before the move')
                stays = [...stays, final].sort()
              await comes(a, b, id)
              a.program.board.time = Math.max(a.program.board.time, b.program.board.time)
              await a.program.pass()
              assert.equal(await isHeld(), !isDeleted, 'it has come')
            }
          })
          const there = async (when: string) => {
            const list = (await a.client.call('dictionaries.list', null)).map((one) => one.id)
            const listed = what === 'its record goes under a newer program'
            assert.deepEqual(list, listed ? [id] : [], `${when}: the records`)
            await nothingUnderWay(a, when)
            await noHalves(a)
            const files = (await a.files()).map((stored) => path.posix.basename(stored))
            return {
              whole: files.filter(isStored),
              unfinished: files.filter((stored) => !isStored(stored))
            }
          }
          const moved = meeting.moment === 'after the move' || meeting.ends === 'after the move'
          if (meeting.ends) {
            await a.restart()
            for (const when of ['after the end', 'after the start']) {
              const { whole, unfinished } = await there(when)
              // "Whole files of a dictionary that stays deleted remain, which nobody reads."
              assert.ok(whole.length <= (moved ? 1 : 0), `${when}: ${whole.join()}`)
              assert.ok(unfinished.length <= (moved ? 0 : 1), `${when}: ${unfinished.join()}`)
              if (!isDeleted) assert.deepEqual(whole.sort(), stays, `${when}: what was brought`)
              await a.library.resume()
            }
            return
          }
          const { whole, unfinished } = await there('it went on')
          assert.deepEqual(unfinished, [], 'nothing unfinished stays')
          if (isDeleted) {
            assert.equal(result.ok, false, 'no new dictionary')
            assert.deepEqual(whole, [], 'what was brought is taken away again')
          } else {
            assert.deepEqual(result, { ok: false, code: 'record_newer' })
            assert.deepEqual(written, [], 'no further file is written once it is held')
            assert.deepEqual(whole.sort(), stays, 'what was brought before that stays, all of it')
          }
        } finally {
          await a.close()
          await b.close()
        }
      }))

// Q6: "nothing is taken away under a held record, and nothing that the drive has brought can go
// with it": also not a file with the name of the one that is on its way.
for (const ends of [undefined, 'after the move'] as const)
  test(`T1 missing files are brought back, the drive brings one of them directly before its move, and the record goes under a newer program${ends ? '; the program ends after the move' : ''}: that file is there afterwards`, () =>
    withTemp(async (directory) => {
      const { a, downloads, another, send, find } = await sharing(directory)
      const b = await another()
      try {
        const file = path.join(downloads, '甲.mdx')
        const id = await imported(a, file, ['same.css'])
        await send(a, b)
        for (const missing of MISSING) await rm(await find(missing))
        let brought = ''
        const { result, written } = await onDisk(a, () => a.importFile(file, ['same.css']), {
          moment: 'before the move',
          ends,
          // The one that is on its way, whichever comes first.
          async happens(final) {
            brought = final
            assert.ok(MISSING.includes(final), 'the case is met: a missing file is moved')
            const place = path.join(dictionariesIn(a.root, a.client.status.libraryId), id, final)
            await writeFile(place, final.endsWith('.mdx') ? mdx('甲') : CSS, { flag: 'wx' })
            await COMES['its record goes under a newer program'](a, b, id)
            a.program.board.time = Math.max(a.program.board.time, b.program.board.time)
            await a.program.pass()
          }
        })
        if (ends) await a.restart()
        else {
          assert.deepEqual(result, { ok: false, code: 'record_newer' })
          assert.deepEqual(written, [], 'no further file is written once it is held')
        }
        for (const when of ['afterwards', 'after the going on']) {
          assert.deepEqual(await a.files(), [`${id}/${brought}`], when)
          await noHalves(a)
          await nothingUnderWay(a, when)
          await a.library.resume()
        }
      } finally {
        await a.close()
        await b.close()
      }
    }))

// Decision 13: "Nor is anything taken away then: before each single file that is removed, in the taking
// back and in a deletion for good that goes on, the record is asked for, and once it is held no further
// file goes; the deletion goes on when it is held no longer." Seen at the calls to the disk: directly
// after the first file of a dictionary has gone, something happens.
async function firstTaken<T>(a: Machine, happens: () => Promise<unknown>, run: () => Promise<T>) {
  const real = { unlink: fsPromises.unlink, rm: fsPromises.rm }
  const taken: string[] = []
  const broken: unknown[] = []
  const taking = (remove: (file: string) => Promise<void>) => async (file: unknown) => {
    const name = path.basename(String(file))
    const counts =
      path.resolve(String(file)).startsWith(dictionariesIn(a.root, a.client.status.libraryId)) &&
      isStored(name)
    await remove(String(file))
    if (counts && taken.push(name) === 1)
      await happens().catch((error: unknown) => broken.push(error))
  }
  Object.assign(fsPromises, {
    unlink: taking((file) => real.unlink(file)),
    rm: (file: string, options?: object) => taking(() => real.rm(file, options))(file)
  })
  syncBuiltinESMExports()
  try {
    const result = await quietly(run)
    if (broken.length) throw broken[0]
    return { result, taken }
  } finally {
    Object.assign(fsPromises, real)
    syncBuiltinESMExports()
  }
}
const recordOf = async (at: Machine, id: string) =>
  latest((await readPart(at.root, at.client.status.libraryId)).lines, 'dictionary', id)!
const passes = async (a: Machine, b: Machine) => {
  a.program.board.time = Math.max(a.program.board.time, b.program.board.time)
  await a.program.pass()
}
const namesOf = async (at: Machine) =>
  (await at.files()).map((stored) => path.posix.basename(stored)).sort()

test('W5 two files were brought back and are taken away again, and after the first one the record goes under a newer program: the second one stays', () =>
  withTemp(async (directory) => {
    const { a, downloads, another, send, find } = await sharing(directory)
    const b = await another()
    try {
      const file = path.join(downloads, '甲.mdx')
      const id = await imported(a, file, ['same.css'])
      await send(a, b)
      for (const missing of MISSING) await rm(await find(missing))
      const { taken, result } = await firstTaken(
        a,
        async () => {
          await COMES['its record goes under a newer program'](a, b, id)
          await passes(a, b)
          assert.equal(await a.client.call('dictionaries.status', id), 'record_newer', 'it is held')
        },
        async () =>
          (
            await onDisk(a, () => a.importFile(file, ['same.css']), {
              moment: 'after the move',
              at: 2,
              async happens() {
                assert.deepEqual(await namesOf(a), [...MISSING].sort(), 'both were brought')
                await COMES['the dictionary is deleted for good'](a, b, id)
                await passes(a, b)
              }
            })
          ).result
      )
      assert.equal(result.ok, false, 'no new dictionary')
      assert.equal(taken.length, 1, `no further file goes: ${taken.join()}`)
      for (const when of ['afterwards', 'after the next start']) {
        assert.deepEqual(
          await namesOf(a),
          MISSING.filter((name) => name !== taken[0]),
          when
        )
        await noHalves(a)
        await nothingUnderWay(a, when)
        await a.restart()
        await a.library.resume()
      }
    } finally {
      await a.close()
      await b.close()
    }
  }))

for (const held of ['after its first file', 'before it goes on'] as const)
  test(`W5 a deletion for good goes on at the start, and ${held} the record goes under a newer program: what is there stays, at each start, and goes when the record is held no longer`, () =>
    withTemp(async (directory) => {
      const { a, downloads, another, send } = await sharing(directory)
      const b = await another()
      try {
        const file = path.join(downloads, '甲.mdx')
        const id = await imported(a, file, ['same.css', 'more.css'])
        await send(a, b)
        a.program.clock.tick()
        assert.deepEqual(await a.library.change({ kind: 'trash', id }), { ok: true })
        // The program ends after the mark of the deletion, before the files.
        a.moments.after = (command) => {
          if (command === 'dictionaries.purge') a.end()
        }
        await quietly(() => a.library.purge(id))
        await a.restart()
        const all = await namesOf(a)
        assert.equal(all.length, 3)
        await a.program.sent()
        const mark = await recordOf(a, id)
        const comes = async () => {
          b.program.board.time = Math.max(a.program.board.time, b.program.board.time)
          await COMES['its record goes under a newer program'](a, b, id)
          await passes(a, b)
          assert.equal(await a.client.call('dictionaries.status', id), 'record_newer', 'it is held')
        }
        const stays = held !== 'after its first file'
        if (stays) await comes()
        const { taken } = await firstTaken(a, comes, () => a.library.resume())
        assert.equal(taken.length, stays ? 0 : 1, taken.join())
        const stay = all.filter((name) => !taken.includes(name))
        assert.deepEqual(await namesOf(a), stay, 'the rest stays')
        // It is not given up, however often the program starts meanwhile.
        for (let start = 0; start < 6; start++) {
          await a.restart()
          await quietly(() => a.library.resume())
          assert.deepEqual(await namesOf(a), stay, `the rest stays at start ${start + 1}`)
        }
        // The update of the program: it understands the record, which says what it said before. No
        // format of today is unknown to the program of today, so the test does what the first pass
        // after an update does: the record is held no longer.
        for (const [file, { bytes }] of await treeOf(a.root))
          if (file.endsWith('.jsonl') && bytes.toString().includes('a newer program'))
            await put(path.join(a.root, file), `${lineText({ ...mark, change: randomUUID() })}\n`)
        const db = new DatabaseSync(a.client.status.file)
        try {
          db.exec('PRAGMA busy_timeout = 5000')
          db.prepare("DELETE FROM folder_newer WHERE kind = 'dictionary' AND id = ?").run(id)
        } finally {
          db.close()
        }
        await passes(a, b)
        const state = await a.client.call('dictionaries.status', id)
        assert.equal(state, 'deleted', 'held no longer')
        await a.restart()
        await a.library.resume()
        assert.deepEqual(await a.files(), [], 'the deletion has gone on')
        await nothingUnderWay(a, 'at the end')
      } finally {
        await a.close()
        await b.close()
      }
    }))

// "What goes on at a start is only the removal of the files of a dictionary that is deleted for good in
// the library: when it stands there, the task ends and removes nothing … also when the end of its task
// could not be written".
for (const how of [
  'the program ended before it was written',
  'it was refused, and so was the end of its task',
  'it was refused, and so was the end of its task, and the record is held no longer',
  'the same, and another dictionary is deleted for good before the next start; held no longer'
] as const)
  test(`W14 a deletion for good that is not in the library does not go on: ${how}`, () =>
    withTemp(async (directory) => {
      const { a, downloads, another, send } = await sharing(directory)
      const b = await another()
      try {
        const id = await imported(a, path.join(downloads, '甲.mdx'), ['same.css'])
        await send(a, b)
        a.program.clock.tick()
        assert.deepEqual(await a.library.change({ kind: 'trash', id }), { ok: true })
        const all = await namesOf(a)
        assert.equal(all.length, 2)
        const second = how.includes('another dictionary')
          ? await imported(a, path.join(downloads, '乙.mdx'), [])
          : null
        const sql = async (work: (db: DatabaseSync) => void) => {
          const db = new DatabaseSync(a.client.status.file)
          try {
            db.exec('PRAGMA busy_timeout = 5000')
            work(db)
          } finally {
            db.close()
          }
        }
        if (how === 'the program ended before it was written') {
          a.moments.before = (command) => {
            if (command === 'dictionaries.purge') a.end()
          }
          await quietly(() => a.library.purge(id))
        } else {
          // The newer record comes when the deletion has begun, and then the disk is full.
          await a.program.sent()
          const mark = await recordOf(a, id)
          a.moments.before = async (command) => {
            if (command !== 'dictionaries.purge') return
            delete a.moments.before
            b.program.board.time = Math.max(a.program.board.time, b.program.board.time)
            await COMES['its record goes under a newer program'](a, b, id)
            await passes(a, b)
            assert.equal(
              await a.client.call('dictionaries.status', id),
              'record_newer',
              'it is held'
            )
            await sql((db) =>
              db.exec(
                "CREATE TRIGGER test_refuses BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
              )
            )
          }
          const refused = await quietly(() => a.library.purge(id))
          assert.deepEqual(refused, { ok: false, code: 'record_newer' })
          assert.equal(
            (await a.client.call('tasks.unfinished', null)).length,
            1,
            'the case is met: the end of the task is not written'
          )
          await sql((db) => db.exec('DROP TRIGGER test_refuses'))
          if (how.endsWith('held no longer')) {
            for (const [file, { bytes }] of await treeOf(a.root))
              if (file.endsWith('.jsonl') && bytes.toString().includes('a newer program'))
                await put(
                  path.join(a.root, file),
                  `${lineText({ ...mark, change: randomUUID() })}\n`
                )
            await sql((db) =>
              db.prepare("DELETE FROM folder_newer WHERE kind = 'dictionary' AND id = ?").run(id)
            )
            await passes(a, b)
          }
          if (second) {
            await deleted(a, second)
            assert.deepEqual(await namesOf(a), all, 'only the files of the other one go')
          }
        }
        for (let start = 0; start < 2; start++) {
          await a.restart()
          await quietly(() => a.library.resume())
          assert.deepEqual(await namesOf(a), all, `all files stay at start ${start + 1}`)
          const records = await a.client.call('dictionaries.list', null)
          assert.ok(records.find((record) => record.id === id)?.trashedAt, 'it is in the trash')
        }
        if (how.endsWith('held no longer') || how.startsWith('the program ended')) {
          await nothingUnderWay(a, 'at the end')
          // The user asks for it again.
          assert.deepEqual(await a.library.purge(id), { ok: true, filesKept: 0 })
          assert.deepEqual(await a.files(), [])
        }
      } finally {
        await a.close()
        await b.close()
      }
    }))
// "One that is written is told as done, also when a newer record then keeps its files."
test('X10 a deletion for good is written, and after its first file the record goes under a newer program: it is told as done, with the number of files that are really left, and these stay', () =>
  withTemp(async (directory) => {
    const { a, downloads, another, send, find } = await sharing(directory)
    const b = await another()
    try {
      const id = await imported(a, path.join(downloads, '甲.mdx'), ['same.css', 'more.css'])
      await send(a, b)
      a.program.clock.tick()
      assert.deepEqual(await a.library.change({ kind: 'trash', id }), { ok: true })
      const all = await namesOf(a)
      let absent = ''
      const { result, taken } = await firstTaken(
        a,
        async () => {
          // One of the others is not there (it has not come, or the user has moved it).
          absent = (await namesOf(a)).at(-1)!
          await rename(await find(absent), path.join(directory, 'moved away'))
          b.program.board.time = Math.max(a.program.board.time, b.program.board.time)
          await COMES['its record goes under a newer program'](a, b, id)
          await passes(a, b)
          assert.equal(await a.client.call('dictionaries.status', id), 'record_newer', 'it is held')
        },
        () => a.library.purge(id)
      )
      assert.equal(taken.length, 1, taken.join())
      assert.deepEqual(
        result,
        { ok: true, filesKept: all.length - taken.length - 1 },
        'and what is left'
      )
      assert.deepEqual(
        await namesOf(a),
        all.filter((name) => !taken.includes(name) && name !== absent)
      )
    } finally {
      await a.close()
      await b.close()
    }
  }))

// "When the record of the same dictionary comes only after a new import has begun, the look into
// the library finds it, at the registration or when an interrupted import goes on. … the
// transaction in which it finds the dictionary makes the task one that only removes its own
// copies."
async function comesMeanwhile(directory: string) {
  const { a, downloads, another, send } = await sharing(directory)
  const b = await another()
  const file = path.join(downloads, '甲.mdx')
  const id = await imported(b, file, ['same.css'])
  await b.program.sent()
  const own = async () =>
    printOf(await treeOf(path.join(dictionariesIn(a.root, a.client.status.libraryId), id)), true)
  const theirs = await own()
  let came = false
  // Its record comes when a file of the new one lies in the folder.
  const comes = async () => {
    if (came || (await a.files()).length <= Object.keys(theirs).length) return
    came = true
    a.program.board.time = Math.max(a.program.board.time, b.program.board.time)
    await a.program.pass()
  }
  Object.assign(a.moments, { before: comes, asked: comes })
  return {
    a,
    b,
    id,
    file,
    downloads,
    send,
    // What the new import has brought into a folder of its own.
    copies: async () => (await a.files()).filter((stored) => !stored.startsWith(`${id}/`)),
    async onlyTheirs(what: string) {
      assert.ok(came, 'its record came while the new one was copied')
      await onlyThese(a, [id], a.root)
      assert.deepEqual(await own(), theirs, `${what}: the files of the other one are untouched`)
      const folders = await readdir(dictionariesIn(a.root, a.client.status.libraryId))
      assert.deepEqual(folders.sort(), [id, 'index'].sort(), `${what}: no second folder`)
      await nothingUnderWay(a, what)
    }
  }
}
test('T1 the record of the same dictionary comes while a new one is copied: a duplicate, without a second folder', () =>
  withTemp(async (directory) => {
    const { a, b, id, file, onlyTheirs } = await comesMeanwhile(directory)
    try {
      assert.deepEqual(await a.importFile(file, ['same.css']), { ok: false, code: 'duplicate' })
      await onlyTheirs('after the import')
      await works(a, id, '甲')
    } finally {
      await a.close()
      await b.close()
    }
  }))
// "The transaction in which it finds the dictionary makes the task one that only removes its own
// copies." How the task says so, and which command it is, is the program's own matter. The same
// import is made once without the other dictionary; the first command that answers otherwise here
// than there has found it, and directly behind it the program ends. What the task has become by
// then shows at the next start, after that dictionary was deleted for good.
const ALONE = 'without the other'
function answersOf(a: Machine, heard: (answer: string) => void) {
  const ids: string[] = []
  a.moments.after = (command, reply) => {
    const text = JSON.stringify(reply ?? null)
      .replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
        if (!ids.includes(id)) ids.push(id)
        return `id ${ids.indexOf(id)}`
      })
      .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'a time')
      .replaceAll(JSON.stringify(`${path.sep}${ALONE}`).slice(1, -1), '')
    heard(`${command}: ${text}`)
  }
}
type Goes = (a: Machine, file: string) => Promise<unknown>
async function withoutTheOther(directory: string, before: Goes, goes: Goes) {
  const { a, downloads } = await sharing(path.join(directory, ALONE))
  const file = path.join(downloads, '甲.mdx')
  try {
    await before(a, file)
    const answers: string[] = []
    answersOf(a, (answer) => answers.push(answer))
    await goes(a, file)
    delete a.moments.after
    assert.equal((await a.client.call('dictionaries.list', null)).length, 1, 'it is imported')
    return answers
  } finally {
    await a.close()
  }
}
function endsAtTheFind(a: Machine, alone: readonly string[]) {
  let at = 0
  let found = ''
  answersOf(a, (answer) => {
    if (found || answer === alone[at++]) return
    found = answer
    a.end()
  })
  return () => {
    assert.ok(found, 'a command answers otherwise than without the other dictionary')
    return found.slice(0, 200)
  }
}
const newImport: Goes = (a, file) => a.importFile(file, ['same.css'])
for (const original of ['still there', 'gone'])
  for (const deletion of [false, true])
    test(`T1 the same, and the program ends directly behind the command that has found it, the original file ${original}${deletion ? ', the other one deleted for good before the next start' : ''}: nothing is made at the start`, (t) =>
      withTemp(async (directory) => {
        const alone = await withoutTheOther(directory, async () => undefined, newImport)
        const { a, b, id, file, downloads, send, copies, onlyTheirs } =
          await comesMeanwhile(directory)
        try {
          const found = endsAtTheFind(a, alone)
          await quietly(() => newImport(a, file)).catch(() => undefined)
          t.diagnostic(found())
          assert.ok((await copies()).length > 0, 'its own copies still lie there')
          if (deletion) {
            await deleted(b, id)
            await send(b, a)
          }
          if (original === 'gone') await rm(downloads, { recursive: true })
          await a.restart()
          const { written } = await onDisk(a, () => a.library.resume())
          assert.deepEqual(written, [], 'what goes on at the start only removes')
          if (deletion) {
            const list = await a.client.call('dictionaries.list', null)
            assert.deepEqual(list, [], 'no record comes back, under no id')
            await nothingUnderWay(a, 'after the start')
            await onlyThese(a, [], a.root)
          } else {
            await onlyTheirs('after the start')
            await works(a, id, '甲')
          }
        } finally {
          await a.close()
          await b.close()
        }
      }))

const isWhole = (stored: string) => isStored(path.posix.basename(stored))
// The program ends as soon as this holds, looked at before and after every command of the service.
function endsWhen(a: Machine, holds: () => Promise<boolean>) {
  let ended = false
  const look = async () => {
    if (ended || !(await holds())) return
    ended = true
    a.end()
  }
  Object.assign(a.moments, { before: look, after: look, asked: look })
  return () => ended
}
// The program ends when a copy of its own lies in the folder, and starts again.
async function endsWithACopy(a: Machine, file: string, other: string) {
  const ended = endsWhen(a, async () =>
    (await a.files()).some((stored) => !stored.startsWith(`${other}/`) && isWhole(stored))
  )
  assert.equal((await quietly(() => a.importFile(file, ['same.css']))).ok, false)
  assert.ok(ended(), 'the case is met: it ended with a copy in the folder')
  await a.restart()
}
// Q5: the same found by an interrupted import when it goes on.
const WINDOWS = process.platform === 'win32'
for (const [what, again] of Object.entries({
  async 'the program ends directly behind the command that has found it'(
    a: Machine,
    _id: string,
    alone: readonly string[]
  ) {
    const found = endsAtTheFind(a, alone)
    await quietly(() => a.library.resume()).catch(() => undefined)
    found()
  },
  async 'its copies cannot be removed'(a: Machine, id: string, _alone: readonly string[]) {
    const directory = dictionariesIn(a.root, a.client.status.libraryId)
    const copy = (await a.files()).find((stored) => !stored.startsWith(`${id}/`) && isWhole(stored))
    assert.ok(copy, 'a copy of its own lies there')
    // For real: SQLite opens a file of any kind, and on Windows without sharing its deletion.
    // Elsewhere a folder that nobody may change keeps it.
    const file = path.join(directory, copy)
    const holding = WINDOWS ? new DatabaseSync(path.toNamespacedPath(file)) : null
    if (!holding) await chmod(path.dirname(file), 0o555)
    try {
      await assert.rejects(rm(file), 'the case is met: the copy cannot be removed')
      await quietly(() => a.library.resume())
    } finally {
      holding?.close()
      if (!holding) await chmod(path.dirname(file), 0o755)
    }
  }
}))
  test(`T1 an interrupted import finds that dictionary when it goes on, and ${what}; the dictionary is deleted for good: the next start brings nothing`, () =>
    withTemp(async (directory) => {
      const alone = await withoutTheOther(
        directory,
        (a, file) => endsWithACopy(a, file, 'none'),
        (a) => a.library.resume()
      )
      const { a, b, id, file, send, copies } = await comesMeanwhile(directory)
      try {
        await endsWithACopy(a, file, id)
        const list = async () =>
          (await a.client.call('dictionaries.list', null)).map((record) => record.id)
        assert.deepEqual(await list(), [id], 'the record of the other one has come')
        await again(a, id, alone)
        assert.deepEqual(await list(), [id], 'nothing new was registered')
        assert.ok((await copies()).length > 0, 'its copies still lie there')
        assert.equal((await a.client.call('tasks.unfinished', null)).length, 1, 'and one task')
        await deleted(b, id)
        await send(b, a)
        await a.restart()
        const { written } = await onDisk(a, () => a.library.resume())
        assert.deepEqual(await list(), [], 'no record comes back, under no id')
        assert.deepEqual(written, [], 'what goes on at the start only removes')
        await nothingUnderWay(a, 'after the start')
        await onlyThese(a, [], a.root)
      } finally {
        await a.close()
        await b.close()
      }
    }))

// Q13: "The task keeps the digest of the main file with which it began: when another file lies
// under the path at the next start, the import ends and removes its copies, and nothing is
// registered under the old title."
for (const when of ['before its first file is copied', 'with a copy in the folder'] as const)
  test(`T1 an import ends ${when}, and another dictionary lies under the path at the next start: nothing is registered`, () =>
    withTemp(async (directory) => {
      const { a, downloads } = await sharing(directory)
      try {
        const file = path.join(downloads, '甲.mdx')
        const ended = endsWhen(a, async () =>
          when === 'with a copy in the folder'
            ? (await a.files()).some(isWhole)
            : (await a.client.call('tasks.unfinished', null)).length > 0
        )
        assert.equal((await quietly(() => a.importFile(file, ['same.css']))).ok, false)
        assert.ok(ended(), 'the case is met')
        assert.equal((await a.client.call('tasks.unfinished', null)).length, 1, 'one task waits')
        await writeFile(file, mdx('乙'))
        await a.restart()
        await quietly(() => a.library.resume())
        assert.deepEqual(await a.client.call('dictionaries.list', null), [], 'no record')
        await nothingUnderWay(a, 'after the start')
        await onlyThese(a, [], a.root)
        // The user imports what lies there now.
        const id = await imported(a, file, ['same.css'])
        await works(a, id, '乙')
        await onlyThese(a, [id], a.root)
      } finally {
        await a.close()
      }
    }))

// Q13: "A task without that digest is none that this program can go on with; it ends in the same
// way", but first it looks for the record of its own id. As a program before this one has written
// it: the id, the title and the files.
async function withoutDigest(a: Machine) {
  const db = new DatabaseSync(a.client.status.file)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const tasks = db
      .prepare("SELECT id, input_json FROM tasks WHERE state = 'running'")
      .all() as unknown as { id: string; input_json: string }[]
    assert.equal(tasks.length, 1, 'one task waits')
    const { id, title, files } = JSON.parse(tasks[0].input_json)
    assert.ok(id && title && files.length === 2)
    const input = {
      id,
      title,
      files: files.map((file: { path: string; name: string }) => ({
        path: file.path,
        name: file.name
      }))
    }
    db.prepare('UPDATE tasks SET input_json = ?, checkpoint_json = ? WHERE id = ?').run(
      JSON.stringify(input),
      JSON.stringify({ count: 1 }),
      tasks[0].id
    )
  } finally {
    db.close()
  }
}
test('T1 an interrupted import whose task has no digest, without a record: it ends at the next start, and its copies go', () =>
  withTemp(async (directory) => {
    const { a, downloads } = await sharing(directory)
    try {
      const file = path.join(downloads, '甲.mdx')
      const ended = endsWhen(a, async () => (await a.files()).some(isWhole))
      assert.equal((await quietly(() => a.importFile(file, ['same.css']))).ok, false)
      assert.ok(ended(), 'the case is met: it ended with a copy in the folder')
      await withoutDigest(a)
      await a.restart()
      await quietly(() => a.library.resume())
      assert.deepEqual(await a.client.call('dictionaries.list', null), [], 'no record')
      await nothingUnderWay(a, 'after the start')
      await onlyThese(a, [], a.root)
      const id = await imported(a, file, ['same.css'])
      await works(a, id, '甲')
      await onlyThese(a, [id], a.root)
    } finally {
      await a.close()
    }
  }))
test('T1 an interrupted import whose task has no digest, and the record of its own id is there: it has succeeded, and its files stay', () =>
  withTemp(async (directory) => {
    const { a, downloads } = await sharing(directory)
    try {
      unheard(a, (at) => at.end())
      await quietly(() => a.importFile(path.join(downloads, '甲.mdx'), ['same.css']))
      const [record, ...more] = await a.client.call('dictionaries.list', null)
      assert.ok(record && !more.length, 'its record is written')
      await withoutDigest(a)
      await a.restart()
      await quietly(() => a.library.resume())
      await works(a, record.id, '甲')
      await nothingUnderWay(a, 'after the start')
      assert.deepEqual(await importTasks(a), ['succeeded'], 'the import has succeeded')
      await onlyThese(a, [record.id], a.root)
    } finally {
      await a.close()
    }
  }))

// Q10: "one such look for both, it covers every dictionary of the library (more than the limit when
// computers have met)". So many come from a third computer, all of them before the one asked for.
const MANY = 520
async function manyOthers(at: Machine, id: string) {
  const library = at.client.status.libraryId
  const line = latest((await readPart(at.root, library)).lines, 'dictionary', id)!
  at.program.clock.tick()
  const time = at.program.clock.now().toISOString()
  const lines = Array.from({ length: MANY }, (_, n) =>
    lineText({
      library: library,
      kind: 'dictionary',
      id: randomUUID(),
      format: line.format,
      change: randomUUID(),
      time,
      data: {
        ...line.data,
        title: `D${n}`,
        position: n + 1,
        files: JSON.stringify([{ role: 'mdx', digest: digestOf(`${n}`), size: 1, name: 'd.mdx' }])
      }
    })
  )
  const journal = `index/2026-12.${randomUUID()}.jsonl`
  at.journals.add(journal)
  await put(
    ownOf(at.root, library, `dictionaries/${journal}`),
    lines.map((text) => `${text}\n`).join('')
  )
}
const howMany = async (at: Machine) =>
  Number(
    (
      await query(at.client.status.file, 'SELECT count(*) AS n FROM dictionaries WHERE deleted = 0')
    )[0].n
  )
test('T1 more than 500 dictionaries: the last one is imported again, a duplicate, and its missing files come back', () =>
  withTemp(async (directory) => {
    const { a, downloads, find } = await sharing(directory)
    try {
      const file = path.join(downloads, '甲.mdx')
      const id = await imported(a, file, ['same.css'])
      await a.program.sent()
      await manyOthers(a, id)
      await a.program.pass()
      assert.equal(await howMany(a), MANY + 1, 'they have come')
      const listed = await a.library.imported()
      assert.ok(listed.ok)
      assert.equal(listed.dictionaries.length, MANY + 1, 'the page lists every one')
      assert.ok(
        listed.dictionaries.some((one) => one.id === id),
        'the one asked for too'
      )
      const there = await a.files()
      for (const name of MISSING) await rm(await find(name))
      assert.deepEqual(await a.importFile(file, ['same.css']), { ok: false, code: 'duplicate' })
      assert.deepEqual(await a.files(), there, 'its files, and nothing beside them')
      await noHalves(a)
      await nothingUnderWay(a, 'the last one')
      assert.equal(await howMany(a), MANY + 1)
    } finally {
      await a.close()
    }
  }))
test('T1 more than 500 dictionaries come while a new one is copied, the same one as the last of them: a duplicate, without a second folder', () =>
  withTemp(async (directory) => {
    const { a, b, id, file, copies } = await comesMeanwhile(directory)
    try {
      await manyOthers(b, id)
      const there = await b.files()
      assert.deepEqual(await a.importFile(file, ['same.css']), { ok: false, code: 'duplicate' })
      assert.equal(await howMany(a), MANY + 1, 'they have come')
      assert.deepEqual(await copies(), [], 'its own copies are removed')
      assert.deepEqual(await a.files(), there, 'the files of the other one are untouched')
      await nothingUnderWay(a, 'after the import')
    } finally {
      await a.close()
      await b.close()
    }
  }))

test('T1 a library that is full: the missing files of a dictionary that is there come back, and a new one is refused before anything is copied', () =>
  withTemp(async (directory) => {
    const { a, downloads, find } = await sharing(directory)
    try {
      const file = path.join(downloads, '甲.mdx')
      const id = await imported(a, file, ['same.css'])
      for (let n = 1; n < MAX_DICTIONARIES; n++) {
        const result = await a.client.call('dictionaries.register', {
          title: `D${n}`,
          files: [{ role: 'mdx', digest: digestOf(`${n}`), size: 1, name: 'd.mdx' }]
        })
        assert.equal(result.kind, 'registered')
      }
      const there = await a.files()
      const another = await onDisk(a, () =>
        a.importFile(path.join(downloads, '乙.mdx'), ['same.css'])
      )
      assert.deepEqual(another.result, { ok: false, code: 'too_many' })
      assert.deepEqual(another.written, [], 'nothing was copied on the way')
      assert.deepEqual(await a.files(), there)
      await nothingUnderWay(a, 'a new one')
      for (const name of MISSING) await rm(await find(name))
      assert.deepEqual(await a.importFile(file, ['same.css']), { ok: false, code: 'duplicate' })
      await works(a, id, '甲')
      assert.deepEqual(await a.files(), there, 'its files, and nothing beside them')
      await nothingUnderWay(a, 'the one that is there')
    } finally {
      await a.close()
    }
  }))
