import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { buildPackFile } from './pack-file'
import { WORKER_TAG, type BuildInput, type BuildMessage } from './worker-runner'

// Thread entry for converting JMdict (0084). Converting takes seconds of CPU, so it
// runs here: the app stays responsive and the thread can be stopped at any time.
const data = workerData as { lingoCraft?: string; input?: BuildInput } | null
if (!isMainThread && parentPort && data?.lingoCraft === WORKER_TAG && data.input) {
  const port = parentPort
  const input = data.input
  const send = (message: BuildMessage) => port.postMessage(message)
  buildPackFile(input.source, input.output, { sourceDigest: input.sourceDigest }, (entries) =>
    send({ type: 'progress', entries })
  ).then(
    (result) => send({ type: 'done', result }),
    (error: unknown) => send({ type: 'error', message: String((error as Error)?.message ?? error) })
  )
}
