import assert from 'node:assert/strict'
import { closeSync, openSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { assertFileBytes, put, withWorld } from './folder-support'
import { expectImport, openFile, picked, quietProgress, usingFiles } from './library-files-support'

function event() {
  let signal!: () => void
  const reached = new Promise<true>((resolve) => {
    signal = () => resolve(true)
  })
  return { reached, signal }
}

async function expectEvent(reached: Promise<true>, message: string) {
  assert.equal(
    await Promise.race([reached, setTimeout(3000, false, { ref: false })]),
    true,
    message
  )
}

test(
  'S3: cancellation during a native read closes its handle exactly once and releases the file',
  { skip: process.platform !== 'win32' && 'requires Windows file sharing' },
  async (t) => {
    const koffi = createRequire(__filename)('koffi') as typeof import('koffi')
    const prototype = Object.getPrototypeOf(koffi.load('kernel32.dll')) as Pick<
      ReturnType<typeof koffi.load>,
      'func'
    >
    const func = prototype.func
    const watch: {
      read?: {
        started: ReturnType<typeof event>
        release: ReturnType<typeof event>
        closed: ReturnType<typeof event>
        handle?: unknown
        closes: number
      }
    } = {}
    // Queue a real Windows ReadFile but hold delivery of its completion until
    // the test has interrupted the response. Observe the matching native close.
    prototype.func = function (...declaration: unknown[]) {
      const native = Reflect.apply(func, this, declaration)
      const name = declaration.map(String).join(' ')
      if (/\bReadFile\b/.test(name))
        return new Proxy(native, {
          get(call, property, receiver) {
            const value = Reflect.get(call, property, receiver)
            if (property !== 'async') return value
            return (...args: unknown[]) => {
              const read = watch.read
              if (!read || read.handle !== undefined) return Reflect.apply(value, call, args)
              read.handle = args[0]
              const callback = args.pop() as (...result: unknown[]) => void
              const result = Reflect.apply(value, call, [
                ...args,
                (...result: unknown[]) => void read.release.reached.then(() => callback(...result))
              ])
              read.started.signal()
              return result
            }
          }
        })
      if (/\bCloseHandle\b/.test(name))
        return new Proxy(native, {
          apply(call, receiver, args) {
            const result = Reflect.apply(call, receiver, args)
            const read = watch.read
            if (read && read.handle === args[0]) {
              read.closes++
              if (result) read.closed.signal()
            }
            return result
          }
        })
      return native
    }
    try {
      for (const interrupt of ['body cancel', 'request abort'] as const) {
        await t.test(interrupt, () =>
          withWorld(async (world) => {
            const a = await world.computer('A')
            const bytes = Buffer.alloc(256 * 1024 + 17, 0x61)
            const source = await picked(a, 'paused.pdf', bytes)
            await usingFiles(a, async ({ imports, bridge }) => {
              const asset = await expectImport(
                a,
                await imports.start([{ source }], quietProgress),
                source,
                bytes
              )
              const file = a.part(asset.relativePath)
              const opened = await openFile(bridge, asset.assetId)
              const abort = new AbortController()
              const response = await bridge.serve(
                new Request(opened.resource.url, { signal: abort.signal })
              )
              assert.equal(response.status, 200)
              assert.ok(response.body)
              const reader = response.body.getReader()
              const read = { started: event(), release: event(), closed: event(), closes: 0 }
              watch.read = read
              const pending = reader.read().then(
                ({ done, value }) => ({ done, sent: value?.length ?? 0 }),
                () => ({ done: false, sent: 0 })
              )
              let cancelled: Promise<void> | undefined
              try {
                await expectEvent(read.started.reached, 'the requested read reached Windows')
                assert.throws(
                  () => closeSync(openSync(file, 'r+')),
                  { code: /^(EBUSY|EPERM|EACCES)$/ },
                  'a queued native read still holds the file'
                )
                assert.equal(read.closes, 0)
                if (interrupt === 'body cancel') cancelled = reader.cancel()
                else abort.abort()
                read.release.signal()
                await expectEvent(
                  read.closed.reached,
                  'the interrupted handle closed after the native read'
                )
                const result = await pending
                if (interrupt === 'body cancel') assert.deepEqual(result, { done: true, sent: 0 })
                else if (result.sent)
                  t.diagnostic(
                    'Request abort still delivered ' + result.sent + ' bytes from the pending read'
                  )
                await (cancelled ?? reader.cancel())
                assert.equal(
                  read.closes,
                  1,
                  'repeated cleanup does not close the same handle twice'
                )
                await put(file, 'writable after interruption')
                await assertFileBytes(file, 'writable after interruption')
              } finally {
                read.release.signal()
                await (cancelled ?? reader.cancel()).catch(() => {})
                await pending
                delete watch.read
              }
            })
          })
        )
      }
    } finally {
      prototype.func = func
    }
  }
)
