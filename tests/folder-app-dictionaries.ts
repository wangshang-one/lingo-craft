import assert from 'node:assert/strict'
import path from 'node:path'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import { handle } from '../src/main/dictionaries/worker'
import type { DictionaryRequest, DictionaryWorker } from '../src/main/dictionaries/worker-client'
import { scanLibrary } from '../src/main/modules/library'
import type { LibraryResult } from '../src/shared/contracts/library'
import { endable, type Moments } from './dictionary-support'
import { say, type Program } from './folder-app-support'
import { put, treeOf } from './folder-support'
import { makeDictionary } from './mdict-fixtures.mjs'

// One folder (0136), package 1b: the service of dictionaries beside the program of the tests.

// `asked` stands before each such question: the moment at which a test exchanges the folder.
export const folderOf = (mayWrite: () => Promise<string | null>, asked?: () => Promise<void>) => {
  const current = async (): Promise<LibraryResult> => {
    await asked?.()
    const root = await mayWrite()
    return { ok: true, library: root ? await scanLibrary(root) : null }
  }
  return { current, known: current, refresh: current }
}

// Decision 1: the files of dictionaries lie in the folder of their library, each dictionary in a
// folder of its own.
export const DICTIONARIES = /^Lingo Craft\/dictionaries\/(?!index\/)/
export function threadHere(): DictionaryWorker {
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
// The service with the real database. At a moment of its work a test exchanges the folder, or lets
// the program end.
export async function dictionariesOf(
  program: Program,
  moments: Moments = {},
  worker: DictionaryWorker = threadHere()
) {
  const downloads = path.join(program.directory, 'Downloads')
  const mdx = path.join(downloads, '甲.mdx')
  await put(mdx, makeDictionary([{ key: '甲', body: '<p>甲 の説明</p>' }]).bytes)
  await put(path.join(downloads, 'look.css'), '.d { color: rgb(9, 9, 9) }')
  const { current } = folderOf(program.app.mayWrite)
  const { end, ...stands } = endable(program.db, current, moments)

  const service = createDictionaryLibrary({
    ...stands,
    worker,
    pickMdx: async () => mdx
  })
  async function propose() {
    const proposal = await service.proposeImport()
    assert.ok(proposal.ok, say(proposal))
    return proposal.token
  }
  return {
    service,
    worker,
    end,
    // Closes what a lookup has opened: Windows removes no file that is open.
    stop: () => worker.stop(),
    propose,
    async import() {
      const result = await service.confirmImport(await propose(), ['look.css'])
      assert.ok(result.ok, say(result))
      return result.id
    },
    files: async (root: string) =>
      [...(await treeOf(root)).keys()].filter((file) => DICTIONARIES.test(file))
  }
}
