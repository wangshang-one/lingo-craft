import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// Small JSON files the host keeps in userData (speech 0088, AI 0091).
// Writes go to a temporary file first, then replace the old one.
//
// On Windows a file that something else has open for a moment (another read of the
// same file, an antivirus or search indexer) cannot be read or replaced right then
// (EPERM, EACCES, EBUSY). Both are retried briefly. A file that stays unreadable is
// an error, never "empty": saving after an empty read would wipe the other settings
// in it (0114 review). Owners of sensitive settings can also reject invalid JSON.

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
// At most this many tries, waiting 15 ms more each time (under 0.7 s in all).
export const BUSY_TRIES = 10

export async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !BUSY.has(code) || attempt >= BUSY_TRIES) throw error
      await new Promise((resolve) => setTimeout(resolve, 15 * attempt))
    }
  }
}

export async function readJson(
  file: string,
  rejectCorruption = false
): Promise<Record<string, unknown>> {
  let text: string
  try {
    text = await whenFree(() => fs.readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>
  } catch {
    // Report the file name only, as the content may include secrets.
  }
  if (rejectCorruption) throw new Error(`Invalid settings file: ${path.basename(file)}`)
  console.error('Settings file unreadable', path.basename(file))
  return {}
}

export async function writeAtomic(
  file: string,
  data: string | Uint8Array,
  beforeReplace?: () => void
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    // Owner-only where the system supports it (OpenAI asks this for tokens).
    await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await whenFree(() => {
      beforeReplace?.()
      return fs.rename(temporary, file)
    })
  } finally {
    await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

// One change at a time per store, so concurrent saves do not lose each other.
export function serialQueue() {
  let queue: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }
}
