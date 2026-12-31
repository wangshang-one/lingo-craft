import { Worker } from 'node:worker_threads'
import type { MdictHeader } from '../modules/dictionary'

// Host side of the dictionary thread (0085). The thread holds the opened MDX/MDD
// files; the main process only sends requests. If the thread stops, the next
// use opens the dictionary in a new thread.

export const DICTIONARY_WORKER_TAG = 'dictionaries'

export interface OpenSpec {
  readonly id: string
  readonly mdx: string
  readonly mdds: readonly string[]
}

export type DictionaryRequest =
  | { readonly type: 'inspect'; readonly file: string }
  | { readonly type: 'open'; readonly spec: OpenSpec }
  | { readonly type: 'close'; readonly id: string }
  | {
      readonly type: 'lookup'
      readonly ids: readonly string[]
      readonly keys: readonly string[]
      readonly limit: number
    }
  | { readonly type: 'resource'; readonly id: string; readonly path: string }
  | { readonly type: 'first'; readonly id: string }

export interface DictionaryResults {
  readonly id: string
  readonly entries: readonly { readonly key: string; readonly html: string }[]
  readonly error?: string
}

export type InspectResult =
  | { readonly ok: true; readonly header: MdictHeader; readonly keyCount: number }
  | { readonly ok: false; readonly problem: string }

interface Replies {
  inspect: InspectResult
  open: { ok: boolean; problem?: string }
  close: null
  lookup: readonly DictionaryResults[]
  resource: Uint8Array | null
  first: { key: string; html: string } | null
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void }

export function createDictionaryWorker(workerFile: string) {
  let worker: Worker | null = null
  let next = 0
  const pending = new Map<number, Pending>()
  const opened = new Set<string>()

  function start(): Worker {
    if (worker) return worker
    const current = new Worker(workerFile, { workerData: { lingoCraft: DICTIONARY_WORKER_TAG } })
    worker = current
    current.on(
      'message',
      (message: { id: number; ok: boolean; value?: unknown; error?: string }) => {
        const request = pending.get(message.id)
        if (!request) return
        pending.delete(message.id)
        if (message.ok) request.resolve(message.value)
        else request.reject(new Error(message.error ?? 'dictionary worker error'))
      }
    )
    const stopped = (error: Error) => {
      if (worker !== current) return
      worker = null
      opened.clear()
      for (const request of pending.values()) request.reject(error)
      pending.clear()
    }
    current.on('error', stopped)
    current.on('exit', (code) => stopped(new Error(`dictionary worker exited ${code}`)))
    return current
  }

  function send<T extends DictionaryRequest>(
    target: Worker,
    request: T
  ): Promise<Replies[T['type']]> {
    const id = ++next
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      target.postMessage({ id, request })
    })
  }

  return {
    call<T extends DictionaryRequest>(request: T): Promise<Replies[T['type']]> {
      if (request.type === 'open') {
        const id = request.spec.id
        const current = start()
        opened.add(id)
        return send(current, request).then(
          (result) => {
            if (!(result as Replies['open']).ok) opened.delete(id)
            return result
          },
          (error) => {
            opened.delete(id)
            throw error
          }
        )
      }
      if (request.type === 'close') opened.delete(request.id)
      return send(start(), request)
    },
    isOpen: (id: string) => opened.has(id),
    // Dictionaries open in the thread now (0108: closed when no longer in use).
    openIds: (): string[] => [...opened.keys()],
    async stop(): Promise<void> {
      opened.clear()
      const current = worker
      worker = null
      await current?.terminate()
    }
  }
}

export type DictionaryWorker = ReturnType<typeof createDictionaryWorker>
