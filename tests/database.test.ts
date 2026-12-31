import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { MessageChannel } from 'node:worker_threads'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openEngine } from '../src/main/database/connection'
import type { EngineOptions } from '../src/main/database/connection'
import { APPLICATION_ID, migrations, SYNC_COLUMNS } from '../src/main/database/migrations'
import type { Migration } from '../src/main/database/migrations'
import { connectDatabase, DatabaseError, loadDeviceId } from '../src/main/database'
import { serveDatabase } from '../src/main/database/worker'
import type { ServerPort } from '../src/main/database/worker'

// 0076 two-layer tests: database logic runs in plain Node with node:sqlite.
const DEVICE = '00000000-0000-4000-8000-000000000001'

// A sample next format: a synchronizable table using the shared sync columns.
const NEXT = migrations.length + 1
const sampleNext: Migration = {
  version: NEXT,
  up(db) {
    db.exec(
      `CREATE TABLE sample_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, ${SYNC_COLUMNS}) STRICT`
    )
  }
}

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-db-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function options(directory: string, extra: Partial<EngineOptions> = {}): EngineOptions {
  return {
    file: path.join(directory, 'data', 'library.sqlite'),
    deviceId: DEVICE,
    backupDirectory: path.join(directory, 'data', 'backups'),
    ...extra
  }
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof DatabaseError, String(error))
    assert.equal(error.code, code)
    return true
  })
}

test('a new library is created once with identity, format marker, WAL and foreign keys', () =>
  withDirectory(async (directory) => {
    const first = await openEngine(options(directory))
    assert.equal(first.status.formatVersion, migrations.length)
    assert.match(first.status.libraryId, /^[0-9a-f-]{36}$/)
    assert.equal(first.status.deviceId, DEVICE)
    first.transaction((db) => {
      assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal')
      assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1)
      assert.equal(db.prepare('PRAGMA synchronous').get()?.synchronous, 2)
      const folder = db.prepare('SELECT computer, last, root FROM folder_state').get()
      assert.match(String(folder?.computer), /^[0-9a-f-]{36}$/)
      assert.equal(folder?.last, '')
      assert.equal(folder?.root, null)
      assert.equal(db.prepare('SELECT pull_cursor FROM sync_state').get()?.pull_cursor, 0)
    })
    first.close()
    const second = await openEngine(options(directory))
    assert.equal(second.status.libraryId, first.status.libraryId)
    second.close()
    const raw = new DatabaseSync(options(directory).file, { readOnly: true })
    assert.equal(raw.prepare('PRAGMA application_id').get()?.application_id, APPLICATION_ID)
    assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, migrations.length)
    raw.close()
  }))

test('an older format is backed up, then upgraded step by step', () =>
  withDirectory(async (directory) => {
    const old = await openEngine(options(directory))
    old.close()
    const upgraded = await openEngine(
      options(directory, { migrations: [...migrations, sampleNext] })
    )
    assert.equal(upgraded.status.formatVersion, NEXT)
    upgraded.transaction((db) =>
      db
        .prepare(
          `INSERT INTO sample_items (id, title, change_id, dirty, device_id, updated_at, format_version)
           VALUES ('a', 'kept', 'c1', 1, ?, '2026-11-13T00:00:00Z', 1)`
        )
        .run(DEVICE)
    )
    upgraded.close()
    const backups = await readdir(options(directory).backupDirectory)
    assert.equal(backups.length, 1)
    assert.ok(backups[0].startsWith(`before-format-${NEXT}-`), backups[0])
    const copy = new DatabaseSync(path.join(options(directory).backupDirectory, backups[0]), {
      readOnly: true
    })
    assert.equal(copy.prepare('PRAGMA user_version').get()?.user_version, migrations.length)
    copy.close()
  }))

test('an older app refuses a newer format without changing the file', () =>
  withDirectory(async (directory) => {
    const newer = await openEngine(options(directory, { migrations: [...migrations, sampleNext] }))
    newer.close()
    const file = options(directory).file
    const before = await readFile(file)
    await rejectsWith(openEngine(options(directory)), 'newer_format')
    assert.deepEqual(await readFile(file), before)
  }))

test('foreign or unrecognized files are refused and left untouched', () =>
  withDirectory(async (directory) => {
    const file = options(directory).file
    // Another program's SQLite database.
    const other = path.join(directory, 'other.sqlite')
    const db = new DatabaseSync(other)
    db.exec('CREATE TABLE t (x)')
    db.close()
    const otherBytes = await readFile(other)
    await rejectsWith(openEngine(options(directory, { file: other })), 'not_lingo_craft_database')
    assert.deepEqual(await readFile(other), otherBytes)
    // Not a database at all.
    const text = path.join(directory, 'notes.txt')
    await writeFile(text, 'plain text, not sqlite '.repeat(20))
    await rejectsWith(openEngine(options(directory, { file: text })), 'not_lingo_craft_database')
    assert.equal(await readFile(text, 'utf8'), 'plain text, not sqlite '.repeat(20))
    // Our marker without a format version is not guessed at.
    const marked = path.join(directory, 'marked.sqlite')
    const m = new DatabaseSync(marked)
    m.exec(`PRAGMA application_id = ${APPLICATION_ID}; CREATE TABLE t (x)`)
    m.close()
    await rejectsWith(openEngine(options(directory, { file: marked })), 'unrecognized_database')
    // A zero-byte file left by an interrupted first start is initialized normally.
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
    const fresh = await openEngine(options(directory))
    assert.equal(fresh.status.formatVersion, migrations.length)
    fresh.close()
  }))

test('a failing transaction rolls back completely', () =>
  withDirectory(async (directory) => {
    const engine = await openEngine(options(directory, { migrations: [...migrations, sampleNext] }))
    const insert = `INSERT INTO sample_items (id, title, change_id, dirty, device_id, updated_at, format_version)
                    VALUES (?, 't', 'c', 1, ?, 'now', 1)`
    assert.throws(() =>
      engine.transaction((db) => {
        db.prepare(insert).run('first', DEVICE)
        db.prepare(insert).run('first', DEVICE) // duplicate key
      })
    )
    engine.transaction((db) =>
      assert.equal(db.prepare('SELECT count(*) AS n FROM sample_items').get()?.n, 0)
    )
    engine.close()
  }))

test('online backups are complete, restorable, and pruned to the newest copies', () =>
  withDirectory(async (directory) => {
    let tick = Date.parse('2026-11-13T00:00:00Z')
    const engine = await openEngine(
      options(directory, {
        migrations: [...migrations, sampleNext],
        now: () => new Date((tick += 1000))
      })
    )
    engine.transaction((db) =>
      db
        .prepare(
          `INSERT INTO sample_items (id, title, change_id, dirty, device_id, updated_at, format_version)
           VALUES ('n1', '笔记', 'c1', 1, ?, 'now', 1)`
        )
        .run(DEVICE)
    )
    const folder = path.join(directory, 'cloud', 'backups')
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'unrelated.txt'), 'x')
    const files: string[] = []
    for (let i = 0; i < 4; i++) files.push(await engine.backup(folder, 2))
    const left = (await readdir(folder)).sort()
    assert.deepEqual(
      left,
      [...files.slice(2).map((file) => path.basename(file)), 'unrelated.txt'].sort()
    )
    assert.ok(left.every((name) => !name.endsWith('.partial')))
    engine.close()
    // Restoring = opening a copy of a backup as the library file.
    const restored = path.join(directory, 'restored', 'library.sqlite')
    await mkdir(path.dirname(restored), { recursive: true })
    await copyFile(files[3], restored)
    const reopened = await openEngine(
      options(directory, { file: restored, migrations: [...migrations, sampleNext] })
    )
    assert.equal(reopened.status.libraryId, engine.status.libraryId)
    reopened.transaction((db) =>
      assert.equal(
        db.prepare("SELECT title FROM sample_items WHERE id = 'n1'").get()?.title,
        '笔记'
      )
    )
    reopened.close()
    await rejectsWith(
      engine.backup(folder, 2).then(() => undefined),
      'database_closing'
    )
  }))

test('the thread protocol serializes commands, reports errors and closes cleanly', () =>
  withDirectory(async (directory) => {
    const engine = await openEngine(options(directory))
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engine)
    const closed = once(port1, 'close')
    const client = connectDatabase(port1, engine.status, closed)
    assert.deepEqual(await client.call('status', null), engine.status)
    const folder = path.join(directory, 'backups')
    const [a, b] = await Promise.all([
      client.call('backup', { directory: folder, keep: 5 }),
      client.call('backup', { directory: folder, keep: 5 })
    ])
    assert.notEqual(a.file, b.file)
    await rejectsWith(client.call('backup', { directory: 'relative', keep: 5 }), 'invalid_request')
    await rejectsWith(client.call('backup', { directory: folder, keep: 0 }), 'invalid_request')
    await rejectsWith(client.call('drop' as 'status', null), 'unknown_command')
    await rejectsWith(client.call('constructor' as 'status', null), 'unknown_command')
    const pending = client.call('status', null)
    const closing = client.close()
    await rejectsWith(client.call('status', null), 'database_closing')
    assert.deepEqual(await pending, engine.status)
    await closing
    await client.stopped
    await rejectsWith(client.call('status', null), 'database_stopped')
    // The engine really released the file: it can be reopened elsewhere.
    const again = await openEngine(options(directory))
    again.close()
  }))

test('a stopped thread fails waiting calls instead of leaving them hanging', () =>
  withDirectory(async (directory) => {
    const engine = await openEngine(options(directory))
    const { port1 } = new MessageChannel()
    let stop!: () => void
    const exited = new Promise<void>((resolve) => (stop = resolve))
    // No server: the call can only finish when the thread is reported stopped.
    const client = connectDatabase(port1, engine.status, exited)
    const waiting = client.call('status', null)
    stop()
    await rejectsWith(waiting, 'database_stopped')
    port1.close()
    engine.close()
  }))

test('device id is stable, kept outside the database, and recreated if unreadable', () =>
  withDirectory(async (directory) => {
    const file = path.join(directory, 'device.json')
    const id = await loadDeviceId(file)
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.equal(await loadDeviceId(file), id)
    await writeFile(file, '{broken')
    const replaced = await loadDeviceId(file)
    assert.notEqual(replaced, id)
    const names = await readdir(directory)
    assert.ok(names.some((name) => name.startsWith('device.json.invalid-')))
    assert.ok(!names.some((name) => name.endsWith('.tmp')))
  }))
