import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rm } from 'node:fs/promises'
import { killedAt, namesIn, ownOf, withLibrary, type Program } from './folder-app-support'
import { DAY, put } from './folder-support'
import { locked } from './image-lock'
import {
  assessed,
  configure,
  copyBytes,
  days,
  deliver,
  inDrive,
  initial,
  line,
  placement,
  recordingPath,
  sample,
  serve,
  speechOf,
  view,
  waiting,
  whole,
  wish,
  withPeer
} from './recording-support'

async function acknowledgeOnce(p: Program) {
  const notice = (await p.app.status()).gone
  assert.ok(notice, 'the first pass that could decide reports what went missing')
  assert.equal(notice.count, 0)
  assert.equal(notice.recordings, 1)
  assert.ok(Number.isSafeInteger(notice.upTo) && notice.upTo > 0)
  assert.deepEqual((await p.pass()).gone, notice, 'a further pass does not report the loss twice')
  await p.app.noted(notice.upTo)
  await p.restart()
  assert.equal((await p.app.status()).gone, null, 'the same loss is not told again after restart')
}

for (const withKept of [false, true]) {
  test(`A6 T6 an expired plain file crosses a late Keep ${withKept ? 'with' : 'without'} its kept copy`, () =>
    withLibrary(async (a, root) =>
      withPeer(a, async (b, other) => {
        const old = sample(35)
        const recent = sample(36)
        const id = old.requestId
        const speech = speechOf(a)
        await configure(speech)
        await assessed(speech, old)
        await a.sent()
        const plainA = inDrive(a, root, initial(id))
        const plainB = inDrive(b, other, initial(id))
        await a.pass()
        await deliver(b, other, await line(root, id))
        await copyBytes(plainA, plainB)
        await b.pass()
        await days(a, 28)
        await days(b, 29)

        const onB = speechOf(b)
        await configure(onB)
        await assessed(onB, recent)
        await b.sent()
        await deliver(a, root, await line(other, recent.requestId))
        await copyBytes(
          inDrive(b, other, initial(recent.requestId)),
          inDrive(a, root, initial(recent.requestId))
        )
        await a.pass()
        await whole(plainA, old.audio)
        await whole(plainB, old.audio)

        await a.close()
        await killedAt({
          do: 'recording-wish',
          userData: a.userData,
          time: a.board.time,
          request: id,
          prior: null,
          stopAt: 'after wish commit'
        })
        await whole(plainA, old.audio)
        assert.deepEqual(await namesIn(ownOf(root, b.db.status.libraryId, 'recordings/kept')), [])

        // B has thirty observations of the old name and just one of the recent name.
        // The clock leap adds a single observed day, despite the elapsed years.
        b.clock.tick(3 * 365 * DAY)
        await b.pass()
        await whole(plainB, null)
        assert.equal((await view(onB, old)).recordingState, 'expired')
        assert.equal((await b.app.status()).gone, null, 'B has not received the Keep yet')
        await serve(onB, recent.requestId, 200, recent.audio)

        await rm(plainA) // Deliver B's deletion before delivering A's wish.
        a.board.time = b.board.time
        if (!withKept && process.platform === 'win32') {
          // The drive offers a candidate that is wrong but cannot yet be read. An actual
          // exclusive handle stops the first pass from deciding whether the bytes are lost.
          const bad = old.audio.subarray(0, 90)
          await put(plainA, bad)
          await locked(plainA, async () => {
            await a.open()
            assert.equal((await a.app.status()).gone, null)
          })
          assert.equal((await a.pass()).gone?.recordings, 1)
          await whole(plainA, bad)
          await rm(plainA)
        } else await a.open()
        const yes = await line(root, id, 'recording-keep')
        const keptName = placement(id, yes.change, true)
        const keptA = inDrive(a, root, keptName)
        const keptB = inDrive(b, other, keptName)
        await whole(keptA, null)
        await whole(waiting(a, id), null)
        await acknowledgeOnce(a)
        await serve(speechOf(a), recent.requestId, 200, recent.audio)

        if (!withKept) {
          await deliver(b, other, yes)
          await b.pass()
          await whole(keptB, null)
          await acknowledgeOnce(b)
        }

        await put(plainA, old.audio)
        assert.equal((await a.pass()).gone, null)
        await whole(keptA, old.audio)
        assert.equal((await view(speechOf(a), old)).keep, 'yes')
        await copyBytes(keptA, keptB)
        if (withKept) await deliver(b, other, yes)
        assert.equal((await b.pass()).gone, null)
        await whole(keptB, old.audio)
        assert.equal((await view(speechOf(b), old)).keep, 'yes')
      })
    ))
}

test('A6 T6 seen history survives a real end just before the waiting unlink', () =>
  withLibrary(async (a, root, lib) =>
    withPeer(a, async (b, other) => {
      const take = sample(37)
      const id = take.requestId
      const local = waiting(a, id)
      const plain = inDrive(a, root, initial(id))
      await assessed(speechOf(a), take)
      const block = a.order(['replace'], recordingPath, { code: 'EIO' })
      await a.close()
      block()
      await killedAt({
        do: 'recording',
        work: 'pass',
        userData: a.userData,
        time: a.board.time,
        request: id,
        sound: 37,
        stopAt: 'before removal'
      })
      await whole(local, take.audio)
      await whole(plain, take.audio)

      await deliver(b, other, await line(root, id))
      await copyBytes(plain, inDrive(b, other, initial(id)))
      await b.pass()
      await wish(b, id, true, null)
      await b.sent()
      const yes = await line(other, id, 'recording-keep')
      // Finish only the interrupted unlink, with no database writes, then simulate the
      // drive's loss of the published file. The recovered program needs the durable row.
      await rm(local)
      await rm(plain)
      await put(ownOf(root, lib, yes.file), yes.raw + '\n')
      await a.open()
      await acknowledgeOnce(a)
    })
  ))
