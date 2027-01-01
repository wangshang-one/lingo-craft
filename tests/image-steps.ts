import { writeSync, writeFileSync } from 'node:fs'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { getEnvironmentData } from 'node:worker_threads'
import type { createDiskFiles } from '../src/main/folder'
import type { Board } from './folder-app-board'

// The child stops with the actual handles still open. Faults at a flush and between flush
// and readback need a seam: process death cannot simulate a power cut or a lying disk.
export interface LocalOrder {
  step: string
  refuse?: boolean
  hit: Int32Array
}
export function freeze(at: string): never {
  writeSync(1, 'standing at ' + at + '\n')
  const lock = new Int32Array(new SharedArrayBuffer(4))
  for (;;) Atomics.wait(lock, 0, 0)
}
function refusal() {
  return Object.assign(Error('disk refused (test)'), { code: 'EIO' })
}
const local = (name: unknown) => /[/\\](objects|staging)[/\\]/.test(String(name))
export function observeLocal(order: LocalOrder) {
  const { open, rename, writeFile } = disk
  function stop(step: string) {
    if (step !== order.step) return
    if (order.refuse) {
      Atomics.add(order.hit, 0, 1)
      throw refusal()
    }
    freeze(step)
  }
  Object.assign(disk, {
    open: async (...args: Parameters<typeof open>) => {
      const handle = await open(...args)
      if (local(args[0])) {
        const { sync, datasync, writeFile: write } = handle
        const flush = (call: typeof sync) => async () => {
          stop('before local flush')
          await call.call(handle)
          stop('local flush')
        }
        Object.assign(handle, {
          sync: flush(sync),
          datasync: flush(datasync),
          writeFile: async (...args: Parameters<typeof write>) => {
            await write.apply(handle, args)
            stop('local bytes')
          }
        })
      }
      return handle
    },
    writeFile: async (...args: Parameters<typeof writeFile>) => {
      const [file, data, options] = args
      if (!local(file) || typeof options !== 'object' || !options?.flush) {
        await writeFile(...args)
        if (local(file)) stop('local bytes')
        return
      }
      // Split the combined operation on the same descriptor, preserving exclusive creation.
      const handle = await open(file as string, options.flag ?? 'w', options.mode)
      try {
        await handle.writeFile(data, options)
        stop('local bytes')
        stop('before local flush')
        await handle.sync()
        stop('local flush')
      } finally {
        await handle.close()
      }
    },
    rename: async (...args: Parameters<typeof rename>) => {
      if (local(args[1])) stop('before local rename')
      await rename(...args)
      if (local(args[1])) stop('local rename')
    }
  })
  syncBuiltinESMExports()
}

export function imageDisk(
  make: typeof createDiskFiles,
  board: Board,
  kind: 'image' | 'recording' = 'image',
  unlinkRecording?: (file: string, remove: () => Promise<void>) => Promise<void>
) {
  const target = kind === 'image' ? /[/\\]images[/\\](?!index[/\\])/ : /[/\\]recordings[/\\]/
  const waiting = (file: string) =>
    kind === 'image' ? local(file) : target.test(file) && !/[/\\]Lingo Craft[/\\]/.test(file)
  const gate = getEnvironmentData('image gate') as unknown as SharedArrayBuffer | undefined
  const at = (step: string, file: string) => {
    const order = board.orders()[kind]
    if (step === 'flushed' && order?.arrival)
      writeFileSync(file, Buffer.from(order.arrival, 'base64'), { flag: 'wx' })
    if (order?.step === 'temporary removal' && step === 'flushed') {
      board.tell({ what: 'thread', when: 'stands', file: step })
      throw refusal()
    }
    if (order?.step === 'cleanup only' && step === 'temporary removal') {
      board.tell({ what: 'thread', when: 'stands', file: step })
      throw refusal()
    }
    if (order?.step !== step) return
    board.tell({ what: 'thread', when: 'stands', file: step })
    if (order.effect === 'stop') freeze(step)
    if (order.effect === 'refuse') throw refusal()
    if (order.effect === 'damage') {
      // A bad sector: change a byte on the real disk after sync and before verify.
      const bytes = Buffer.alloc(1)
      bytes[0] = 17
      writeFileSync(file, bytes, { flag: 'r+' })
    }
    if (order.effect === 'pause' && gate) {
      const signal = new Int32Array(gate)
      Atomics.store(signal, 0, 1)
      if (Atomics.wait(signal, 0, 1, 15000) === 'timed-out') throw Error('image pause expired')
      Atomics.store(signal, 0, 3)
    }
  }
  let renamed: string | undefined
  const real = make((step, file) => {
    if (!target.test(file)) return
    if (step === 'renamed' && board.orders()[kind]?.step === 'before destination flush')
      renamed = file
    at(step, file)
  })
  const { replace } = real
  const { open } = disk
  disk.open = async (...args: Parameters<typeof open>) => {
    const handle = await open(...args)
    const destination =
      kind === 'recording' && target.test(String(args[0])) && String(args[0]).endsWith('.wav')
    if ((destination || (renamed && args[0] === renamed)) && args[1] === 'r+') {
      const file = String(args[0])
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        at('before destination flush', file)
        await sync()
      }
    }
    return handle
  }
  real.replace = async (file, bytes, may) => {
    if (!target.test(file)) return replace(file, bytes, may)
    at('before replace', file)
    const result = await replace(file, bytes, may)
    at('after replace', file)
    return result
  }
  // Observe removal before and after, including implementations using rm instead of unlink.
  for (const op of ['rm', 'unlink'] as const) {
    const remove = disk[op]
    Object.assign(disk, {
      [op]: async (...args: Parameters<typeof disk.rm>) => {
        const sharedRecording =
          kind === 'recording' &&
          target.test(String(args[0])) &&
          /[/\\]Lingo Craft[/\\]/.test(String(args[0])) &&
          !/[/\\][.]~/.test(String(args[0]))
        if (/[/\\]images[/\\][.]~/.test(String(args[0]))) at('temporary removal', String(args[0]))
        if (sharedRecording) at('before folder removal', String(args[0]))
        if (waiting(String(args[0]))) at('before removal', String(args[0]))
        if (sharedRecording && unlinkRecording)
          await unlinkRecording(String(args[0]), () => remove(...args))
        else await remove(...args)
        if (sharedRecording) at('folder removed', String(args[0]))
        if (waiting(String(args[0]))) at('removed', String(args[0]))
      }
    })
  }
  syncBuiltinESMExports()
  return real
}
