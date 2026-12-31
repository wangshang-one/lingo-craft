import type { BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import type { EndReason } from './windows-end'

type Koffi = Pick<typeof import('koffi'), 'load'>
const koffi = (): Koffi => createRequire(__filename)('koffi')

// Windows ends programs from high levels to low ones, and 0x3FF is the highest that a program may
// take. So it asks this one before the launcher of the preview, whose end would take the program
// with it, and before the cloud drive for which the user may be waiting. False: it could not.
export function askedFirst(load: () => Koffi = koffi): boolean {
  try {
    const set = load()
      .load('kernel32.dll')
      .func('bool __stdcall SetProcessShutdownParameters(uint32_t level, uint32_t flags)')
    return set(0x3ff, 0)
  } catch (error) {
    console.error('Windows does not ask this program first', error)
    return false
  }
}

// The only file that loads Koffi in the main thread: Electron has no call for the reason, and
// Windows takes it only from the thread of the window. Loaded on Windows alone.
export function windowsReason(window: BrowserWindow, load: () => Koffi = koffi): EndReason {
  type Call = (window: bigint, text?: string) => boolean
  let calls: { create: Call; destroy: Call } | null | undefined
  function use(run: (calls: { create: Call; destroy: Call }, window: bigint) => boolean) {
    try {
      if (calls === undefined) {
        calls = null
        const user = load().load('user32.dll')
        calls = {
          create: user.func(
            'bool __stdcall ShutdownBlockReasonCreate(uintptr_t window, str16 text)'
          ),
          destroy: user.func('bool __stdcall ShutdownBlockReasonDestroy(uintptr_t window)')
        }
      }
      if (!calls || window.isDestroyed()) return false
      const handle = window.getNativeWindowHandle()
      return run(
        calls,
        handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())
      )
    } catch (error) {
      console.error('The reason for Windows is not available', error)
      return false
    }
  }
  return {
    set: (text) =>
      use(({ create, destroy }, at) => {
        destroy(at)
        return create(at, text)
      }),
    clear() {
      if (calls) use(({ destroy }, at) => destroy(at))
    }
  }
}
