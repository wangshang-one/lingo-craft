import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, rm, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { breathe, killedAt, namesIn, query, withLibrary } from './folder-app-support'
import { put } from './folder-support'
import { locked } from './image-lock'
import { driveSteps, localSteps } from './recording-disk'
import {
  assessed,
  assertRecord,
  configure,
  inDrive,
  initial,
  line,
  sample,
  sha,
  speechOf,
  speechDirectory,
  waiting,
  whole
} from './recording-support'

test('A1 readback and the committed digest precede the first Azure send', () =>
  withLibrary(async (p, root) => {
    const request = sample(1)
    const id = request.requestId
    const speech = speechOf(p, {
      fetch: async () => {
        await whole(waiting(p, id), request.audio)
        await assertRecord(p, id, sha(request.audio))
        return Response.json({ RecognitionStatus: 'NoMatch' })
      }
    })
    await configure(speech)
    const passes = p.passes()
    const result = await assessed(speech, request)
    assert.equal(result.status, 'no_speech')
    assert.equal(speech.calls.length, 1)
    await breathe()
    assert.equal(p.passes(), passes, 'saving does not ask for a pass')
    await p.sent()
    const record = await line(root, id)
    assert.equal(record.format, 3)
    assert.equal(record.data.recordingDigest, sha(request.audio))
    await whole(inDrive(p, root, initial(id)), request.audio)
  }))

for (const step of [...localSteps, 'before record', 'record saved']) {
  test(`A1 real end and refusal at ${step}`, () =>
    withLibrary(async (p) => {
      const directory = speechDirectory(p)
      const database = p.db.status.file
      await p.close()
      for (const stopAt of [step, 'refuse ' + step]) {
        const request = sample(3)
        const id = request.requestId
        if (stopAt === 'refuse before record') {
          // Have real SQLite refuse the insert. Only this test's database has the trigger.
          const db = new DatabaseSync(database)
          try {
            db.exec(`CREATE TRIGGER test_recording_refused BEFORE INSERT ON speaking_attempts
              WHEN NEW.id = '${id}' BEGIN SELECT RAISE(ABORT, 'test recording refusal'); END`)
          } finally {
            db.close()
          }
        }
        await killedAt({
          do: 'recording',
          work: 'save',
          userData: p.userData,
          time: p.board.time,
          request: id,
          sound: 3,
          stopAt
        })
        const rows = await query(database, 'SELECT status FROM speaking_attempts WHERE id = ?', id)
        if (step === 'record saved') {
          assert.deepEqual(rows, [{ status: 'pending' }])
          await whole(pathFor(id), request.audio)
        } else {
          assert.deepEqual(rows, [], 'without the saved record no attempt can be shown')
          if (
            stopAt === step &&
            ['local renamed', 'local readback', 'before record'].includes(step)
          )
            await whole(pathFor(id), request.audio)
        }
        function pathFor(attempt: string) {
          return path.join(directory, initial(attempt))
        }
      }
    }))
}

test('A2 same bytes and equal-length conflicts before and after bringing, including a race', () =>
  withLibrary(async (p, root) => {
    let speech = speechOf(p)
    await configure(speech)
    const request = sample(4)
    const id = request.requestId
    const other = sample(5, id)
    const first = await assessed(speech, request)
    assert.equal(first.status, 'assessed')
    await whole(waiting(p, id), request.audio)
    for (const sent of [false, true]) {
      if (sent) {
        await p.sent()
        await p.restart()
        speech = speechOf(p)
      }
      const repeated = await assessed(speech, request)
      assert.equal(repeated.id, id)
      assert.equal(repeated.status, first.status)
      assert.deepEqual(repeated.result, first.result)
      assert.equal((await speech.api.assess(other)).ok, false)
      await whole(waiting(p, id), sent ? null : request.audio)
      await whole(inDrive(p, root, initial(id)), sent ? request.audio : null)
      assert.equal(speech.calls.length, sent ? 0 : 1, 'a completed assessment is reused')
    }
    const racers = [sample(6), sample(7)]
    racers[1] = { ...racers[1], requestId: racers[0].requestId }
    const race = await Promise.all(racers.map((one) => speech.api.assess(one)))
    assert.equal(race.filter((answer) => answer.ok).length, 1)
    const winner = racers[race.findIndex((answer) => answer.ok)]
    await whole(waiting(p, winner.requestId), winner.audio)
    await p.sent()
    await whole(inDrive(p, root, initial(winner.requestId)), winner.audio)
    assert.equal((await line(root, winner.requestId)).data.recordingDigest, sha(winner.audio))
    assert.equal(speech.calls.length, 1)
  }))

for (const step of driveSteps) {
  test(`A3 real end and refusal at ${step} while bringing`, () =>
    withLibrary(async (p, root) => {
      // Start the worker with the real disk observer installed. Refusals at a specific
      // operation cannot be induced reliably by the drive. All earlier work is real.
      p.recordingStep(step, 'refuse')
      await p.restart()
      const request = sample(8)
      const id = request.requestId
      const local = waiting(p, id)
      const file = inDrive(p, root, initial(id))
      await assessed(speechOf(p), request)
      const before = p.events('thread', '.', 'stands')
      const report = await p.pass()
      assert.ok(p.events('thread', '.', 'stands') > before, `pass reached ${step}`)
      if (step === 'removed') {
        await whole(local, null)
        await whole(file, request.audio)
      } else {
        await whole(local, request.audio)
        assert.ok(report.waiting !== null && report.waiting >= 1)
        if (step === 'before destination flush') await whole(file, request.audio)
      }
      // Close with writes refused, so the child sees the same pending file on its first pass.
      const refuse = p.order(['replace'], '/recordings/[^/]+[.]wav$', { code: 'EIO' })
      await p.close()
      refuse()
      if (step === 'removed') await put(local, request.audio)
      await rm(file, { force: true })
      await killedAt({
        do: 'recording',
        work: 'pass',
        userData: p.userData,
        time: p.board.time,
        request: id,
        sound: 8,
        stopAt: step
      })
      await whole(local, step === 'removed' ? null : request.audio)
      if (step === 'removed' || step === 'before destination flush')
        await whole(file, request.audio)
      p.recordingStep('', 'refuse')
      await p.open()
      await p.sent()
      await whole(file, request.audio)
      await whole(local, null)
    }))
}

test('A3 a different readback leaves the local file and bounds temporary names', () =>
  withLibrary(async (p, root) => {
    p.recordingStep('destination-flushed', 'damage')
    await p.restart()
    const request = sample(9)
    const id = request.requestId
    await assessed(speechOf(p), request)
    const local = waiting(p, id)
    const file = inDrive(p, root, initial(id))
    const wrong = request.audio.slice()
    wrong[0] = 17
    for (let round = 0; round < 3; round++) {
      const answer = await p.pass()
      await whole(local, request.audio)
      await whole(file, wrong)
      assert.ok(answer.waiting)
      const files = await namesIn(inDrive(p, root, 'recordings'))
      assert.ok(files.filter((name) => name.startsWith('.~')).length <= 1)
    }
    p.recordingStep('', 'refuse')
    await p.sent()
    await whole(file, request.audio)
    await whole(local, null)
  }))

test('A4 whole, cut, equal length, directory and exclusively locked destinations', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    for (const condition of ['whole', 'cut', 'wrong', 'directory', 'locked']) {
      if (condition === 'locked' && process.platform !== 'win32') continue
      const request = sample(10)
      const id = request.requestId
      await assessed(speech, request)
      const file = inDrive(p, root, initial(id))
      const local = waiting(p, id)
      const wrong = condition === 'cut' ? request.audio.subarray(0, 81) : sample(11).audio
      if (condition === 'directory') {
        await put(file + '/belongs-to-the-drive', 'leave me here')
        await p.pass()
        assert.ok((await stat(file)).isDirectory())
        await whole(file + '/belongs-to-the-drive', Buffer.from('leave me here'))
        await whole(local, request.audio)
        await rm(file + '/belongs-to-the-drive')
        await rmdir(file)
      } else {
        await put(file, condition === 'whole' ? request.audio : wrong)
        if (condition === 'locked') {
          await locked(file, async () => {
            await p.pass()
            await whole(local, request.audio)
          })
          await whole(file, wrong)
        }
      }
      const inode = condition === 'whole' ? (await stat(file, { bigint: true })).ino : null
      await p.sent()
      await whole(file, request.audio)
      await whole(local, null)
      if (inode !== null) assert.equal((await stat(file, { bigint: true })).ino, inode)
    }
    const orphan = sample(14)
    const orphanFile = waiting(p, orphan.requestId)
    await put(orphanFile, orphan.audio)
    assert.equal((await p.pass()).waiting, 0)
    await whole(orphanFile, orphan.audio)
    await whole(inDrive(p, root, initial(orphan.requestId)), null)
  }))

test('A4 arrival at the final name while the temporary file is being written', () =>
  withLibrary(async (p, root) => {
    const request = sample(12)
    const file = inDrive(p, root, initial(request.requestId))
    await mkdir(inDrive(p, root, 'recordings'), { recursive: true })
    // The simulated drive brings one file at the actual temporary flush boundary.
    p.recordingStep('arrived', 'refuse', sample(13).audio)
    await p.restart()
    await assessed(speechOf(p), request)
    await p.sent()
    await whole(file, request.audio)
    await whole(waiting(p, request.requestId), null)
  }))
