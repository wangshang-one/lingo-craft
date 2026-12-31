import { backup, DatabaseSync } from 'node:sqlite'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { APPLICATION_ID } from './migrations'
import { DatabaseError } from './protocol'

const BACKUP_NAME = /^lingo-craft-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/

function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
}

// Online backup of the open connection. The copy is written under a temporary
// name, verified, then renamed, so a visible backup is always complete.
export async function backupDatabase(
  source: DatabaseSync,
  directory: string,
  now: Date,
  prefix = 'lingo-craft'
): Promise<string> {
  if (!path.isAbsolute(directory))
    throw new DatabaseError('invalid_request', 'Backup directory must be absolute')
  await mkdir(directory, { recursive: true })
  const name = `${prefix}-${stamp(now)}-${randomUUID().slice(0, 8)}.sqlite`
  const finalPath = path.join(directory, name)
  // Leave space for SQLite's journal suffix under long Windows profile paths.
  const partial = path.join(directory, randomUUID().slice(0, 12) + '.tmp')
  try {
    await backup(source, partial)
    // The copy inherits WAL mode. Switch it to a self-contained single file so no
    // -wal/-shm side files appear next to backups (they may live in a cloud folder).
    const copy = new DatabaseSync(partial)
    try {
      if (copy.prepare('PRAGMA journal_mode = DELETE').get()?.journal_mode !== 'delete')
        throw new Error('Backup could not leave WAL mode')
    } finally {
      copy.close()
    }
    verifyBackup(partial)
    await rename(partial, finalPath)
    return finalPath
  } catch (error) {
    for (const suffix of ['', '-wal', '-shm', '-journal'])
      await rm(`${partial}${suffix}`, { force: true })
    if (error instanceof DatabaseError) throw error
    throw new DatabaseError('backup_failed', error instanceof Error ? error.message : String(error))
  }
}

export function verifyBackup(file: string): void {
  const copy = new DatabaseSync(file, { readOnly: true })
  try {
    const appId = copy.prepare('PRAGMA application_id').get()?.application_id
    const check = copy.prepare('PRAGMA quick_check').get()?.quick_check
    const meta = copy.prepare('SELECT count(*) AS n FROM library_meta').get()?.n
    if (appId !== APPLICATION_ID || check !== 'ok' || meta !== 1)
      throw new DatabaseError('backup_failed', 'Backup verification failed')
  } finally {
    copy.close()
  }
}

// Whether the newest regular backup among `names` is older than `intervalMs`.
export function backupDue(names: readonly string[], now: Date, intervalMs: number): boolean {
  const stamps = names
    .filter((name) => BACKUP_NAME.test(name))
    .map((name) => {
      const s = name.slice('lingo-craft-'.length, 'lingo-craft-'.length + 16)
      return Date.UTC(
        +s.slice(0, 4),
        +s.slice(4, 6) - 1,
        +s.slice(6, 8),
        +s.slice(9, 11),
        +s.slice(11, 13),
        +s.slice(13, 15)
      )
    })
  return !stamps.length || now.getTime() - Math.max(...stamps) >= intervalMs
}

// Keeps the newest `keep` regular backups; other files in the folder are untouched.
export async function pruneBackups(directory: string, keep: number): Promise<void> {
  const names = (await readdir(directory)).filter((name) => BACKUP_NAME.test(name)).sort()
  for (const name of names.slice(0, Math.max(0, names.length - keep)))
    await rm(path.join(directory, name), { force: true })
}
