import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLibraryLifecycle } from '../src/main/use-cases/library-lifecycle'
import type {
  LibraryExecutorExit,
  OwnedLibraryExecutor
} from '../src/main/use-cases/library-lifecycle'

const receipt: LibraryExecutorExit = {
  libraryId: 'library-a',
  executorId: 'executor-a',
  receiptId: 'observed-exit'
}
function port(overrides: Partial<OwnedLibraryExecutor> = {}): OwnedLibraryExecutor {
  return {
    libraryId: 'library-a',
    executorId: 'executor-a',
    sealAdmission: async () => {},
    requestStop: async () => {},
    waitForExit: async () => receipt,
    releaseAfterExit: async () => {},
    ...overrides
  }
}
test('library close shares one in-flight wait and never releases before the exit receipt', async () => {
  const order: string[] = []
  let resolveExit!: (value: LibraryExecutorExit) => void
  const wait = new Promise<LibraryExecutorExit>((resolve) => {
    resolveExit = resolve
  })
  const lifecycle = createLibraryLifecycle(
    port({
      sealAdmission: async () => {
        order.push('sealed')
      },
      requestStop: async () => {
        order.push('stop')
      },
      waitForExit: async () => wait,
      releaseAfterExit: async () => {
        order.push('released')
      }
    })
  )
  const first = lifecycle.close(),
    second = lifecycle.close()
  assert.equal(first, second)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(order, ['sealed', 'stop'])
  assert.equal(lifecycle.state().exitConfirmed, false)
  resolveExit(receipt)
  assert.equal((await first).kind, 'closed')
  assert.deepEqual(order, ['sealed', 'stop', 'released'])
  await lifecycle.close()
  assert.equal(order.length, 3)
})
test('failed exit observation retains sealed admission and permits an explicit retry without early release', async () => {
  let attempts = 0,
    stops = 0,
    releases = 0
  const lifecycle = createLibraryLifecycle(
    port({
      requestStop: async () => {
        stops++
      },
      waitForExit: async () => {
        if (++attempts === 1) throw new Error('lost connection')
        return receipt
      },
      releaseAfterExit: async () => {
        releases++
      }
    })
  )
  assert.deepEqual(await lifecycle.close(), {
    kind: 'unresolved',
    phase: 'waiting_for_exit',
    reason: 'close_failed'
  })
  assert.equal(releases, 0)
  assert.equal(lifecycle.state().admissionSealed, true)
  assert.equal((await lifecycle.close()).kind, 'closed')
  assert.equal(stops, 1)
  assert.equal(releases, 1)
})
test('an exit for another library or executor cannot close or release this one', async () => {
  for (const mismatch of [
    { ...receipt, libraryId: 'other' },
    { ...receipt, executorId: 'other' },
    { ...receipt, receiptId: '' }
  ]) {
    let released = false
    const lifecycle = createLibraryLifecycle(
      port({
        waitForExit: async () => mismatch,
        releaseAfterExit: async () => {
          released = true
        }
      })
    )
    assert.equal((await lifecycle.close()).kind, 'unresolved')
    assert.equal(released, false)
    assert.equal(lifecycle.state().exitConfirmed, false)
  }
})
test('failed final resource release keeps the confirmed exit and retries release only', async () => {
  let exits = 0,
    releases = 0
  const lifecycle = createLibraryLifecycle(
    port({
      waitForExit: async () => {
        exits++
        return receipt
      },
      releaseAfterExit: async () => {
        if (++releases === 1) throw new Error('release failed')
      }
    })
  )
  assert.equal((await lifecycle.close()).kind, 'unresolved')
  assert.equal(lifecycle.state().exitConfirmed, true)
  assert.equal((await lifecycle.close()).kind, 'closed')
  assert.equal(exits, 1)
  assert.equal(releases, 2)
})
test('failed admission sealing never requests executor stop or releases resources', async () => {
  let stopped = false,
    released = false
  const lifecycle = createLibraryLifecycle(
    port({
      sealAdmission: async () => {
        throw new Error('seal failed')
      },
      requestStop: async () => {
        stopped = true
      },
      releaseAfterExit: async () => {
        released = true
      }
    })
  )
  assert.equal((await lifecycle.close()).kind, 'unresolved')
  assert.equal(stopped, false)
  assert.equal(released, false)
})
