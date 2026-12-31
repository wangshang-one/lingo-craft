import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function windows(value: unknown) {
  if (value instanceof URL && value.protocol === 'file:') value = fileURLToPath(value)
  if (Buffer.isBuffer(value)) value = value.toString()
  if (typeof value !== 'string') return ''
  const normal = value
    .replaceAll('/', '\\')
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/, '')
  return path.win32.resolve(normal).toLowerCase()
}

// tsx loads these tests as CommonJS. The page bundle has no source entries
// in require.cache, so smoke also checks the order inside the bundle.
const early = Object.keys(require.cache).find(
  (file) =>
    file.startsWith(path.resolve('src') + path.sep) || file.endsWith('image-drive-program.ts')
)
assert.ok(!early, 'image-drive loaded too late, already loaded: ' + early)

type Observation = {
  submit(
    family: string,
    key: PropertyKey,
    owner: string | undefined,
    fn: Function,
    self: unknown,
    args: unknown[],
    construct?: Function
  ): any
  undo: Array<() => void>
}
let current: Observation | undefined
// Keep the same exports even between observations. Modules may save them once.
const variants = new WeakSet<Function>()
function patch(target: object, proto: object, family: string, owner?: string) {
  for (const key of Reflect.ownKeys(proto)) {
    const name = String(key)
    if (name === 'constructor' || (Object.hasOwn(target, key) && target !== proto)) continue
    const descriptor = Object.getOwnPropertyDescriptor(proto, key)!
    const operation = descriptor.value ?? (descriptor.set && Reflect.get(proto, key))
    if (
      typeof operation !== 'function' ||
      (typeof target === 'function' && !descriptor.configurable && !descriptor.writable)
    )
      continue
    // Some exports also carry a callable variant (for example a native implementation).
    if (!owner && typeof key === 'string' && !variants.has(operation)) {
      variants.add(operation)
      patch(operation, operation, family + '.' + name)
    }
    const wrapper = new Proxy(operation, {
      apply(fn, self, args) {
        return current
          ? current.submit(family, key, owner, fn, self, args)
          : Reflect.apply(fn, self, args)
      },
      construct(fn, args, newTarget) {
        return current
          ? current.submit(family, key, owner, fn, undefined, args, newTarget)
          : Reflect.construct(fn, args, newTarget)
      }
    })
    if (descriptor.set) Reflect.set(target, key, wrapper)
    else Object.defineProperty(target, key, { ...descriptor, value: wrapper })
    if (owner)
      current!.undo.push(() => {
        if (target !== proto) Reflect.deleteProperty(target, key)
        else if (descriptor.set) Reflect.set(target, key, operation)
        else Object.defineProperty(target, key, descriptor)
      })
  }
}
patch(disk, disk, 'promises')
patch(fs, fs, 'fs')
syncBuiltinESMExports()
Reflect.set(globalThis, Symbol.for('lingo-craft.image-drive'), true)

// Count public submissions, not the calls Node makes inside one submission.
// Return to the caller's context before invoking a user callback.
export function observeDrive(
  root: string | readonly string[],
  pause?: (call: number, operation: string, file: string) => Promise<void> | undefined
) {
  assert.ok(!current, 'already observing a drive')
  const chosen = (typeof root === 'string' ? [root] : root).map(windows)
  const active = new Set<string>()
  const images = new Set<string>()
  const internal = new AsyncLocalStorage<boolean>()
  const descriptors = new Map<number, string>()
  const owners = new WeakMap<object, string>()
  const undo: Array<() => void> = []
  let constructing = false
  let calls = 0
  let violation: string | undefined
  let peak = 0
  let restored = false

  function source(arg: unknown) {
    if (typeof arg === 'number') return descriptors.get(arg)
    if (arg && typeof arg === 'object') {
      const owner = owners.get(arg)
      if (owner) return owner
      if ('fd' in arg && typeof arg.fd === 'number') return descriptors.get(arg.fd)
    }
    const file = windows(arg)
    if (chosen.some((root) => file === root || file.startsWith(root + '\\'))) {
      if (path.win32.basename(path.win32.dirname(file)) === 'images')
        images.add(path.win32.basename(file))
      return file
    }
  }

  function instrument(value: unknown, file: string) {
    if (typeof value === 'number') descriptors.set(value, file)
    if (!value || typeof value !== 'object' || owners.has(value)) return
    if ('fd' in value && typeof value.fd === 'number') {
      descriptors.set(value.fd, file)
    } else if (!(value instanceof fs.Dir)) return
    owners.set(value, file)
    for (
      let proto: object = value;
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      patch(value, proto, 'handle', file)
      if (proto === fs.Dir.prototype || Object.getOwnPropertyDescriptor(proto, 'fd')) break
    }
  }

  function submit(
    family: string,
    key: PropertyKey,
    owner: string | undefined,
    fn: Function,
    self: unknown,
    args: unknown[],
    construct?: Function
  ): any {
    const name = String(key)
    const run = () =>
      construct ? Reflect.construct(fn, args, construct) : Reflect.apply(fn, self, args)
    if (restored || constructing || internal.getStore()) return run()
    const file =
      owner ??
      args
        .map((arg, index) => (index && typeof arg === 'number' ? undefined : source(arg)))
        .find(Boolean)
    if (!file) return run()
    if (fn.constructor.name === 'AsyncGeneratorFunction' || key === Symbol.asyncIterator) {
      const iterator = internal.run(true, run)
      for (
        let proto = Object.getPrototypeOf(iterator);
        proto && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto)
      ) {
        patch(iterator, proto, 'iterator', file)
        if (Object.hasOwn(proto, 'next')) break
      }
      return iterator
    }
    // Stream factories return synchronously. A lazy byte source binds
    // the handle's methods, so count and park each pull and automatic close.
    const factory = name.endsWith('Stream') || name.endsWith('Lines')
    let product
    if (factory) {
      constructing = true
      try {
        product = run()
      } finally {
        constructing = false
      }
    }
    if (product instanceof ReadableStream) return product
    const label = '#' + ++calls + ' ' + family + '.' + name + '(' + file + ')'
    const previous = active.values().next().value
    if (previous) violation ??= previous + ' overlaps ' + label
    active.add(label)
    peak = Math.max(peak, active.size)
    const descriptor =
      owner && self instanceof Object && 'fd' in self
        ? self.fd
        : typeof args[0] === 'number'
          ? args[0]
          : undefined
    function done(result?: unknown) {
      active.delete(label)
      if (typeof descriptor === 'number') {
        if (name.startsWith('close') || name === String(Symbol.asyncDispose))
          descriptors.delete(descriptor)
      } else instrument(result, file!)
      return result
    }
    const invoke = () => internal.run(true, run)
    try {
      if (name.endsWith('Sync') || family.endsWith('Sync') || name === String(Symbol.dispose)) {
        violation ??= 'synchronous folder call ' + label
        return done(invoke())
      }
      const wait = pause?.(calls, name, file)
      // Node schedules construction on nextTick. Hold it before the stream
      // can open anything. One submission lasts through automatic close.
      if (factory) {
        const stream = product.input ?? product
        const streamFd = descriptor ?? stream.fd
        // Listeners submit their own work. Do not inherit Node's internal context.
        // A handle-backed stream delegates to the instrumented handle even
        // when the consumer starts it outside the construction context.
        for (const hook of ['_construct', '_read', '_write', '_writev', '_destroy', '_final']) {
          const original = stream[hook]
          if (typeof original === 'function')
            stream[hook] = function (...args: unknown[]) {
              return internal.run(true, () => Reflect.apply(original, this, args))
            }
        }
        const emit = stream.emit
        stream.emit = function (...event: unknown[]) {
          return internal.exit(() => Reflect.apply(emit, this, event))
        }
        if (wait) {
          const start = stream._construct
          stream._construct = function (callback: (error?: unknown) => void) {
            wait.then(() => start.call(this, callback), callback)
          }
        }
        stream.prependOnceListener('close', () => {
          if (typeof streamFd === 'number' && stream.autoClose) descriptors.delete(streamFd)
          done()
        })
        return product
      }
      const callback = args.at(-1)
      if (typeof callback === 'function' && family !== 'promises') {
        const reply = function (this: unknown, ...values: unknown[]) {
          done(values[1])
          internal.exit(() => Reflect.apply(callback, this, values))
        }
        args[args.length - 1] = reply
        if (wait) void wait.then(invoke).catch(reply)
        else invoke()
        return
      }
      const result = wait ? wait.then(invoke) : invoke()
      if (result && typeof result.then === 'function')
        return result.then(done, (error: unknown) => {
          active.delete(label)
          throw error
        })
      return done(result)
    } catch (error) {
      active.delete(label)
      throw error
    }
  }
  current = { submit, undo }
  return {
    get peak() {
      return peak
    },
    get calls() {
      return calls
    },
    get active() {
      return active.size
    },
    images,
    check() {
      if (violation) assert.fail(violation)
    },
    restore() {
      if (restored) return
      restored = true
      current = undefined
      internal.disable()
      for (const restore of undo.reverse()) restore()
      if (active.size && violation) assert.fail(violation)
      assert.equal(active.size, 0, 'still outstanding: ' + [...active].join(', '))
    }
  }
}

// Only one real pool slot is needed. Release the parked calls into the real
// filesystem as well, so a held close still closes its handle.
export function blockDrive(root: string, pipe: string, at = 1) {
  let release!: () => void
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  const read = disk.readFile
  const drive = observeDrive(root, (call) => {
    if (call < at) return
    if (call === at)
      return read(pipe).then(
        () => delayed,
        () => delayed
      )
    return delayed
  })
  return {
    drive,
    async finish() {
      release()
      try {
        const end = performance.now() + 5000
        while (drive.active && performance.now() < end)
          await new Promise((resolve) => setTimeout(resolve, 2))
      } finally {
        drive.restore()
      }
      drive.check()
    }
  }
}
