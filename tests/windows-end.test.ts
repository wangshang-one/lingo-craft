import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { BrowserWindow, WindowSessionEndEvent } from 'electron'
import { createWindowsEnd } from '../src/main/windows-end'
import { askedFirst, windowsReason } from '../src/main/windows-native'

// Node has no native window. These are the event fields that Electron supplies for the
// flags exercised by the desktop group, which separately checks the actual window's reply.
function setup(reasonAvailable: boolean) {
  const window = new EventEmitter()
  const closing: boolean[] = []
  const reasons: string[] = []
  createWindowsEnd({
    window: Object.assign(window, {
      isDestroyed: () => false,
      isMinimized: () => false
    }) as unknown as BrowserWindow,
    close: (forced: boolean) => {
      closing.push(forced)
      // Keep the close underway through the synchronous answer to the native message.
      return new Promise<never>(() => {})
    },
    reason: {
      set(text: string) {
        reasons.push(text)
        return reasonAvailable
      },
      clear() {}
    }
  })
  return {
    closing,
    reasons,
    ask(reasons: WindowSessionEndEvent['reasons']) {
      let held = false
      window.emit('query-session-end', {
        reasons,
        preventDefault() {
          held = true
        }
      })
      return held
    }
  }
}

test('ordinary Windows shutdown is held even if Windows refuses the reason', () => {
  const end = setup(false)
  assert.equal(end.ask(['shutdown']), true)
  assert.equal(end.reasons.length, 1)
  assert.deepEqual(end.closing, [false])
})

test('critical Windows shutdown starts the forced save path and lets Windows end', () => {
  const end = setup(true)
  assert.equal(end.ask(['critical']), false)
  assert.deepEqual(end.closing, [true])
})

test(
  'a failed Koffi load makes the native reason unavailable without throwing',
  {
    skip: process.platform !== 'win32' && 'Koffi is loaded only on Windows'
  },
  () => {
    let loads = 0
    const window = { getNativeWindowHandle: () => Buffer.alloc(8) } as BrowserWindow
    const reason = windowsReason(window, () => {
      loads++
      throw new Error('Koffi could not load')
    })
    assert.equal(reason.set('Saving your edits'), false)
    assert.doesNotThrow(() => reason.clear())
    assert.ok(loads > 0, 'the failing loader was exercised, also when Node has no native window')
  }
)

const onWindows = {
  skip: process.platform !== 'win32' && 'process shutdown levels are Windows-only'
}

for (const [what, answer, expected] of [
  ['Windows accepts', () => true, true],
  ['Windows returns false', () => false, false],
  [
    'the native call throws',
    () => {
      throw new Error('test: native call failed')
    },
    false
  ]
] as const)
  test(`askedFirst requests shutdown level 0x3FF: ${what}`, onWindows, () => {
    assert.equal(typeof askedFirst, 'function', 'the Windows shutdown priority API is missing')
    const libraries: string[] = []
    const functions: string[] = []
    const levels: number[] = []
    const koffi = {
      load(name: string) {
        libraries.push(name)
        return {
          func(...signature: string[]) {
            functions.push(signature.join(' '))
            return (level: number) => {
              levels.push(level)
              return answer()
            }
          }
        }
      }
    }
    const result = askedFirst(() => koffi as unknown as Pick<typeof import('koffi'), 'load'>)
    assert.equal(libraries.length, 1)
    assert.match(libraries[0], /^kernel32(?:\.dll)?$/i)
    assert.equal(functions.length, 1)
    assert.match(functions[0], /\bSetProcessShutdownParameters\b/)
    assert.deepEqual(levels, [0x3ff])
    assert.equal(result, expected)
  })

test('askedFirst returns false when Koffi cannot load', onWindows, () => {
  assert.equal(typeof askedFirst, 'function', 'the Windows shutdown priority API is missing')
  let loads = 0
  assert.equal(
    askedFirst(() => {
      loads++
      throw new Error('test: Koffi could not load')
    }),
    false
  )
  assert.equal(loads, 1, 'the failing loader was exercised')
})

test('askedFirst returns false when Koffi cannot load the Windows library', onWindows, () => {
  assert.equal(typeof askedFirst, 'function', 'the Windows shutdown priority API is missing')
  let loads = 0
  assert.equal(
    askedFirst(() => ({
      load() {
        loads++
        throw new Error('test: the Windows library could not load')
      }
    })),
    false
  )
  assert.equal(loads, 1, 'the failing native library load was exercised')
})
