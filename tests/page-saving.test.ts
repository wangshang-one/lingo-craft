import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PageSaves } from '../src/renderer/src/saving'
import { NoteSession, EMPTY_BODY_JSON } from '../src/renderer/src/features/notes/session'
import type { NoteSaveResult } from '../src/shared/contracts/notes'

function setup(ready = true) {
  const registry = new PageSaves()
  const replies: [string, boolean][] = []
  let ask!: (id: string) => void
  let resume!: () => void
  let locked = false
  registry.connect(
    {
      onSave(listener) {
        ask = listener
        return () => {}
      },
      onResume(listener) {
        resume = listener
        return () => {}
      },
      async saved(id, ok) {
        replies.push([id, ok])
      }
    },
    async (stop) => {
      locked = stop
      return ready
    }
  )
  return { registry, ask, resume, replies, locked: () => locked }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('closing waits for the text typed during a first save', async () => {
  const { registry, ask, replies, locked } = setup()
  const finish: (() => void)[] = []
  const session = new NoteSession(
    {
      save: (request) =>
        new Promise<NoteSaveResult>((resolve) => {
          finish.push(() =>
            resolve({
              kind: 'committed',
              requestId: request.requestId,
              noteId: 'n',
              revision: 'r',
              titleRevision: 'r',
              bodyRevision: 'r',
              changeCursor: 1
            })
          )
        }),
      reconcile: async () => {
        throw Error()
      }
    },
    'library',
    null,
    () => crypto.randomUUID()
  )
  registry.register(async () => {
    assert.ok(locked())
    await session.flush()
    return session.snapshot().state === 'saved'
  })
  session.update({ title: 'first', bodyJson: EMPTY_BODY_JSON })
  void session.flush()
  session.update({ ...session.current(), title: 'last' })
  ask('a')
  assert.ok(locked())
  await tick()
  finish[0]()
  await tick()
  assert.equal(finish.length, 2)
  assert.deepEqual(replies, [])
  finish[1]()
  await tick()
  assert.deepEqual(replies, [['a', true]])
  assert.ok(locked())
})
test('an unfinished composition that could not be committed never grants a close', async () => {
  const { registry, ask, replies } = setup(false)
  registry.register(async () => true)
  ask('ime')
  await tick()
  assert.deepEqual(replies, [['ime', false]])
})
test('a later asking supersedes a blocked one even before resume', async () => {
  const { registry, ask, replies } = setup()
  let finish!: (result: boolean) => void
  const stalled = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const remove = registry.register(() => stalled)
  ask('a')
  await tick()
  remove()
  ask('b')
  await tick()
  finish(false)
  await tick()
  assert.deepEqual(replies, [['b', true]])
})
test('a failed or rejected page stops closing, and resume accepts typing', async () => {
  for (const save of [
    async () => false,
    async () => {
      throw Error()
    }
  ]) {
    const { registry, ask, resume, replies, locked } = setup()
    registry.register(async () => true)
    registry.register(save)
    ask('bad')
    await tick()
    assert.deepEqual(replies, [['bad', false]])
    resume()
    assert.equal(locked(), false)
  }
})
test('no answer, resume, second asking: a late first reply cannot unlock or acknowledge either', async () => {
  const { registry, ask, resume, replies, locked } = setup()
  const finish: ((ok: boolean) => void)[] = []
  registry.register(() => new Promise<boolean>((resolve) => finish.push(resolve)))
  ask('old')
  await tick()
  assert.deepEqual(replies, [])
  resume()
  ask('next')
  await tick()
  finish[0](true)
  await tick()
  assert.ok(locked())
  assert.deepEqual(replies, [])
  finish[1](false)
  await tick()
  assert.deepEqual(replies, [['next', false]])
})
test('a departing page still has a vote until its final write succeeds', async () => {
  const { registry, ask, replies } = setup()
  let finish!: (ok: boolean) => void
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  registry.leaving(() => pending)
  ask('switch')
  await tick()
  assert.deepEqual(replies, [])
  finish(false)
  await tick()
  assert.deepEqual(replies, [['switch', false]])
})
