import { Worker } from 'node:worker_threads'
import { validAnalysisText } from '../modules/japanese'
import type { JapaneseAnalysis } from '../../shared/contracts/dictionary'

export function createJapaneseWorker(workerFile: string, dictionaryPath: string) {
  let worker: Worker | null = null
  let stopped = false
  let next = 0
  const pending = new Map<
    number,
    { resolve(value: JapaneseAnalysis): void; timer: ReturnType<typeof setTimeout> }
  >()
  function fail(current: Worker) {
    if (worker !== current) return
    worker = null
    for (const item of pending.values()) {
      clearTimeout(item.timer)
      item.resolve({ ok: false, code: 'unavailable' })
    }
    pending.clear()
  }
  function start(): Worker {
    if (worker) return worker
    const current = new Worker(workerFile, {
      workerData: { lingoCraft: 'japanese-analysis', dictionaryPath }
    })
    worker = current
    current.on('message', (message: { id: number; result: JapaneseAnalysis }) => {
      const item = pending.get(message.id)
      if (!item) return
      pending.delete(message.id)
      clearTimeout(item.timer)
      item.resolve(message.result)
    })
    current.on('error', () => fail(current))
    current.on('exit', () => fail(current))
    return current
  }
  return {
    analyze(text: string): Promise<JapaneseAnalysis> {
      if (!validAnalysisText(text)) return Promise.resolve({ ok: false, code: 'invalid_text' })
      if (stopped) return Promise.resolve({ ok: false, code: 'unavailable' })
      if (pending.size >= 8) return Promise.resolve({ ok: false, code: 'busy' })
      const id = ++next
      return new Promise((resolve) => {
        const current = start()
        const timer = setTimeout(() => {
          fail(current)
          void current.terminate()
        }, 15000)
        pending.set(id, { resolve, timer })
        current.postMessage({ id, text })
      })
    },
    async close() {
      stopped = true
      const current = worker
      if (current) {
        fail(current)
        await current.terminate()
      }
    }
  }
}
