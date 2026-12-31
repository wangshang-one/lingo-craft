import { createStamper } from './folder-stamps'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { backupDatabase, pruneBackups } from './backup'
import { APPLICATION_ID, latestVersion, migrations as defaultMigrations } from './migrations'
import type { Migration } from './migrations'
import { DatabaseError } from './protocol'
import type { DatabaseStatus } from './protocol'

export interface EngineOptions {
  readonly file: string
  readonly deviceId: string
  readonly backupDirectory: string
  readonly migrations?: readonly Migration[]
  readonly now?: () => Date
  // Only when creating a new file: a computer joining an existing account adopts
  // the account's library id (0074 new-computer flow). Existing files keep theirs.
  readonly newLibraryId?: string
  readonly libraryId?: string
  readonly folderRoot?: string
}

// Owned by the single database thread. Short commands run inside transaction().
export interface DatabaseEngine {
  readonly status: DatabaseStatus
  transaction<T>(work: (db: DatabaseSync) => T): T
  backup(directory: string, keep: number, date?: Date): Promise<string>
  close(): void
}

interface Inspection {
  readonly applicationId: number
  readonly version: number
  readonly objects: number
}

// SQLite can discard a WAL beside a zero-length main file even on a read-only open.
export function emptyMain(file: string) {
  const main = statSync(file, { throwIfNoEntry: false })
  if (main && main.size !== 0) return false
  const wal = statSync(file + '-wal', { throwIfNoEntry: false })
  if (wal && wal.size > 0) throw new DatabaseError('wrong_library')
  return true
}
function inspect(file: string, expected?: string): Inspection | null {
  if (emptyMain(file)) return null

  // Read-only first: an older app must not touch a newer or foreign file.
  let db: DatabaseSync
  try {
    db = new DatabaseSync(file, { readOnly: true })
  } catch {
    throw new DatabaseError('not_lingo_craft_database')
  }
  try {
    const applicationId = Number(db.prepare('PRAGMA application_id').get()?.application_id)
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    const objects = Number(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get()?.n)
    if (!applicationId && !version && !objects) return null
    if (
      expected &&
      db.prepare('SELECT library_id FROM library_meta WHERE singleton=1').get()?.library_id !==
        expected
    )
      throw new DatabaseError('wrong_library')
    return { applicationId, version, objects }
  } catch (error) {
    if (error instanceof DatabaseError) throw error
    throw new DatabaseError('not_lingo_craft_database')
  } finally {
    db.close()
  }
}

function connect(file: string): DatabaseSync {
  const db = new DatabaseSync(file, {
    timeout: 5000,
    enableForeignKeyConstraints: true,
    defensive: true
  })
  try {
    const mode = db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode
    if (mode !== 'wal') throw new Error(`WAL unavailable: ${String(mode)}`)
    db.exec('PRAGMA synchronous = FULL')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export async function openEngine(options: EngineOptions): Promise<DatabaseEngine> {
  if (
    options.libraryId !== undefined &&
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(options.libraryId)
  )
    throw new DatabaseError('wrong_library')
  const list = options.migrations ?? defaultMigrations
  const latest = latestVersion(list)
  const now = options.now ?? (() => new Date())
  const found = inspect(options.file, options.libraryId)
  const fresh = !found
  if (!fresh) {
    if (found.applicationId !== APPLICATION_ID) throw new DatabaseError('not_lingo_craft_database')
    if (found.version > latest)
      throw new DatabaseError('newer_format', `Format ${found.version} needs a newer app`)
    if (found.version < 1) throw new DatabaseError('unrecognized_database')
  }
  mkdirSync(path.dirname(options.file), { recursive: true })
  const db = connect(options.file)
  try {
    if (fresh) {
      inTransaction(db, () => {
        for (const migration of list) migration.up(db)
        db.prepare(
          'INSERT INTO library_meta (singleton, library_id, created_at) VALUES (1, ?, ?)'
        ).run(options.libraryId ?? options.newLibraryId ?? randomUUID(), now().toISOString())
        db.exec('INSERT INTO sync_state (singleton) VALUES (1)')
        db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
        db.exec(`PRAGMA user_version = ${latest}`)
        // The profile can already name this library. A crash before the
        // first pass must not leave a committed database with no binding.
        if (options.folderRoot) db.prepare('UPDATE folder_state SET root=?').run(options.folderRoot)
      })
    } else if (found.version < latest) {
      // A verified copy of the old format is kept before any migration runs.
      await backupDatabase(db, options.backupDirectory, now(), `before-format-${found.version + 1}`)
      for (const migration of list.slice(found.version))
        inTransaction(db, () => {
          migration.up(db)
          db.exec(`PRAGMA user_version = ${migration.version}`)
        })
    }
    const meta = db.prepare('SELECT library_id FROM library_meta WHERE singleton = 1').get()
    if (options.libraryId && meta?.library_id !== options.libraryId)
      throw new DatabaseError('wrong_library')
    if (typeof meta?.library_id !== 'string') throw new DatabaseError('unrecognized_database')
    const status: DatabaseStatus = Object.freeze({
      libraryId: meta.library_id,
      formatVersion: latest,
      deviceId: options.deviceId,
      file: options.file
    })
    const stamp =
      latest >= 18 && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='folder_state'").get()
        ? createStamper(db, now)
        : null
    const root = options.folderRoot
    if (root && !fresh)
      inTransaction(db, () =>
        db.prepare('UPDATE folder_state SET root=? WHERE root IS NOT ?').run(root, root)
      )
    if (stamp) inTransaction(db, stamp)
    let open = true
    return {
      status,
      transaction(work) {
        if (!open) throw new DatabaseError('database_closing')
        return inTransaction(db, () => {
          const result = work(db)
          stamp?.()
          return result
        })
      },
      async backup(directory, keep, date = now()) {
        if (!open) throw new DatabaseError('database_closing')
        const file = await backupDatabase(db, directory, date)
        await pruneBackups(directory, keep)
        return file
      },
      close() {
        if (!open) return
        open = false
        db.close()
      }
    }
  } catch (error) {
    db.close()
    throw error
  }
}
