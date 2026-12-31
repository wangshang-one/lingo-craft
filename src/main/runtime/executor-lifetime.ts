import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import type { Socket } from 'node:net'
import type { ChildProcess } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import type { LibraryExecutorExit } from '../use-cases/library-lifecycle'
import {
  lifetimeFrame,
  lifetimeFrames,
  lifetimeSequence,
  validateLifetimeDescriptor
} from './lifetime-protocol'
import type { ExecutorLifetimeDescriptor } from './lifetime-protocol'

// One host per owned process. Loss only requests termination; actual ChildProcess
// exit is the native process receipt; stream close can lag IPC disconnection.
// No PID lookup, operation replay or DB access.
export async function createExecutorLifetimeHost(options: {
  readonly libraryId: string
  readonly executorId: string
  readonly heartbeatMs: number
  readonly timeoutMs: number
  readonly startupMs: number
}) {
  if (process.platform !== 'win32') throw new Error('Windows lifetime pipe adapter required')
  const descriptor: ExecutorLifetimeDescriptor = Object.freeze({
    ...options,
    version: 1,
    pipe: `\\\\.\\pipe\\lingo-craft-lifetime-${randomUUID()}`,
    secret: randomBytes(32).toString('hex')
  })
  validateLifetimeDescriptor(descriptor)
  const sockets = new Set<Socket>()
  let peer: Socket | undefined, owned: ChildProcess | undefined
  let lost: string | undefined,
    exited = false,
    sequence = 0
  let lastProgress = performance.now()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let expectedExit = false
  let stopDeadline: ReturnType<typeof setTimeout> | undefined
  function lose(reason: string) {
    if (lost || exited) return
    lost = reason
    clearTimeout(deadline)
    for (const socket of sockets) socket.destroy()
    // The held child object is trusted; a timeout never releases its library.
    if (!expectedExit) owned?.kill('SIGKILL')
  }
  function arm(duration: number) {
    clearTimeout(deadline)
    deadline = setTimeout(() => {
      const remaining = duration - (performance.now() - lastProgress)
      if (remaining > 0) {
        deadline = setTimeout(() => lose('lifetime_expired'), remaining)
        return
      }
      lose(peer ? 'watchdog_unresponsive' : 'watchdog_startup_timeout')
    }, duration)
  }
  const server = createServer((socket) => {
    if (lost || exited || sockets.size >= 8) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socket.setEncoding('utf8')
    const handshake = setTimeout(() => socket.destroy(), descriptor.timeoutMs)
    const consume = lifetimeFrames((frame) => {
      // ChildProcess.connected changes immediately on local disconnect; its
      // disconnect EVENT can lag while the executor is blocked in native code.
      if (owned && !owned.connected) {
        lose('executor_ipc_disconnected')
        return
      }
      const incoming = lifetimeSequence(descriptor, frame)
      if (peer && peer !== socket) throw new Error('Duplicate watchdog')
      if (incoming !== sequence + 1) throw new Error('Stale heartbeat')
      peer = socket
      sequence = incoming
      clearTimeout(handshake)
      lastProgress = performance.now()
      arm(descriptor.timeoutMs)
      socket.write(lifetimeFrame(descriptor, sequence))
    })
    socket.on('data', (chunk: string) => {
      try {
        consume(chunk)
      } catch {
        if (peer === socket) lose('watchdog_protocol_failed')
        else socket.destroy()
      }
    })
    socket.on('error', () => {
      if (peer === socket) lose('watchdog_connection_failed')
    })
    socket.once('close', () => {
      clearTimeout(handshake)
      sockets.delete(socket)
      if (peer === socket) lose('watchdog_disconnected')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(descriptor.pipe, resolve)
  })
  server.on('error', () => lose('lifetime_host_failed'))
  arm(descriptor.startupMs)
  let closed: Promise<void> | undefined
  function closeTransport() {
    return (closed ??= new Promise<void>((resolve, reject) => {
      clearTimeout(deadline)
      for (const socket of sockets) socket.destroy()
      server.close((error) => (error ? reject(error) : resolve()))
    }))
  }
  function bind(child: ChildProcess) {
    if (owned || exited) throw new Error('Lifetime host already bound or closed')
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error('Cannot bind an already exited child')
    owned = child
    const startup = setTimeout(() => lose('executor_startup_timeout'), descriptor.startupMs)
    const exit = new Promise<LibraryExecutorExit>((resolve, reject) => {
      // Spawn failure has no running child; its close is the fallback receipt.
      let spawnFailed = false
      child.once('error', () => {
        spawnFailed = child.pid === undefined
        lose(spawnFailed ? 'executor_startup_failed' : 'executor_control_failed')
      })
      child.once('disconnect', () => lose('executor_ipc_disconnected'))
      function observedExit() {
        if (exited) return
        clearTimeout(startup)
        clearTimeout(stopDeadline)
        exited = true
        const receipt = Object.freeze({
          libraryId: descriptor.libraryId,
          executorId: descriptor.executorId,
          receiptId: `held-child-exit-${randomUUID()}`
        })
        closeTransport().then(() => resolve(receipt), reject)
      }
      child.once('exit', observedExit)
      child.once('close', () => {
        if (spawnFailed) observedExit()
      })
    })
    if (lost) child.kill('SIGKILL')
    return {
      exit,
      markReady: () => {
        if (!peer || lost || exited) throw new Error('Executor is not supervised and live')
        clearTimeout(startup)
      },
      // Called after the host seals admission and requests normal stop. It
      // permits teardown ordering, never release; a separate finite deadline
      // still kills a hung child and actual exit is always required.
      expectExitAfterStop: () => {
        if (lost || exited || expectedExit) return
        expectedExit = true
        stopDeadline = setTimeout(() => {
          lose('executor_stop_timeout')
          child.kill('SIGKILL')
        }, descriptor.timeoutMs)
      }
    }
  }
  return {
    descriptor,
    bind,
    state: () =>
      Object.freeze({
        connected: !!peer && !peer.destroyed && !lost && !exited,
        lost: lost ?? null,
        exitConfirmed: exited
      }),
    // For an unbound failed launch only. A bound executor is always awaited.
    abandonBeforeSpawn: async () => {
      if (owned) throw new Error('Cannot abandon an owned executor')
      exited = true
      await closeTransport()
    }
  }
}

// Called INSIDE the dedicated executor before it acquires library resources.
// Entrypoint is fixed by trusted build composition, never a command parameter.
export async function startExecutorLifetimeWatchdog(
  descriptor: ExecutorLifetimeDescriptor,
  workerEntrypoint: string | URL
) {
  validateLifetimeDescriptor(descriptor)
  const shared = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(workerEntrypoint, { workerData: { descriptor, state: shared.buffer } })
  let resourcesClosed = false
  const terminateSelf = () => {
    if (resourcesClosed) return
    Atomics.store(shared, 0, 2)
    process.kill(process.pid, 'SIGKILL')
  }
  worker.on('error', terminateSelf)
  worker.on('exit', terminateSelf)
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(terminateSelf, descriptor.startupMs)
    worker.once('message', (message) => {
      if (message !== 'ready' || Atomics.load(shared, 0) !== 1) {
        terminateSelf()
        return
      }
      clearTimeout(timeout)
      resolve()
    })
  })
  return Object.freeze({
    assertLive: () => {
      if (Atomics.load(shared, 0) !== 1) throw new Error('Executor lifetime unavailable')
    },
    // Trusted executor composition ONLY, after native connection/resources have
    // really closed. Failed/uncertain cleanup must keep supervision armed.
    prepareForExitAfterResourcesClosed: () => {
      resourcesClosed = true
      Atomics.store(shared, 0, 2)
      // Keep the heartbeat/socket alive until process exit. Terminating this
      // worker first would look like lost supervision to the host.
    }
  })
}
