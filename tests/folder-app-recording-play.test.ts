import { blockDrive } from './image-drive'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { SpeechErrorCode } from '../src/shared/contracts/speech'
import { HELD, LIMIT, until, withLibrary, within, withPipe } from './folder-app-support'
import { locked } from './image-lock'
import { observeRecordingDisk } from './recording-disk'
import {
  assessed,
  atCall,
  configure,
  days,
  inDrive,
  initial,
  newer,
  proof,
  recordingPath,
  sample,
  score,
  serve,
  sha,
  speechOf,
  url,
  waiting,
  whole
} from './recording-support'

const realDelay = delay

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

test('A14 a removal leaves answers already started whole and later requests missing', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    await configure(speech)
    const request = sample(61)
    const id = request.requestId
    await assessed(speech, request)
    await p.sent()
    const file = inDrive(p, root, initial(id))
    await whole(file, request.audio)
    if (process.platform === 'win32')
      await locked(file, () => serve(speech, id, 503).then(() => {}))
    const full = await serve(speech, id, 200)
    assert.equal(full.headers.get('content-type'), 'audio/wav')
    const part = await serve(speech, id, 206, undefined, 'bytes=44-63')
    assert.equal(part.headers.get('content-range'), `bytes 44-63/${request.audio.length}`)
    await rm(file)
    assert.equal(proof(new Uint8Array(await full.arrayBuffer())), proof(request.audio))
    assert.equal(
      proof(new Uint8Array(await part.arrayBuffer())),
      proof(request.audio.subarray(44, 64))
    )
    await serve(speech, id, 404)
    await serve(speech, id, 404, undefined, 'bytes=44-63')
  }))

test('A14 an unreadable folder preserves playback and the known locations of recordings', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const present = sample(66)
    const expired = sample(67)
    const deleted = sample(68)
    const takes = [present, expired, deleted]
    // Leave one recording pending so retrying during the outage would send if it could read.
    assert.equal((await assessed(speech, present)).status, 'pending')
    await configure(speech)
    await assessed(speech, expired)
    await assessed(speech, deleted)
    await p.sent()
    await p.pass()
    assert.ok(
      (await speech.space.remove(deleted.requestId, { digest: sha(deleted.audio), change: null }))
        .ok
    )
    await days(p, 30)

    const id = present.requestId
    const file = inDrive(p, root, initial(id))
    const paid = speech.calls.length
    assert.equal(paid, 2)
    await whole(waiting(p, id), null)
    await serve(speech, id, 200, present.audio)

    async function shown() {
      const history = await speech.api.attempts(present.text, present.language)
      const space = await speech.space.list()
      assert.ok(history.ok && space.ok)
      return takes.map(({ requestId }) => {
        const attempt = history.attempts.find(({ id }) => id === requestId)
        const row = space.value.files.find(({ id }) => id === requestId)
        assert.ok(attempt && row, 'the attempt remains in both lists')
        return {
          history: attempt.recordingState,
          address: attempt.recording,
          space: row.recordingState
        }
      })
    }
    const before = [
      { history: 'available', address: url(id), space: 'available' },
      { history: 'expired', address: null, space: 'expired' },
      { history: 'deleted', address: null, space: 'deleted' }
    ]
    assert.deepEqual(await shown(), before)

    async function unavailable() {
      const states = await shown()
      // Use the address already learned before the outage. Even if history loses it,
      // the real asset handler must still distinguish this failure from a missing file.
      await serve(speech, id, 503)
      assert.equal((await speech.api.retryAssessment(id)).ok, false)
      assert.equal(speech.calls.length, paid, 'no assessment is sent without the bytes')
      await p.pass()
      return states
    }

    const offline = path.join(p.directory, 'offline-library')
    await p.move(root, offline)
    let whileAway: Awaited<ReturnType<typeof shown>>
    try {
      await assert.rejects(readdir(root), { code: 'ENOENT' })
      whileAway = await unavailable()
      await whole(inDrive(p, offline, initial(id)), present.audio)
    } finally {
      await p.move(offline, root)
    }
    assert.deepEqual(await shown(), before, 'the root came back')

    const directory = path.dirname(file)
    const away = directory + ' unavailable'
    await rename(directory, away)
    let whileRefused: Awaited<ReturnType<typeof shown>>
    try {
      // The chosen root and its marker are readable, but the OS refuses this listing.
      await writeFile(directory, '', { flag: 'wx' })
      await assert.rejects(readdir(directory), { code: 'ENOTDIR' })
      whileRefused = await unavailable()
      await whole(path.join(away, path.basename(file)), present.audio)
    } finally {
      await rm(directory, { force: true })
      await rename(away, directory)
    }
    assert.deepEqual(await shown(), before, 'the recording directory came back')
    await serve(speech, id, 200, present.audio)
    await rm(file)
    await p.pass()
    await serve(speech, id, 404)
    assert.deepEqual(await shown(), [
      { history: 'missing', address: null, space: 'missing' },
      ...before.slice(1)
    ])
    assert.equal(speech.calls.length, paid)
    assert.deepEqual(
      { whileAway, whileRefused },
      { whileAway: before, whileRefused: before },
      'an incomplete listing must keep the playback address and preserve known removal states'
    )
  }))

test(
  'A3 A14 a late answer from an abandoned pass, and recording while playback waits for a real pipe',
  { skip: process.platform !== 'win32' },
  (t) =>
    withLibrary(async (p, root) =>
      withPipe(async (readPipe) =>
        withPipe(async (writePipe) => {
          const speech = speechOf(p)
          const onDrive = sample(62)
          const bringing = sample(63)
          await assessed(speech, onDrive)
          await p.sent()
          await assessed(speech, bringing)
          const local = waiting(p, bringing.requestId)
          const destination = inDrive(p, root, initial(bringing.requestId))
          const count = p.events('replace', recordingPath, 'after')
          const resumed = p.events('replace', recordingPath, 'resumed')
          // Real writes, but their answer is parked. A separate, real Win32 pipe keeps the
          // thread alive so that a late answer cannot hide an unsafe removal by dying first.
          const release = p.order(['replace'], recordingPath, 'hold', 'after')
          p.keepThread(writePipe.name)
          p.app.request('focus')
          const reading = blockDrive(path.dirname(destination), readPipe.name)
          let play: Promise<Response> | undefined
          let closing: ReturnType<typeof p.app.close> | undefined
          const realNow = performance.now.bind(performance)
          let time = 0
          const clock = t.mock.method(performance, 'now', () => realNow() + time)
          try {
            await until(
              'the real folder write, before its answer',
              () => p.events('replace', recordingPath, 'after') > count,
              3500
            )
            await withinOnRealTime('thread read', writePipe.reached())
            t.mock.timers.enable({ apis: ['setTimeout'] })
            play = speech.host.serve(new Request(url(onDrive.requestId)))
            const limit = realNow() + 3500
            while (readPipe.count() === 0 && realNow() < limit) await realDelay(2)
            assert.equal(readPipe.count(), 1, 'playback reached the real pipe')
            reading.drive.check()
            const second = sample(64)
            await withinOnRealTime(
              'new recording is saved while drive is silent',
              assessed(speech, second)
            )
            await whole(waiting(p, second.requestId), second.audio)
            await withinOnRealTime('note can be saved too', p.note('語', '声'))
            // The injection supplies the same clock used by the main-process folder queue.
            // Advance both clock implementations, leaving the OS pipes and the watchdog real.
            time = 10_001
            t.mock.timers.tick(time)
            t.mock.timers.reset()
            await p.clock.pass(time)
            assert.equal((await withinOnRealTime('playback deadline', play)).status, 503)
            assert.equal(reading.drive.calls, 1)
            assert.equal(
              (
                await withinOnRealTime(
                  'same blocked queue',
                  speech.host.serve(new Request(url(onDrive.requestId)))
                )
              ).status,
              503
            )
            assert.equal(reading.drive.calls, 1)

            closing = p.app.close()
            await p.limitOfThePass()
            await p.limitOfTheThread()
            await p.clock.pass(HELD)
            assert.equal(await withinOnRealTime('closing with the held worker', closing), 'held')
            release()
            // Release the late answer while the thread is still alive, then release the pipe.
            await withinOnRealTime('late write has returned to the pass', waitForReturn())
            writePipe.end()
            await p.stopped()
            readPipe.end()
            await reading.finish()
            await whole(destination, bringing.audio)
            await whole(local, bringing.audio)
            await whole(waitingBeforeRestart(second.requestId), second.audio)
          } finally {
            t.mock.timers.reset()
            clock.mock.restore()
            release()
            readPipe.end()
            writePipe.end()
            await reading.finish()
            if (play) await within('playback settled', play)
            if (closing) await closing
          }
          await p.open()
          await p.sent()
          await whole(waiting(p, bringing.requestId), null)
          function waitingBeforeRestart(id: string) {
            return path.join(path.dirname(local), id + '.wav')
          }
          async function waitForReturn() {
            await until(
              'late replace continuation',
              () => p.events('replace', recordingPath, 'resumed') > resumed,
              3500
            )
          }
        })
      )
    )
)

async function withinOnRealTime<T>(what: string, work: Promise<T>): Promise<T> {
  const timer = new AbortController()
  try {
    return await Promise.race([
      work,
      realDelay(3500, undefined, { signal: timer.signal }).then(() => assert.fail(what))
    ])
  } finally {
    timer.abort()
  }
}

test('A15 Assess again sends the same readable plain WAV as playback when kept cannot be listed', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(69)
    const id = request.requestId
    assert.equal((await assessed(speech, request)).status, 'pending')
    await configure(speech)
    await p.sent()
    await whole(waiting(p, id), null)
    const file = inDrive(p, root, initial(id))
    const kept = inDrive(p, root, 'recordings/kept')
    const away = kept + ' unavailable'
    await mkdir(kept, { recursive: true })
    await rename(kept, away)
    try {
      // The OS refuses to enumerate kept/, while the ordinary file and marker are readable.
      await writeFile(kept, '', { flag: 'wx' })
      await assert.rejects(readdir(kept), { code: 'ENOTDIR' })
      await serve(speech, id, 200, request.audio)
      assert.equal(speech.calls.length, 0)

      const answer = await speech.api.retryAssessment(id)
      assert.ok(answer.ok, JSON.stringify({ answer, sends: speech.calls.length }))
      assert.equal(speech.calls.length, 1)
      const { body } = speech.calls[0]
      assert.ok(body instanceof Uint8Array)
      assert.equal(proof(body), proof(await readFile(file)), 'Azure receives the checked WAV')
      assert.equal(answer.attempt.id, id)
      assert.equal(answer.attempt.status, 'assessed')
      assert.deepEqual(answer.attempt.result, score)
    } finally {
      await rm(kept, { force: true })
      await rename(away, kept)
    }
  }))

test('A15 Assess again distinguishes damaged, missing and temporarily unreadable recordings', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(70)
    const id = request.requestId
    assert.equal((await assessed(speech, request)).status, 'pending')
    await configure(speech)
    await p.sent()
    const file = inDrive(p, root, initial(id))
    await whole(waiting(p, id), null)
    await whole(file, request.audio)

    async function retryAfterPlayback(status: 422 | 404 | 503) {
      await serve(speech, id, status)
      const answer = await speech.api.retryAssessment(id)
      assert.equal(speech.calls.length, 0, `a ${status} recording must never be sent`)
      return answer
    }

    await writeFile(file, sample(71).audio)
    const damaged = await retryAfterPlayback(422)
    await rm(file)
    const missing = await retryAfterPlayback(404)

    await writeFile(file, request.audio)
    const offline = path.join(p.directory, 'offline-library')
    await p.move(root, offline)
    let unreadable: Awaited<ReturnType<typeof retryAfterPlayback>>
    try {
      await assert.rejects(readdir(root), { code: 'ENOENT' })
      unreadable = await retryAfterPlayback(503)
    } finally {
      await p.move(offline, root)
    }

    const damagedCode = 'audio_damaged' satisfies SpeechErrorCode
    assert.deepEqual(
      { damaged, missing, unreadable },
      {
        damaged: { ok: false, code: damagedCode },
        missing: { ok: false, code: 'not_found' },
        unreadable: { ok: false, code: 'audio_unreadable' }
      }
    )
  }))

for (const change of ['score', 'newer result', 'newer Keep', 'close'] as const) {
  test(`A15 Assess again rechecks after reading: ${change}`, () =>
    withLibrary(async (p, root) => {
      const speech = speechOf(p)
      const request = sample(65)
      const id = request.requestId
      const attempt = await assessed(speech, request)
      assert.equal(attempt.status, 'pending')
      await configure(speech)
      const file = waiting(p, id)
      await whole(file, request.audio)
      const gateRead = gate()
      const gateClose = gate()
      let hit = false
      const undo = observeRecordingDisk(
        (name) => path.normalize(name) === file,
        async (step) => {
          if (step !== 'local readback' || hit) return
          hit = true
          await gateRead.promise
        }
      )
      const retry = speech.api.retryAssessment(id)
      let closing: ReturnType<typeof p.app.close> | undefined
      const release = p.order(['replace'], recordingPath, { code: 'EIO' })
      try {
        await atCall('real WAV read by Assess again', () => hit, retry)
        if (change === 'score') {
          await p.db.call('speaking.finish', {
            id,
            outcome: { kind: 'assessed', result: score, engine: 'test' }
          })
        } else if (change === 'close') {
          const asked = p.asked
          p.save = async () => {
            await gateClose.promise
            return true
          }
          closing = p.app.close()
          await until('close has begun', () => p.asked > asked, LIMIT)
        } else {
          await newer(
            p,
            root,
            request,
            change === 'newer Keep' ? 'recording-keep' : 'speaking-attempt'
          )
          await p.pass()
          assert.ok((await p.app.status()).held)
        }
        gateRead.release()
        if (change === 'close') gateClose.release()
        await within('retry ends after its destination changed', retry, 3500)
        assert.equal(speech.calls.length, 0, 'Azure must not receive the sound after the read')
        await whole(file, request.audio)
      } finally {
        undo()
        gateRead.release()
        gateClose.release()
        if (closing) {
          // A failed implementation can still wait for an explicit resume. Clean it up
          // only after the assertion, so a late paid call cannot pass the test.
          speech.host.resume()
          await closing
          await p.stopped()
        }
        await retry
        release()
      }
    }))
}
