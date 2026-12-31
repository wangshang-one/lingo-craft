import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { backupDue, type DatabaseClient } from './database'
import { APP_FOLDER } from './modules/library'

const DAY_MS = 24 * 60 * 60 * 1000
export const FOLDER_BACKUPS_KEPT = 7

// 0074: a verified copy of this computer's database goes into the source folder, so
// it travels with the cloud drive and can be restored without the sync service.
// Each computer writes and prunes only its own subfolder.
export async function backupToSourceFolder(
  client: DatabaseClient,
  root: string,
  now = new Date()
): Promise<string | null> {
  const directory = path.join(root, APP_FOLDER, 'backups', client.status.deviceId)
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })
  if (!backupDue(names, now, DAY_MS)) return null
  return (await client.call('backup', { directory, keep: FOLDER_BACKUPS_KEPT })).file
}
