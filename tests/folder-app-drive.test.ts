import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DatabaseCommands } from '../src/main/database'
import type { DriveStatus, FolderStatus } from '../src/shared/contracts/folder'
import { until, withLibrary, within, type Program } from './folder-app-support'

const unknown = { state: 'unknown' } as const
const unconfirmed = { state: 'unconfirmed', name: 'Fixture Drive', files: 2 } as const
const confirmation = (): DriveStatus => ({ state: 'confirmed', name: 'Fixture Drive' })
type Counts = DatabaseCommands['folder.counts']['output']
type Route = 'status' | 'pass' | 'noted'

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function holdReplies(program: Program, makeCounts?: () => Counts) {
  const client = program.db
  const call = client.call
  const ask: typeof call = call.bind(client)
  const counts: { drive: DriveStatus; read: Promise<Counts>; release(): void }[] = []
  const passGate = gate()
  let holdPass = false
  let passAsked = false
  client.call = new Proxy(call, {
    apply(target, receiver, args: Parameters<typeof call>) {
      if (args[0] === 'folder.counts') {
        const drive = program.driveStatus
        const countGate = gate()
        const read = makeCounts ? Promise.resolve(makeCounts()) : ask('folder.counts', null)
        counts.push({ drive, read, release: countGate.release })
        return Promise.all([read, countGate.promise]).then(([totals]) => totals)
      }
      if (args[0] === 'folder.pass' && holdPass) {
        passAsked = true
        return passGate.promise.then(() => Reflect.apply(target, receiver, args))
      }
      return Reflect.apply(target, receiver, args)
    }
  })
  return {
    async count(index: number) {
      await until('folder.counts was requested', () => counts.length > index)
      return counts[index]!
    },
    countRequests: () => counts.length,
    blockPass() {
      holdPass = true
    },
    passAsked: () => passAsked,
    releasePass: passGate.release,
    restore() {
      client.call = call
      passGate.release()
      for (const question of counts) question.release()
    }
  }
}

async function output(program: Program, route: Route): Promise<FolderStatus> {
  if (route === 'status') return program.app.status()
  const before = program.messages.length
  if (route === 'noted') await program.app.noted(1)
  else {
    program.app.request('full')
    await until('the pass published its message', () => program.messages.length > before)
  }
  assert.equal(program.messages.length, before + 1)
  return program.messages[before]!.status
}

test('B-Z7: a second confirmation cannot use the first confirmation’s count', () =>
  withLibrary(async (program) => {
    const replies = holdReplies(program)
    try {
      program.driveStatus = confirmation()
      const first = program.app.status()
      const oldCount = await replies.count(0)
      assert.equal((await oldCount.read).waiting, 0)
      program.driveStatus = unknown
      await program.note('Still local', 'This note has not reached the folder.')
      const next = confirmation()
      program.driveStatus = next
      const second = program.app.status()
      const newCount = await replies.count(1)
      assert.ok((await newCount.read).waiting! > 0)
      assert.notEqual(oldCount.drive, newCount.drive)
      assert.deepEqual(oldCount.drive, newCount.drive, 'the confirmations differ only in identity')

      oldCount.release()
      const old = await within('the first status answers', first)
      newCount.release()
      const fresh = await within('the second status answers', second)
      assert.deepEqual(fresh.drive, next)
      assert.equal(fresh.waiting, (await newCount.read).waiting)
      assert.deepEqual(old.drive, unknown)
    } finally {
      replies.restore()
      await program.close()
    }
  }))

for (const route of ['status', 'pass', 'noted'] as const) {
  test('8: ' + route + ' downgrades confirmation if the count was asked before it', () =>
    withLibrary(async (program) => {
      const replies = holdReplies(program)
      try {
        program.driveStatus = unknown
        const read = output(program, route)
        const count = await replies.count(0)
        assert.equal((await count.read).waiting, 0)
        assert.equal(count.drive, unknown)
        program.driveStatus = confirmation()
        count.release()
        assert.deepEqual((await within('the result is delivered', read)).drive, unknown)
      } finally {
        replies.restore()
        await program.close()
      }
    })
  )

  test('8: ' + route + ' sends a confirmation with its own count', () =>
    withLibrary(async (program) => {
      const replies = holdReplies(program)
      try {
        const confirmed = confirmation()
        program.driveStatus = confirmed
        const read = output(program, route)
        const count = await replies.count(0)
        assert.equal(count.drive, confirmed)
        count.release()
        const status = await within('the confirmed result is delivered', read)
        assert.deepEqual(status.drive, confirmed)
        assert.equal(status.waiting, (await count.read).waiting)
      } finally {
        replies.restore()
        await program.close()
      }
    })
  )

  test('8: ' + route + ' forwards unknown and unconfirmed through a pending count', () =>
    withLibrary(async (program) => {
      const replies = holdReplies(program)
      try {
        for (const [index, next] of [unknown, unconfirmed].entries()) {
          program.driveStatus = confirmation()
          const read = output(program, route)
          const count = await replies.count(index)
          program.driveStatus = next
          count.release()
          assert.deepEqual((await within('the result is delivered', read)).drive, next)
        }
      } finally {
        replies.restore()
        await program.close()
      }
    })
  )
}

for (const route of ['page status', 'last pass message'] as const) {
  test('B-Z6: closing cannot send confirmation in the ' + route + ' with an old zero', () =>
    withLibrary(async (program) => {
      program.driveStatus = confirmation()
      const initial = await program.app.status()
      assert.equal(initial.waiting, 0)
      assert.equal(initial.drive.state, 'confirmed')
      await program.note('The final edit', 'Still waiting for the closing pass.')

      const replies = holdReplies(program)
      replies.blockPass()
      const before = program.messages.length
      const closing = program.app.close()
      try {
        const fence = await replies.count(0)
        assert.ok((await fence.read).waiting! > 0)
        fence.release()
        await until('the final pass is held before writing', replies.passAsked)

        program.driveStatus = unknown
        assert.deepEqual((await program.app.status()).drive, unknown)
        program.driveStatus = unconfirmed
        assert.deepEqual((await program.app.status()).drive, unconfirmed)
        program.driveStatus = confirmation()
        if (route === 'page status') {
          const status = await within(
            'the page status answers while the last pass is held',
            program.app.status()
          )
          assert.equal(
            replies.countRequests(),
            1,
            'page status does not ask for counts during closing'
          )
          assert.deepEqual(status.drive, unknown)
        }

        replies.releasePass()
        const last = await replies.count(1)
        assert.equal((await last.read).waiting, 0, 'the final pass published the waiting edit')
        last.release()
        assert.equal(await within('closing finishes', closing), 'closed')
        assert.equal(program.messages.length, before + 1)
        assert.deepEqual(program.messages[before]!.status.drive, unknown)
        assert.deepEqual(
          (await program.app.status()).drive,
          unknown,
          'the closed app has no fresh count'
        )
      } finally {
        replies.restore()
        await within('the closing and its database have ended', closing)
        await program.stopped()
      }
    })
  )
}

function* schedules<T extends string>(groups: readonly (readonly T[])[]): Generator<T[]> {
  if (groups.every((group) => !group.length)) {
    yield []
    return
  }
  for (const [index, [event, ...rest]] of groups.entries()) {
    if (event === undefined) continue
    const remaining = groups.map((group, at) => (at === index ? rest : group))
    for (const tail of schedules(remaining)) yield [event, ...tail]
  }
}

test('8: every ordered status reply pairs confirmation with a count that belongs to it', () =>
  withLibrary(async (program) => {
    let serial = 0
    const replies = holdReplies(program, () => ({ waiting: ++serial, gone: null, held: 0 }))
    let nextRequest = 0
    try {
      for (const order of schedules([
        ['confirm first', 'withdraw', 'confirm again'],
        ['ask A', 'answer A'],
        ['ask B', 'answer B']
      ] as const)) {
        program.driveStatus = unknown
        const reads = new Map<
          string,
          { pending: Promise<FolderStatus>; count: Awaited<ReturnType<typeof replies.count>> }
        >()
        const delivered = new Map<number, DriveStatus>()
        for (const event of order) {
          if (event === 'confirm first' || event === 'confirm again')
            program.driveStatus = confirmation()
          else if (event === 'withdraw') program.driveStatus = unconfirmed
          else if (event === 'ask A' || event === 'ask B') {
            const pending = program.app.status()
            reads.set(event.at(-1)!, { pending, count: await replies.count(nextRequest++) })
          } else {
            const { pending, count } = reads.get(event.at(-1)!)!
            delivered.set((await count.read).waiting!, count.drive)
            count.release()
            const result = await within('the generated status answers', pending)
            const detail = order.join(' → ') + ' at ' + event
            if (result.drive.state === 'confirmed') {
              assert.equal(program.driveStatus.state, 'confirmed', detail)
              assert.equal(delivered.get(result.waiting!), program.driveStatus, detail)
            } else {
              const expected =
                program.driveStatus.state === 'confirmed' ? unknown : program.driveStatus
              assert.deepEqual(result.drive, expected, detail)
            }
          }
        }
      }
    } finally {
      replies.restore()
      await program.close()
    }
  }))
