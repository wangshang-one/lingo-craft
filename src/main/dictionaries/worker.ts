import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { MdictError, openMdictFile, type MdictFile } from './mdict-file'
import {
  DICTIONARY_WORKER_TAG,
  type DictionaryRequest,
  type DictionaryResults,
  type InspectResult
} from './worker-client'

// Thread entry for MDX/MDD dictionaries (0085). It holds no connection to the
// library database and reads only the files the host names.

interface Opened {
  readonly mdx: MdictFile
  readonly mdds: readonly MdictFile[]
}

const dictionaries = new Map<string, Opened>()
const problem = (error: unknown) => (error instanceof MdictError ? error.problem : 'unreadable')

function close(id: string): void {
  const current = dictionaries.get(id)
  dictionaries.delete(id)
  if (current) {
    current.mdx.close()
    for (const mdd of current.mdds) mdd.close()
  }
}

// Exported so tests can run the same handling without a thread.
export function handle(request: DictionaryRequest): unknown {
  switch (request.type) {
    case 'inspect': {
      try {
        const file = openMdictFile(request.file)
        const result: InspectResult = { ok: true, header: file.header, keyCount: file.keyCount }
        file.close()
        return result
      } catch (error) {
        return { ok: false, problem: problem(error) } satisfies InspectResult
      }
    }
    case 'open': {
      close(request.spec.id)
      const files: MdictFile[] = []
      try {
        const mdx = openMdictFile(request.spec.mdx)
        files.push(mdx)
        if (mdx.header.kind !== 'mdx') throw new MdictError('not_mdict')
        const mdds = request.spec.mdds.map((path) => {
          const mdd = openMdictFile(path)
          files.push(mdd)
          if (mdd.header.kind !== 'mdd') throw new MdictError('not_mdict')
          return mdd
        })
        dictionaries.set(request.spec.id, { mdx, mdds })
        return { ok: true }
      } catch (error) {
        for (const file of files) file.close()
        return { ok: false, problem: problem(error) }
      }
    }
    case 'close':
      close(request.id)
      return null
    case 'lookup': {
      const results: DictionaryResults[] = []
      for (const id of request.ids) {
        const current = dictionaries.get(id)
        if (!current) continue
        const seen = new Set<string>()
        const entries: { key: string; html: string }[] = []
        try {
          for (const key of request.keys) {
            for (const entry of current.mdx.lookup(key, request.limit)) {
              const identity = `${entry.key}\u0000${entry.html}`
              if (seen.has(identity)) continue
              seen.add(identity)
              entries.push(entry)
            }
            if (entries.length >= request.limit) break
          }
          results.push({ id, entries: entries.slice(0, request.limit) })
        } catch (error) {
          results.push({ id, entries: [], error: problem(error) })
        }
      }
      return results
    }
    case 'first': {
      const current = dictionaries.get(request.id)
      if (!current) return null
      try {
        return current.mdx.first()
      } catch {
        return null
      }
    }
    case 'resource': {
      const current = dictionaries.get(request.id)
      if (!current) return null
      for (const mdd of current.mdds) {
        const bytes = mdd.resource(request.path)
        if (bytes) return bytes
      }
      return null
    }
  }
}

const data = workerData as { lingoCraft?: string } | null
if (!isMainThread && parentPort && data?.lingoCraft === DICTIONARY_WORKER_TAG) {
  const port = parentPort
  port.on('message', ({ id, request }: { id: number; request: DictionaryRequest }) => {
    try {
      port.postMessage({ id, ok: true, value: handle(request) })
    } catch (error) {
      port.postMessage({ id, ok: false, error: String((error as Error)?.message ?? error) })
    }
  })
}
