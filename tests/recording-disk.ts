import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'

export const localSteps = [
  'local bytes',
  'before local flush',
  'local flushed',
  'local renamed',
  'local readback'
]
export const driveSteps = [
  'before replace',
  'temporary-written',
  'flushed',
  'renamed',
  'before destination flush',
  'destination-flushed',
  'verified',
  'after replace',
  'before removal',
  'removed'
]

export function refused() {
  return Object.assign(new Error('disk refused (test)'), { code: 'EIO' })
}

// Nodes of the real disk path. Hardware flush failure and a change exactly after a read
// cannot be scheduled by Windows. Only these boundaries are injected; the IO still uses
// actual descriptors and the application still compares and writes the bytes itself.
export function observeRecordingDisk(
  match: (file: string) => boolean,
  point: (step: string, file: string) => void | Promise<void>
) {
  const real = { ...disk }
  const at = (step: string, file: unknown) =>
    match(String(file)) ? point(step, String(file)) : undefined
  const local = (file: unknown) => match(String(file))
  const wav = (file: unknown) => String(file).endsWith('.wav')
  disk.open = async (...args: Parameters<typeof disk.open>) => {
    const file = args[0]
    await at('before open', file)
    const handle = await real.open(...args)
    if (!local(file)) return handle
    const write = handle.writeFile.bind(handle)
    handle.writeFile = async (...input: Parameters<typeof write>) => {
      await write(...input)
      await at('local bytes', file)
    }
    const read = handle.readFile.bind(handle)
    handle.readFile = (async (...input: Parameters<typeof read>) => {
      const bytes = await read(...input)
      if (wav(file)) await at('local readback', file)
      return bytes
    }) as typeof handle.readFile
    const readSome = handle.read.bind(handle)
    handle.read = (async (...input: Parameters<typeof readSome>) => {
      const part = await readSome(...input)
      if (wav(file)) await at('local readback', file)
      return part
    }) as typeof handle.read
    for (const name of ['sync', 'datasync'] as const) {
      const flush = handle[name].bind(handle)
      handle[name] = async () => {
        await at('before local flush', file)
        await flush()
        await at('local flushed', file)
      }
    }
    return handle
  }
  disk.writeFile = async (...args: Parameters<typeof disk.writeFile>) => {
    const [file, bytes, options] = args
    if (local(file) && typeof file === 'string' && typeof options === 'object' && options?.flush) {
      const handle = await disk.open(file, options.flag ?? 'w', options.mode)
      try {
        await handle.writeFile(bytes, options)
        await handle.sync()
      } finally {
        await handle.close()
      }
    } else {
      await real.writeFile(...args)
      await at('local bytes', file)
    }
  }
  disk.rename = async (from, to) => {
    await real.rename(from, to)
    await at('local renamed', to)
  }
  disk.readFile = (async (...args: Parameters<typeof disk.readFile>) => {
    if (wav(args[0])) await at('before read', args[0])
    const bytes = await real.readFile(...args)
    if (wav(args[0])) await at('local readback', args[0])
    return bytes
  }) as typeof disk.readFile
  disk.unlink = async (file) => {
    await at('before unlink', file)
    await real.unlink(file)
    await at('unlinked', file)
  }
  disk.rm = async (file, options) => {
    await at('before unlink', file)
    await real.rm(file, options)
    await at('unlinked', file)
  }
  syncBuiltinESMExports()
  return () => {
    Object.assign(disk, real)
    syncBuiltinESMExports()
  }
}
