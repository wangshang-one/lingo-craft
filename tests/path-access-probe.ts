import fs from 'node:fs'
import promises from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export function filePath(value: unknown): string | null {
  if (value instanceof URL) return value.protocol === 'file:' ? fileURLToPath(value) : null
  if (Buffer.isBuffer(value)) return value.toString()
  return typeof value === 'string' ? value : null
}

function normalized(file: string) {
  const resolved = path.resolve(file)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function samePath(left: string, right: string) {
  return normalized(left) === normalized(right)
}

export function withinPath(file: string, root: string) {
  return samePath(file, root) || normalized(file).startsWith(normalized(root) + path.sep)
}

export function watchPathAccess(observe: (operation: string, file: string) => void) {
  const undo: (() => void)[] = []
  const observeArgument = (operation: string, value: unknown) => {
    const file = filePath(value)
    if (file) observe(operation, file)
  }
  function wrap<T, K extends keyof T>(port: T, key: K, operation = String(key), both = false) {
    const original = port[key]
    assertFunction(original)
    port[key] = new Proxy(original, {
      apply(target, receiver, args) {
        observeArgument(operation, args[0])
        if (both) observeArgument(operation, args[1])
        return Reflect.apply(target, receiver, args)
      }
    })
    undo.push(() => {
      port[key] = original
    })
  }
  for (const name of [
    'readdir',
    'opendir',
    'readFile',
    'open',
    'stat',
    'lstat',
    'access',
    'realpath'
  ] as const) {
    wrap(promises, name)
    wrap(fs, name)
    wrap(fs, `${name}Sync`)
  }
  wrap(fs.realpath, 'native', 'realpath.native')
  wrap(fs.realpathSync, 'native', 'realpathSync.native')
  wrap(fs, 'existsSync')
  // exists predates promise APIs. util.promisify uses its custom implementation
  // directly, so wrapping only the callback call would miss that probe.
  const exists = fs.exists
  const existsPromise = promisify(exists)
  fs.exists = Object.defineProperty(
    (...args: Parameters<typeof exists>) => {
      observeArgument('exists', args[0])
      return exists(...args)
    },
    promisify.custom,
    {
      value: (file: fs.PathLike) => {
        observeArgument('exists (promisified)', file)
        return existsPromise(file)
      }
    }
  ) as typeof exists
  undo.push(() => {
    fs.exists = exists
  })
  for (const name of ['copyFile', 'cp'] as const) {
    wrap(promises, name, name, true)
    wrap(fs, name, name, true)
    wrap(fs, `${name}Sync`, `${name}Sync`, true)
  }
  wrap(fs, 'createReadStream')
  const sqlite = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite')
  const database = sqlite.DatabaseSync
  sqlite.DatabaseSync = new Proxy(database, {
    construct(target, args, receiver) {
      observeArgument('DatabaseSync', args[0])
      return Reflect.construct(target, args, receiver)
    }
  })
  undo.push(() => {
    sqlite.DatabaseSync = database
  })
  syncBuiltinESMExports()
  return () => {
    for (const restore of undo.reverse()) restore()
    undo.length = 0
    syncBuiltinESMExports()
  }
}

function assertFunction<T>(value: T): asserts value is T & ((...args: never[]) => unknown) {
  if (typeof value !== 'function') throw Error('Expected a filesystem method')
}
