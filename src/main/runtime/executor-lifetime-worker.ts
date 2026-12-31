import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { createConnection } from 'node:net'
import {
  lifetimeFrame,
  lifetimeFrames,
  lifetimeSequence,
  validateLifetimeDescriptor
} from './lifetime-protocol'
import type { ExecutorLifetimeDescriptor } from './lifetime-protocol'

if (isMainThread || !parentPort) throw new Error('Executor lifetime worker entry only')
const descriptor = workerData.descriptor as ExecutorLifetimeDescriptor
const shared = new Int32Array(workerData.state as SharedArrayBuffer)
validateLifetimeDescriptor(descriptor)
let stopping = false,
  sequence = 0,
  acknowledged = 0
let lastProgress = performance.now()
function stop() {
  if (stopping) return
  stopping = true
  if (Atomics.load(shared, 0) === 2) return // Resources closed; bounded normal exit underway.
  Atomics.store(shared, 0, 2)
  // Worker and executor share a process. Kill ONLY this process, even if its
  // main event loop is blocked in sqlite3_step. No remotely supplied PID.
  process.kill(process.pid, 'SIGKILL')
}
const socket = createConnection(descriptor.pipe)
socket.setEncoding('utf8')
function ping() {
  if (sequence !== acknowledged) return
  if (sequence >= Number.MAX_SAFE_INTEGER) {
    stop()
    return
  }
  socket.write(lifetimeFrame(descriptor, ++sequence))
}
socket.once('connect', ping)
const consume = lifetimeFrames((frame) => {
  const incoming = lifetimeSequence(descriptor, frame)
  if (incoming !== sequence || incoming <= acknowledged) {
    stop()
    return
  }
  acknowledged = incoming
  lastProgress = performance.now()
  if (Atomics.load(shared, 0) === 0) {
    Atomics.store(shared, 0, 1)
    parentPort!.postMessage('ready')
  }
})
socket.on('data', (chunk: string) => {
  try {
    consume(chunk)
  } catch {
    stop()
  }
})
socket.on('end', stop)
socket.on('close', stop)
socket.on('error', stop)
setInterval(() => {
  const budget = acknowledged ? descriptor.timeoutMs : descriptor.startupMs
  if (performance.now() - lastProgress >= budget) {
    stop()
    return
  }
  if (socket.readyState === 'open') ping()
}, descriptor.heartbeatMs)
