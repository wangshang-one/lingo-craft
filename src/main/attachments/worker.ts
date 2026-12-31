import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { prepareFile } from './files'
if (!isMainThread && workerData?.tag === 'note-attachments') {
  const work = prepareFile(workerData.input)
  void work.then(
    (value) => parentPort!.postMessage({ ok: true, value }),
    (error) =>
      parentPort!.postMessage({
        ok: false,
        code: error instanceof Error ? error.message : 'failed'
      })
  )
}
