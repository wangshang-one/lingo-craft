import { Worker } from 'node:worker_threads'
import type { BuildResult } from './pack-file'

// Host side of the conversion thread (0084): runs one build from the built
// worker file and reports progress. The thread holds no library database connection.

export interface BuildInput {
  readonly source: string
  readonly output: string
  readonly sourceDigest: string
}

export type BuildMessage =
  | { readonly type: 'progress'; readonly entries: number }
  | { readonly type: 'done'; readonly result: BuildResult }
  | { readonly type: 'error'; readonly message: string }

export const WORKER_TAG = 'language-pack'

export function buildInWorker(workerFile: string) {
  return (input: BuildInput, onProgress: (entries: number) => void): Promise<BuildResult> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(workerFile, { workerData: { lingoCraft: WORKER_TAG, input } })
      let settled = false
      const settle = (action: () => void) => {
        if (settled) return
        settled = true
        action()
      }
      worker.on('message', (message: BuildMessage) => {
        if (message.type === 'progress') return onProgress(message.entries)
        void worker.terminate()
        settle(() =>
          message.type === 'done' ? resolve(message.result) : reject(new Error(message.message))
        )
      })
      worker.on('error', (error) => settle(() => reject(error)))
      worker.on('exit', (code) =>
        settle(() => reject(new Error(`language pack worker exited ${code}`)))
      )
    })
}
