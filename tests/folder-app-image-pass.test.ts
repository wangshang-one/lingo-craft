import { blockDrive, observeDrive } from './image-drive'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile, rm } from 'node:fs/promises'
import { PNG, imagesOf } from './folder-app-images'
import {
  until,
  withLibrary,
  mark,
  markerOf,
  ownOf,
  within,
  HELD,
  withPipe,
  breathe,
  watch,
  namesIn,
  type Program
} from './folder-app-support'
import { lineText, put, readPart } from './folder-support'
import {
  paste,
  whole,
  waitingFile,
  published,
  shown,
  png,
  objectDir,
  savePicture
} from './image-fixtures'

// Pause at the drive boundary, without predicting which asset the folder chooses first.
const writing = '/images/[^/]+[.]png$'
async function reached(
  p: Program,
  pass: ReturnType<Program['pass']>,
  count = 0,
  when: 'before' | 'after' = 'before'
) {
  const done = watch(pass)
  await until('the image write', () => p.events('replace', writing, when) > count || done.done)
  assert.ok(p.events('replace', writing, when) > count, 'the pass reached an image')
}
for (const when of ['first', 'later', 'during'] as const)
  test('I4 another marker ' + when, () =>
    withLibrary(async (p, root, lib) => {
      const other = randomUUID()
      const inputs = [PNG, png(1), png(2)]
      const pictures = []
      for (const input of inputs) pictures.push(await paste(p, input))
      const original = await readFile(markerOf(root))
      const theirs = path.join(root, 'Lingo Craft', other, 'images', 'other.png')
      await put(theirs, PNG)
      const previous = p.events('replace', writing)
      const logs = '/images/index/.*[.]jsonl$'
      const appended = p.events('append', logs, 'after')
      const release =
        when === 'first'
          ? p.order(['append'], logs, 'hold', 'after')
          : p.order(['replace'], writing, 'hold', when === 'later' ? 'after' : 'before')
      const pass = p.pass()
      try {
        if (when === 'first') {
          const over = watch(pass)
          await until(
            'records written before first image',
            () => p.events('append', logs, 'after') > appended || over.done
          )
          assert.ok(p.events('append', logs, 'after') > appended)
          assert.ok(p.underWay('append', logs))
          assert.equal(p.events('replace', writing), previous)
          const written = (await readPart(root)).lines
          for (const pic of pictures)
            assert.ok(written.some((line) => line.id === pic.asset.assetId))
          await mark(root, other)
        } else {
          await reached(p, pass, previous, when === 'later' ? 'after' : 'before')
          assert.ok(p.underWay('replace', writing))
          await mark(root, other)
        }
      } finally {
        release()
      }
      await pass
      const count = when === 'first' ? 0 : 1
      assert.equal(p.events('replace', writing) - previous, count, 'nothing follows the exchange')
      assert.equal(pictures.filter((pic) => existsSync(published(root, pic))).length, count)
      for (const [index, pic] of pictures.entries()) {
        const file = published(root, pic)
        const local = waitingFile(p, pic)
        if (existsSync(file)) await whole(file, inputs[index])
        else await whole(local, inputs[index])
      }
      assert.equal((await namesIn(path.join(root, 'Lingo Craft', other))).length, 1)
      await whole(theirs, PNG)
      await writeFile(markerOf(root), original)
      await p.sent()
      for (const [i, pic] of pictures.entries())
        await whole(published(root, pic), i === 0 ? PNG : png(i))
      assert.equal((await p.app.status()).library, lib)
    })
  )

test('I4 a newer record holds its image but not the next one', () =>
  withLibrary(async (p, root, lib) => {
    const pic = await paste(p)
    const newer = lineText({
      library: lib,
      kind: 'managed-asset',
      id: pic.asset.assetId,
      format: 99,
      change: randomUUID(),
      time: p.clock.now().toISOString(),
      data: {}
    })
    await put(ownOf(root, lib, 'images/index/2026-12.other.jsonl'), newer + '\n')
    const second = await paste(p, png(2))
    for (const restart of [false, true]) {
      const result = restart ? await p.restart().then(() => p.app.status()) : await p.pass()
      assert.equal(result.held, 1)
      assert.equal(result.waiting, 2)
      await whole(waitingFile(p, pic), PNG)
      assert.ok(!existsSync(published(root, pic)))
      await whole(published(root, second), png(2))
    }
  }))

test('I7 away, then full, then one refused: unrelated images advance, every file is counted', () =>
  withLibrary(async (p, root) => {
    const one = await paste(p)
    const two = await paste(p, png(2))
    await paste(p, png(3), false)
    const away = root + '.away'
    await rename(root, away)
    try {
      const status = await p.pass()
      assert.equal(status.state, 'missing')
      assert.equal(status.waiting, 4, 'two records and two files')
      assert.ok(!existsSync(root))
      await whole(waitingFile(p, one), PNG)
      await whole(waitingFile(p, two), png(2))
    } finally {
      await rename(away, root)
    }
    // The test cannot fill the system volume. Only the return code is injected.
    const space = p.order(['replace'], writing, { code: 'ENOSPC' })
    const beforeFull = (await p.app.status()).checkedAt
    const failures = p.events('replace', writing, 'failed')
    const full = await p.pass()
    assert.equal(p.events('replace', writing, 'failed') - failures, 2)
    space()
    assert.equal(full.waiting, 2)
    assert.equal(full.skipped.length, 2)
    for (const item of full.skipped) assert.equal(item.reason, 'refused')
    assert.ok(full.checkedAt && full.checkedAt !== beforeFull)
    const allow = p.order(['replace'], one.asset.revision, { code: 'ENOSPC' })
    const beforeOne = (await p.app.status()).checkedAt
    const oneLeft = await p.pass()
    assert.ok(oneLeft.checkedAt && oneLeft.checkedAt !== beforeOne)
    allow()
    assert.equal(oneLeft.waiting, 1)
    await whole(waitingFile(p, one), PNG)
    await whole(published(root, two), png(2))
    assert.ok(!existsSync(waitingFile(p, two)))
    assert.equal((await p.pass()).waiting, 0)
    await whole(published(root, one), PNG)
  }))

test('I7 an unreadable list of objects means unknown, also while the drive hangs', () =>
  withLibrary(async (p) => {
    const a = await paste(p)
    const folder = objectDir(p)
    await rename(folder, folder + '.away')
    await writeFile(folder, 'no directory here')
    try {
      assert.equal((await p.app.status()).waiting, null)
    } finally {
      await rm(folder)
      await rename(folder + '.away', folder)
    }
    await whole(waitingFile(p, a), PNG)
    assert.equal((await p.app.status()).waiting, 2)
  }))

test('I7 I5 a hung write does not hold another paste, a save, the count or the closing', () =>
  withLibrary(async (p, root) => {
    const first = await paste(p)
    const release = p.order(['replace'], writing, 'hold')
    const finished = p.messages.length
    p.app.request('focus')
    try {
      await until(
        'write or end',
        () => p.events('replace', writing) > 0 || p.messages.length > finished
      )
      assert.ok(p.underWay('replace', writing))
      const second = await within('a second paste', paste(p, png(2)), 3000)
      await shown(p, second, 200, png(2))
      const note = await within('saving', savePicture(p, second), 2000)
      assert.ok((await p.details(note)).note.bodyJson.includes(second.asset.assetId))
      const status = await within('count during the write', p.app.status(), 2000)
      assert.equal(status.running, true)
      assert.equal(status.waiting, 4, 'two files, one new record and a note')
      await whole(waitingFile(p, first), PNG)
      await whole(waitingFile(p, second), png(2))
      p.savedAt = Infinity
      const closing = p.app.close()
      await p.limitOfThePass()
      await p.clock.pass(5000)
      assert.equal(await within('the closing', closing, 3000), 'closed')
      await p.stopped()
      await whole(waitingFile(p, first), PNG)
      await whole(waitingFile(p, second), png(2))
      release()
      await p.open()
      await p.sent()
      await whole(published(root, second), png(2))
    } finally {
      release()
    }
  }))

test(
  'I2 the late answer of an abandoned write cannot remove the waiting file',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary((p, root) =>
      withPipe(async (pipe) => {
        const pic = await paste(p)
        const local = waitingFile(p, pic)
        const release = p.order(['replace'], writing, 'hold', 'after')
        const done = p.messages.length
        p.app.request('focus')
        try {
          await until(
            'the write is on disk or the pass ended',
            () => p.events('replace', writing, 'after') > 0 || p.messages.length > done
          )
          assert.equal(p.events('replace', writing, 'after'), 1)
          await whole(published(root, pic), PNG)
          // The response is delayed by the board. A real blocked system read keeps the thread alive
          // through abandonment so the late response really has a chance to remove the file.
          p.keepThread(pipe.name)
          await pipe.reached()
          p.savedAt = Infinity
          const closing = p.app.close()
          await p.limitOfThePass()
          await p.limitOfTheThread()
          await p.clock.pass(HELD)
          assert.equal(await within('the closing', closing), 'held')
          await until('the database is closed after abandonment', () =>
            p.databaseIsClosed().then(
              () => true,
              () => false
            )
          )
          assert.ok(p.underWay('replace', writing))
          const returned = p.events('replace', writing, 'returned')
          release()
          await until(
            'the delayed answer crossed the gate',
            () => p.events('replace', writing, 'returned') === returned + 1
          )
          assert.ok(!p.underWay('replace', writing))
          await until(
            'the worker resumed after the disk response',
            () => p.events('replace', writing, 'resumed') === returned + 1
          )
          await whole(local, PNG)
          pipe.end()
          await p.stopped()
          await whole(local, PNG)
          await p.open()
          await p.sent()
          await whole(published(root, pic), PNG)
          assert.ok(!existsSync(local))
        } finally {
          release()
          pipe.end()
        }
      })
    )
)

test('I4 same digest twice, only the second record is held', () =>
  withLibrary(async (p, root, lib) => {
    const first = await paste(p)
    const other = await paste(p)
    const future = lineText({
      library: lib,
      kind: 'managed-asset',
      id: other.asset.assetId,
      format: 42,
      change: randomUUID(),
      time: p.clock.now().toISOString(),
      data: {}
    })
    await put(ownOf(root, lib, 'images/index/2026-12.other.jsonl'), future + '\n')
    const held = await p.pass()
    await whole(published(root, first), PNG)
    assert.equal(held.held, 1)
    assert.equal((await p.app.status()).waiting, 2)
    assert.ok(
      !(await readPart(root)).lines.some(
        (line) => line.id === other.asset.assetId && line.format === 1
      )
    )
    await whole(waitingFile(p, other), PNG)
    assert.ok(!existsSync(waitingFile(p, first)))
  }))

test('I4 the old shared object stays until the last hold ends', () =>
  withLibrary(async (p, root, lib) => {
    const first = await paste(p)
    const other = await paste(p)
    const legacy = path.join(objectDir(p, lib), other.asset.revision)
    if (!existsSync(legacy)) await rename(waitingFile(p, first), legacy)
    if (existsSync(waitingFile(p, other))) await rm(waitingFile(p, other))
    const future = lineText({
      library: lib,
      kind: 'managed-asset',
      id: other.asset.assetId,
      format: 42,
      change: randomUUID(),
      time: p.clock.now().toISOString(),
      data: {}
    })
    const log = ownOf(root, lib, 'images/index/2026-12.other.jsonl')
    await put(log, future + '\n')
    const status = await p.pass()
    assert.equal(status.held, 1)
    assert.equal(status.waiting, 2, 'one held record and one shared file')
    await whole(legacy, PNG)
    assert.ok(!existsSync(published(root, first)))
    const lines = (await readPart(root)).lines.filter((l) => l.format === 1)
    assert.ok(lines.some((l) => l.id === first.asset.assetId))
    assert.ok(!lines.some((l) => l.id === other.asset.assetId))
    // Model a reader upgrade on this synthetic profile. A hold survives deleting the remote log alone.
    const away = root + '.away'
    await rename(root, away)
    try {
      await p.close()
    } finally {
      await rename(away, root)
    }
    await rm(log)
    const db = new DatabaseSync(p.databaseOf(lib))
    try {
      assert.equal(
        db
          .prepare('DELETE FROM folder_newer WHERE kind=? AND id=?')
          .run('managed-asset', other.asset.assetId).changes,
        1
      )
    } finally {
      db.close()
    }
    await p.open()
    await p.sent()
    assert.equal((await p.app.status()).held, 0)
    assert.equal((await p.app.status()).waiting, 0)
    assert.ok(
      (await readPart(root)).lines.some((l) => l.id === other.asset.assetId && l.format === 1)
    )
    await whole(published(root, other), PNG)
    assert.ok(!existsSync(legacy))
  }))

test('I5 I7 an unrelated local paste can be confirmed before an earlier response', () =>
  withLibrary(async (p, root) => {
    const first = await paste(p)
    const release = p.order(['replace'], writing, 'hold', 'after')
    const pass = p.pass()
    let preview: Awaited<ReturnType<typeof paste>>
    try {
      await reached(p, pass, 0, 'after')
      assert.ok(p.underWay('replace', writing))
      preview = await paste(p, png(8), false)
      await whole(waitingFile(p, preview), png(8))
      await shown(p, preview, 200, png(8))
      const taken = await imagesOf(p).service.api.adopt(preview.requestId)
      assert.ok(taken.ok)
      await whole(waitingFile(p, first), PNG)
      await whole(waitingFile(p, taken), png(8))
      await whole(published(root, first), PNG)
      assert.equal((await p.app.status()).waiting, 3)
    } finally {
      release()
      await pass
    }
    await p.sent()
    await whole(published(root, first), PNG)
    await whole(published(root, preview), png(8))
  }))

test('I7 hang in the names of the images, no record waiting and the drive never replies', () =>
  withLibrary(async (p, root) => {
    const example = await paste(p)
    await p.sent()
    await whole(published(root, example), PNG)
    const held = p.order(['names'], '/images$', 'never')
    const count = p.messages.length
    const seen = p.events('names', '/images$')
    p.app.request('focus')
    try {
      await until(
        'names or the message',
        () => p.events('names', '/images$') > seen || p.messages.length > count
      )
      assert.ok(p.underWay('names', '/images$'))
      const answer = await within('local save', paste(p, png(5)), 3000)
      await shown(p, answer, 200, png(5))
      assert.equal((await within('count', p.app.status(), 2000)).waiting, 2)
      p.savedAt = Infinity
      const end = p.app.close()
      await p.limitOfThePass()
      await p.clock.pass(5000)
      assert.equal(await within('a closing without the drive', end), 'closed')
      await p.stopped()
      await whole(waitingFile(p, answer), png(5))
    } finally {
      held()
    }
  }))

test('I7 a folder that really went away is not recreated by serving or saving', () =>
  withLibrary(async (p, root) => {
    const first = await paste(p)
    await p.sent()
    const away = root + '.away'
    await rename(root, away)
    try {
      await shown(p, first, 503)
      const second = await paste(p, png(18))
      await shown(p, second, 200, png(18))
      await whole(waitingFile(p, second), png(18))
      assert.equal((await p.app.status()).waiting, 2)
      assert.equal(existsSync(root), false)
    } finally {
      await rename(away, root)
    }
    await p.sent()
    await whole(published(root, first), PNG)
  }))

test('I5 cancellation of a second preview cannot remove the first picture', () =>
  withLibrary(async (p, root) => {
    const first = await paste(p)
    const second = await paste(p, PNG, false)
    const { service } = imagesOf(p)
    await service.api.cancel(second.requestId)
    await whole(waitingFile(p, first), PNG)
    await shown(p, first)
    await p.sent()
    await whole(published(root, first), PNG)
  }))

test('I5 a second save of the same bytes has its own file until the response comes back', () =>
  withLibrary(async (p, root) => {
    const first = await paste(p)
    const second = await paste(p)
    const preview = await paste(p, png(1), false)
    const hold = p.order(['replace'], writing, 'hold', 'after')
    const round = p.pass()
    try {
      await reached(p, round, 0, 'after')
      assert.ok(p.underWay('replace', writing))
      await whole(published(root, first), PNG)
      await shown(p, preview, 200, png(1))
      await whole(waitingFile(p, first), PNG)
      await whole(waitingFile(p, second), PNG)
      assert.equal((await p.app.status()).waiting, 2)
    } finally {
      hold()
      await round
    }
    await p.sent()
    assert.equal((await p.app.status()).waiting, 0)
    await whole(published(root, second), PNG)
    await whole(waitingFile(p, preview), png(1))
  }))

test('I8 I7 six images requested together wait for the disk and all decode', () =>
  withLibrary(async (p, root) => {
    const pictures: Awaited<ReturnType<typeof paste>>[] = []
    for (let i = 1; i <= 6; i++) pictures.push(await paste(p, png(i)))
    await p.sent()
    const { service } = imagesOf(p)
    const drive = observeDrive(root, () => breathe(2))
    try {
      await Promise.all(
        pictures.map(async (pic, index) => {
          assert.ok(!existsSync(waitingFile(p, pic)))
          const response = await service.serve(new Request(pic.url))
          assert.equal(response.status, 200)
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), png(index + 1))
        })
      )
      drive.check()
      assert.deepEqual(
        drive.images,
        new Set(pictures.map((pic) => path.basename(published(root, pic))))
      )
      assert.equal(drive.peak, 1)
    } finally {
      drive.restore()
    }
  }))

// Capture the original timer before node:test redirects timers, including timers/promises.
const realNow = performance.now.bind(performance)
const wallTimer = globalThis.setTimeout
const realDelay = (ms: number) => new Promise<void>((resolve) => wallTimer(resolve, ms))

test(
  'I7 block each folder call in turn, including after the queue deadline',
  { skip: process.platform !== 'win32' },
  async (t) =>
    withLibrary(async (p, root) => {
      const pictures: Awaited<ReturnType<typeof paste>>[] = []
      for (let i = 1; i <= 6; i++) pictures.push(await paste(p, png(i)))
      await p.sent()
      const batch = (service: ReturnType<typeof imagesOf>['service']) =>
        Promise.all(pictures.map((pic) => service.serve(new Request(pic.url))))
      const healthy = observeDrive(root)
      try {
        const responses = await batch(imagesOf(p).service)
        healthy.check()
        for (const response of responses) assert.equal(response.status, 200)
        assert.ok(healthy.calls > 0, 'no folder access')
      } finally {
        healthy.restore()
      }
      t.diagnostic(healthy.calls + ' folder calls on a healthy disk')
      for (let at = 1; at <= healthy.calls; at++) {
        const { service } = imagesOf(p)
        await withPipe(async (pipe) => {
          const { drive, finish } = blockDrive(root, pipe.name, at)
          // Only advance application time. The pipe and watchdog use real time.
          t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
          let elapsed = 0
          const clock = t.mock.method(performance, 'now', () => realNow() + elapsed)
          const pending = watch(batch(service))
          try {
            const end = realNow() + 4000
            while (!pipe.count() && !pending.done && realNow() < end) await realDelay(2)
            drive.check()
            assert.equal(pipe.count(), 1, 'did not reach folder call ' + at)
            await realDelay(50)
            elapsed += 10001
            t.mock.timers.tick(10001)
            const limit = realNow() + 1500
            while (!pending.done && realNow() < limit) await realDelay(2)
            drive.check()
            assert.equal(drive.calls, at)
            assert.ok(pending.done, 'six replies by the deadline at call ' + at)
            const responses = await pending.promise
            assert.ok(responses.some((response) => response.status === 503))
            for (const response of responses) assert.ok([200, 503].includes(response.status))
            // A follow-up must go to the very same queue.
            const follow = watch(service.serve(new Request(pictures[0].url)))
            const bound = realNow() + 1500
            while (!follow.done && realNow() < bound) await realDelay(2)
            drive.check()
            assert.ok(follow.done, 'immediate answer while call ' + at + ' is still out')
            assert.equal((await follow.promise).status, 503)
            assert.equal(drive.active, 1)
            assert.equal(pipe.count(), 1)
            assert.equal(drive.calls, at)
          } finally {
            clock.mock.restore()
            t.mock.timers.reset()
            pipe.end()
            await finish()
            await within('batch after release', pending.promise)
          }
        })
      }
    })
)

test(
  'I7 six requests on a blocked disk together with a real pass',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (p, root) =>
      withPipe(async (pipe) => {
        const pictures: Awaited<ReturnType<typeof paste>>[] = []
        for (let i = 1; i <= 6; i++) pictures.push(await paste(p, png(i)))
        await p.sent()
        const { service } = imagesOf(p)
        const paths = pictures.map((pic) => published(root, pic))
        for (const [index, file] of paths.entries()) await whole(file, png(index + 1))
        const { drive, finish } = blockDrive(root, pipe.name)
        const start = Date.now()
        const pending = Promise.all(pictures.map((pic) => service.serve(new Request(pic.url))))
        const closingPass = withPipe(async (blocked) => {
          p.realPipe(blocked.name)
          p.app.request('focus')
          try {
            await blocked.reached()
            await pipe.reached()
            drive.check()
            assert.equal(drive.calls, 1)
            assert.equal(blocked.count(), 1)
            const local = await within('paste with blocked reads', paste(p), 3000)
            const localAnswer = await within(
              'local preview',
              service.serve(new Request(local.url)),
              1500
            )
            assert.equal(localAnswer.status, 200)
            assert.deepEqual(Buffer.from(await localAnswer.arrayBuffer()), PNG)
            await within('save with blocked reads', savePicture(p, local), 2000)
            const live = await within('count', p.app.status(), 1500)
            assert.ok(live.running)
            assert.equal(live.waiting, 3, 'a new image, record and note while the pass is blocked')
            for (const answer of await within('queue deadline includes waiting', pending, 12000))
              assert.equal(answer.status, 503)
            assert.ok(Date.now() - start >= 9500 && Date.now() - start < 13000)
            drive.check()
            assert.equal(drive.calls, 1)
            assert.equal(pipe.count(), 1)
            assert.equal(
              (
                await within(
                  'an already blocked drive',
                  service.serve(new Request(pictures[0].url)),
                  1500
                )
              ).status,
              503
            )
            drive.check()
            assert.equal(drive.calls, 1)
            p.savedAt = Infinity
            const closing = p.app.close()
            await p.limitOfThePass()
            await p.limitOfTheThread()
            await p.clock.pass(HELD)
            assert.equal(await within('closing while the drive hangs', closing, 3000), 'held')
          } finally {
            p.realPipe()
            blocked.end()
            pipe.end()
          }
        })
        try {
          await closingPass
        } finally {
          pipe.end()
          await finish()
          await within('queue after release', pending)
        }
        await p.stopped()
        await p.open()
        await p.sent()
        for (const [i, pic] of pictures.entries()) await shown(p, pic, 200, png(i + 1))
      })
    )
)
