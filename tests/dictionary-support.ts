import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseClient } from '../src/main/database'
import type { createDictionaryLibrary } from '../src/main/dictionaries/service'

type DictionaryFolder = Parameters<typeof createDictionaryLibrary>[0]['library']

// One folder (0136), decisions 1 and 13: what the tests of dictionaries share.

// "Files of dictionaries lie in Lingo Craft/dictionaries/<dictionary id>/, each
// dictionary in a folder of its own, there under their digest."
export const dictionariesIn = (root: string, _library: string) =>
  path.join(root, 'Lingo Craft', 'dictionaries')
export const STORED = /^[0-9a-f]{64}\.(mdx|mdd|css)$/
// Every file in there, as `<dictionary id>/<name>`.
export async function storedIn(root: string, library: string): Promise<string[]> {
  const directory = dictionariesIn(root, library)
  if (!existsSync(directory)) return []
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .map((file) => file.replaceAll('\\', '/'))
    .sort()
}

type Command = Parameters<DatabaseClient['call']>[0]
// What a test does at a moment of the work. `before` may hand on another input: the database then
// refuses it by itself.
export interface Moments {
  before?(command: Command, input: unknown): Promise<unknown> | unknown
  after?(command: Command, reply: unknown, input: unknown): Promise<unknown> | unknown
  // The service asks whose the folder is.
  asked?(): Promise<unknown> | unknown
}
// The database and the folder as the service of dictionaries gets them. After `end` nothing of it
// reaches either any more, as when the program has ended there; what it had done stays.
export function endable(
  client: DatabaseClient,
  current: DictionaryFolder['current'],
  moments: Moments
) {
  let ended = false
  const over = () => {
    if (ended) throw new Error('The program has ended (test)')
  }
  const database = {
    status: client.status,
    stopped: client.stopped,
    close: () => client.close(),
    async call(command: Command, input: never) {
      over()
      const other = await moments.before?.(command, input)
      over()
      const reply = await client.call(command, (other ?? input) as never)
      await moments.after?.(command, reply, input)
      over()
      return reply
    }
  } as unknown as DatabaseClient
  return {
    database: Promise.resolve(database),
    library: {
      async current(): ReturnType<DictionaryFolder['current']> {
        if (!ended) await moments.asked?.()
        return ended ? { ok: true, library: null } : current()
      }
    },
    end: () => void (ended = true)
  }
}
export const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
  const { error } = console
  console.error = () => undefined
  try {
    return await run()
  } finally {
    console.error = error
  }
}
