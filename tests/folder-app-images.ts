import path from 'node:path'
import { createAttachments } from '../src/main/attachments/service'
import type { DatabaseClient } from '../src/main/database'
import type { Program } from './folder-app-support'

// One folder (0136), package 1b: the service of the images of a program of the tests, put
// together as the main process does it, with its real worker, the real disk and the database.

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)
type Deps = Parameters<typeof createAttachments>[0]
export function imagesOf(program: Program, given: Partial<Deps> = {}) {
  const dataDirectory = path.join(program.userData, 'data')
  const { libraryId } = program.client!.status
  const deps: Deps = {
    database: Promise.resolve(program.client),
    dataDirectory,
    workerFile: path.join(__dirname, '../src/main/attachments/worker.ts'),
    pickImage: async () => null,
    root: async () => (await program.app.status()).root
  }
  return {
    service: createAttachments(
      Object.defineProperties(deps, Object.getOwnPropertyDescriptors(given))
    ),
    root: path.join(dataDirectory, 'attachments', libraryId)
  }
}

// The real database; `before` and `after` stand around each command that a service sends.
export function commandsOf(
  real: DatabaseClient,
  after?: (command: string) => Promise<unknown>,
  before?: (command: string) => Promise<unknown>
) {
  const sent: string[] = []
  const client = new Proxy(real, {
    get(target, name) {
      if (name !== 'call') return Reflect.get(target, name)
      return async (...args: Parameters<DatabaseClient['call']>) => {
        sent.push(args[0])
        await before?.(args[0])
        const result = await target.call(...args)
        await after?.(args[0])
        return result
      }
    }
  })
  return { client, sent }
}
