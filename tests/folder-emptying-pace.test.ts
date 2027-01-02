import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, renameSync } from 'node:fs'
import { appendFile, readFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { MessageChannel } from 'node:worker_threads'
import type { ThreadMessage } from '../src/main/database/protocol'
import { startDatabase, type ServerPort } from '../src/main/database/worker'
import { createFolder } from '../src/main/folder'
import { counts, emptyingFixture, sound, windows } from './folder-emptying-pace-support'
import { put, withWorld } from './folder-support'
import { bytesAt, unchanged } from './library-support'
import { watchPathAccess } from './path-access-probe'

test(
  'P1 unchanged waiting files take the short way and the timer retries confirmation',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 17)
      await put(audio.source, audio.bytes)
      await put(audio.target, audio.bytes)
      const opened: string[] = []
      const stop = watchPathAccess((op, file) => {
        if (
          [audio.source, audio.target].includes(file) &&
          /open|readFile|createReadStream/.test(op)
        )
          opened.push(file)
      })
      try {
        fixture.control.answer = 'unconfirmed'
        fixture.clock.settleCost = 10
        const folder = createFolder(fixture.options)
        const first = await folder.pass()
        assert.deepEqual(counts(first, fixture.old), [2, 0, 0])
        assert.ok(fixture.calls.settle > 0)
        assert.ok(fixture.calls.asked.includes(audio.target))
        assert.ok(opened.includes(audio.source) && opened.includes(audio.target))

        fixture.control.answer = 'confirmed'
        for (const time of [1_011, 1_050, 1_109]) {
          fixture.clock.time = time
          fixture.clear()
          opened.length = 0
          const report = await folder.pass()
          assert.deepEqual(
            [opened.length, fixture.calls.asked.length, fixture.calls.drive, fixture.calls.settle],
            [0, 0, 0, 0]
          )
          assert.deepEqual(counts(report, fixture.old), [2, 0, 0])
          assert.ok(
            !fixture.calls.reads.includes(fixture.source) &&
              !fixture.calls.reads.includes(fixture.target)
          )
          await unchanged(audio.source, audio.bytes)
        }
        fixture.clock.time = 1_110
        await folder.pass()
        assert.ok(fixture.calls.asked.includes(audio.target))
        assert.equal(await bytesAt(audio.source), null)
        assert.equal(await bytesAt(fixture.source), null)
        await unchanged(audio.target, audio.bytes)
      } finally {
        stop()
      }
    })
)

test('P2 a save publishes in the pause without working through the old place', () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const folder = createFolder(fixture.options)
    fixture.clock.settleCost = 10
    assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 0])
    const note = fixture.computer.createNote('途中', 'Saved while former files wait.')
    fixture.clear()
    const report = await folder.pass()
    await fixture.computer.fileWith(note, 'Saved while former files wait.')
    assert.deepEqual(counts(report, fixture.old), [1, 1, 0])
    assert.equal(fixture.calls.drive, 0, 'the save did not enter former-file confirmation')
    await unchanged(fixture.source, fixture.bytes)
  }))

test('P3 the pause starts at the end and includes settling', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    fixture.control.answer = 'unconfirmed'
    fixture.clock.settleCost = 120
    const folder = createFolder(fixture.options)
    await folder.pass()
    assert.ok(fixture.calls.asked.includes(fixture.target))
    fixture.control.answer = 'confirmed'
    // The last 120 ms were spent settling. Comparison and confirmation cost zero.
    fixture.clock.time = 2_319
    fixture.clear()
    await folder.pass()
    await unchanged(fixture.source, fixture.bytes)
    assert.deepEqual(fixture.calls.asked, [])
    fixture.clock.time++
    await folder.pass()
    assert.equal(await bytesAt(fixture.source), null)
  })
)

for (const change of ['new', 'changed'] as const)
  test(`P4 ${change} audio waits for the same deadline as unchanged files`, () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 18)
      if (change === 'changed') {
        await put(audio.source, audio.bytes)
        await put(audio.target, audio.bytes)
      }
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      await folder.pass()
      const changed = Buffer.from(audio.bytes)
      changed[changed.length - 1] ^= 1
      if (change === 'new') await put(audio.source, audio.bytes)
      else await put(audio.source, changed, new Date('2027-01-01T00:00:00Z'))
      for (const time of [1_020, 1_109]) {
        fixture.clock.time = time
        fixture.clear()
        const early = await folder.pass()
        assert.equal(fixture.calls.drive, 0)
        assert.deepEqual(counts(early, fixture.old), [2, 1, 0])
        assert.ok(!early.skipped.some(({ file }) => file === audio.source))
        if (change === 'new') assert.equal(existsSync(audio.target), false)
      }
      fixture.clock.time = 1_110
      fixture.clear()
      const due = await folder.pass()
      assert.ok(fixture.calls.drive > 0, 'the full pause has elapsed')
      if (change === 'changed')
        assert.ok(
          due.skipped.some(({ file, reason }) => file === audio.source && reason === 'damaged')
        )
      await unchanged(audio.target, audio.bytes)
      await unchanged(audio.source, change === 'new' ? audio.bytes : changed)
    }))

test('P5 late former log lines are read and published before emptying is due', () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const peer = await world.computer('Peer', { library: fixture.computer.libraryId })
    peer.saveWord('遅着')
    await peer.pass()
    const line = (await peer.content()).lines.find(({ kind }) => kind === 'language-entry')
    assert.ok(line)
    fixture.clock.settleCost = 10
    const folder = createFolder(fixture.options)
    await folder.pass()
    await appendFile(fixture.source, await readFile(peer.part(line.file)))
    fixture.clear()
    const report = await folder.pass()
    assert.deepEqual(fixture.computer.headwords(), ['先', '遅着'].sort())
    assert.ok((await fixture.computer.content()).lines.some(({ raw }) => raw === line.raw))
    assert.deepEqual(counts(report, fixture.old), [1, 0, 0])
    assert.equal(fixture.calls.drive, 0)
  }))

test('P6 consecutive aborted attempts pace the next retry for the full pause', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const folder = createFolder(fixture.options)
    fixture.control.answer = 'unconfirmed'
    fixture.clock.settleCost = 10
    await folder.pass()
    const late = sound(fixture.old, fixture.computer.root, 19)
    await put(late.source, late.bytes)
    let failures = 0
    for (const time of [1_110, 1_187]) {
      fixture.clock.time = time
      // A genuine save ensures the ordinary phase does work if the retry is wrongly paced.
      fixture.computer.createNote('題', 'Pending while the store fails')
      fixture.clock.settleCost = 7
      fixture.control.settle = () => {
        failures++
        throw Error('The store broke off the pass')
      }
      await assert.rejects(folder.pass(), /store broke off/)
      fixture.control.settle = () => {}
      fixture.clock.time = time + 76
      fixture.clear()
      await folder.pass()
      assert.equal(existsSync(late.target), false, 'the aborted attempt still paces publication')
      assert.deepEqual(fixture.calls.asked, [])
    }
    assert.equal(failures, 2)
    fixture.clock.time = 1_264
    await folder.pass()
    await unchanged(late.target, late.bytes)
    await unchanged(late.source, late.bytes)
  })
)

test(
  'P7 moving the calendar backwards and forwards leaves the monotonic deadline alone',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      fixture.control.answer = 'unconfirmed'
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      await folder.pass()
      fixture.control.answer = 'confirmed'
      for (const offset of [-40, 40]) {
        fixture.computer.skew = offset * 86_400_000
        fixture.clear()
        await folder.pass()
        assert.deepEqual(fixture.calls.asked, [])
        await unchanged(fixture.source, fixture.bytes)
      }
      fixture.clock.time = 1_110
      await folder.pass()
      assert.equal(await bytesAt(fixture.source), null)
    })
)

test('P8 an unopened source in carry.finish still paces the retry', () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const folder = createFolder(fixture.options)
    fixture.clock.settleCost = 10
    await folder.pass()
    const late = sound(fixture.old, fixture.computer.root, 23)
    const aside = path.join(world.directory, 'Offline audio')
    await put(late.source, late.bytes)

    let block = true
    let reads = 0
    const stop = watchPathAccess((operation, file) => {
      if (operation !== 'createReadStream' || file !== late.source) return
      reads++
      if (!block) return
      fixture.clock.time += 7
      // The comparison has found the name, but the ensuing open sees a missing source.
      renameSync(file, aside)
    })
    try {
      fixture.clock.time = 1_110
      const failed = await folder.pass()
      assert.equal(reads, 1)
      assert.ok(
        failed.skipped.some(({ file, reason }) => file === late.source && reason === 'unopened')
      )
      assert.equal(existsSync(late.target), false)
      block = false
      await rename(aside, late.source)
      for (const time of [1_124, 1_186]) {
        fixture.clock.time = time
        await folder.pass()
        assert.equal(reads, 1, 'the failed comparison still paces retries')
        assert.equal(existsSync(late.target), false)
      }
      fixture.clock.time = 1_187
      await folder.pass()
      assert.ok(reads > 1)
      await unchanged(late.target, late.bytes)
      await unchanged(late.source, late.bytes)
    } finally {
      stop()
    }
  }))

test('P9 the default clock follows performance.now', async (context) =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const clock = context.mock.method(performance, 'now', () => fixture.clock.time)
    const calendar = context.mock.method(Date, 'now', () => 50_000)
    try {
      const folder = createFolder({ ...fixture.options, elapsed: undefined })
      fixture.clock.settleCost = 10
      await folder.pass()
      assert.ok(fixture.calls.drive > 0)
      fixture.clear()
      fixture.clock.time = 1_109
      await folder.pass()
      assert.equal(fixture.calls.drive, 0)
      fixture.clock.time++
      await folder.pass()
      assert.ok(fixture.calls.drive > 0)
    } finally {
      clock.mock.restore()
      calendar.mock.restore()
    }
  }))

test('P10 startDatabase uses the supplied elapsed clock for actual passes', async (context) =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    // Freezing the default distinguishes a forwarded clock from a dropped seam.
    const clock = context.mock.method(performance, 'now', () => 1_000)
    const { port1, port2 } = new MessageChannel()
    const receive = async () => {
      const [message] = (await once(port1, 'message', {
        signal: AbortSignal.timeout(5_000)
      })) as [ThreadMessage]
      return message
    }
    let ready = false
    let elapsed = 1_000
    let proofReads = 0
    let charged = false
    let id = 0
    const callPass = async () => {
      const reply = receive()
      port1.postMessage({ type: 'call', id: ++id, command: 'folder.pass', input: { full: false } })
      const result = await reply
      assert.ok(result.type === 'reply' && result.ok, JSON.stringify(result))
      assert.equal(result.id, id)
    }
    try {
      const start = receive()
      await startDatabase(
        port2 as unknown as ServerPort,
        {
          kind: 'lingo-craft-database',
          file: path.join(world.directory, 'worker.db'),
          backupDirectory: path.join(world.directory, 'worker-backups'),
          deviceId: world.newId(),
          libraryId: fixture.computer.libraryId,
          folderRoot: fixture.computer.root,
          former: [{ root: fixture.old, library: fixture.computer.libraryId }]
        },
        {
          now: fixture.computer.now,
          elapsed: () => elapsed,
          files: {
            ...fixture.disk,
            read(file) {
              if (file === fixture.target) {
                proofReads++
                if (!charged) elapsed += 10
                charged = true
              }
              return fixture.disk.read(file)
            }
          }
        }
      )
      const status = await start
      ready = status.type === 'ready'
      assert.ok(ready, JSON.stringify(status))
      await callPass()
      assert.ok(proofReads > 0)
      proofReads = 0
      elapsed = 1_109
      await callPass()
      assert.equal(proofReads, 0)
      elapsed++
      await callPass()
      assert.ok(proofReads > 0, 'the due pass rechecks the proof')
    } finally {
      try {
        if (ready) {
          const closed = receive()
          port1.postMessage({ type: 'close', id: ++id })
          const reply = await closed
          assert.ok(reply.type === 'reply' && reply.ok && reply.id === id)
        }
      } finally {
        port1.close()
        port2.close()
        clock.mock.restore()
      }
    }
  }))
