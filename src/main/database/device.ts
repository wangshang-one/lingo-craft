import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// The device id lives outside the database so that restoring a backup on another
// computer never clones it (0075). It labels the source of changes for sync.
export async function loadDeviceId(file: string): Promise<string> {
  let text: string | null = null
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (text !== null) {
    try {
      const value: unknown = JSON.parse(text)
      if (
        value &&
        typeof value === 'object' &&
        'deviceId' in value &&
        typeof value.deviceId === 'string' &&
        UUID.test(value.deviceId)
      )
        return value.deviceId
    } catch {
      // Fall through: keep the unreadable file for diagnosis, then create a new id.
    }
    await rename(file, `${file}.invalid-${randomUUID()}`)
  }
  const deviceId = randomUUID()
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ deviceId }), { encoding: 'utf8', flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
  return deviceId
}
