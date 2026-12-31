import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  lifetimeFrame,
  lifetimeFrames,
  lifetimeSequence,
  validateLifetimeDescriptor
} from '../src/main/runtime/lifetime-protocol'

const descriptor = {
  version: 1 as const,
  libraryId: 'library-a',
  executorId: 'executor-a',
  pipe: '\\\\.\\pipe\\lingo-craft-lifetime-00000000-0000-0000-0000-000000000000',
  secret: 'a'.repeat(64),
  heartbeatMs: 50,
  timeoutMs: 500,
  startupMs: 1500
}
test('lifetime framing bounds fragmented transport and binds library executor secret and sequence', () => {
  const received: number[] = []
  const consume = lifetimeFrames((line) => received.push(lifetimeSequence(descriptor, line)))
  const first = lifetimeFrame(descriptor, 1)
  consume(first.slice(0, 8))
  consume(first.slice(8) + lifetimeFrame(descriptor, 2))
  assert.deepEqual(received, [1, 2])
  for (const change of [
    { libraryId: 'other' },
    { executorId: 'other' },
    { secret: 'b'.repeat(64) }
  ])
    assert.throws(() =>
      lifetimeSequence(descriptor, lifetimeFrame({ ...descriptor, ...change }, 3))
    )
  assert.throws(() => lifetimeSequence(descriptor, '[1]'))
  assert.throws(() => lifetimeSequence(descriptor, lifetimeFrame(descriptor, 0)))
  assert.throws(() => consume('x'.repeat(4097)))
})
test('lifetime configuration requires bounded explicit startup and heartbeat budgets and a private pipe', () => {
  validateLifetimeDescriptor(descriptor)
  for (const change of [
    { heartbeatMs: 0 },
    { heartbeatMs: 1 },
    { timeoutMs: 100 },
    { startupMs: 100 },
    { timeoutMs: Infinity },
    { startupMs: 300001 },
    { pipe: 'remote-host' },
    { secret: 'guess' }
  ])
    assert.throws(() => validateLifetimeDescriptor({ ...descriptor, ...change }))
})
