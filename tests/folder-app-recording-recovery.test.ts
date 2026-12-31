import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { digestOf, killedAt, until, watch, withLibrary } from './folder-app-support'
import { DAY, put } from './folder-support'
import { locked } from './image-lock'
import { observeRecordingDisk, refused } from './recording-disk'
import {
  assessed,
  atCall,
  configure,
  days,
  inDrive,
  initial,
  line,
  placement,
  proof,
  sample,
  sha,
  speechOf,
  view,
  waiting,
  whole,
  wish
} from './recording-support'

test('A10 a refused expiry stays due, but a crash after unlink gives the returned file thirty dates', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(61)
    const id = request.requestId
    const plain = inDrive(p, root, initial(id))
    await configure(speech)
    await assessed(speech, request)
    await p.sent()
    await p.pass()
    await days(p, 29, () => whole(plain, request.audio))

    const name = `/recordings/${id}[.]wav$`
    // Fail the real worker's remove at its disk port. The subsequent child has no refusal.
    const refuse = p.order(['remove'], name, { code: 'EIO' })
    try {
      const failures = p.events('remove', name, 'failed')
      await days(p, 1, () => whole(plain, request.audio))
      assert.ok(p.events('remove', name, 'failed') > failures, 'the due removal was refused')
      await p.close()
    } finally {
      refuse()
    }

    // The child retries on the same UTC date and is killed inside the real filesystem call,
    // immediately after unlink and before the worker can record its outcome.
    await killedAt({
      do: 'recording',
      work: 'pass',
      userData: p.userData,
      time: p.board.time,
      request: id,
      sound: 61,
      stopAt: 'folder removed'
    })
    await whole(plain, null)
    await put(plain, request.audio) // The drive returns the exact name while the program is down.
    await p.open()
    assert.equal(
      (await view(speechOf(p), request)).recordingState,
      'available',
      'first date since return'
    )
    await whole(plain, request.audio)
    await days(p, 29, () => whole(plain, request.audio))
    await days(p, 1)
    await whole(plain, null)
    assert.equal((await view(speechOf(p), request)).recordingState, 'expired')
  }))

test('A10 an interrupted user deletion resets the returned file but a refused deletion keeps its dates', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const returning = sample(65)
    const blocked = sample(66)
    const plain = inDrive(p, root, initial(returning.requestId))
    const stillThere = inDrive(p, root, initial(blocked.requestId))
    await configure(speech)
    await assessed(speech, returning)
    await assessed(speech, blocked)
    await p.sent()
    await p.pass()
    const bothWhole = async () => {
      await whole(plain, returning.audio)
      await whole(stillThere, blocked.audio)
    }
    await days(p, 29, bothWhole)

    let reportLocked!: () => void
    const ready = new Promise<void>((resolve) => {
      reportLocked = resolve
    })
    let unlock!: () => void
    const release = new Promise<void>((resolve) => {
      unlock = resolve
    })
    let lock: Promise<void> | undefined
    let tried = false
    // At the unlink boundary on Windows, a real handle denies deletion after the
    // service has checked the bytes. POSIX cannot deny unlink through an open handle.
    const undo = observeRecordingDisk(
      (file) => path.normalize(file) === stillThere,
      async (step) => {
        if (step !== 'before unlink') return
        tried = true
        if (process.platform !== 'win32') throw refused()
        lock = locked(stillThere, () => {
          reportLocked()
          return release
        })
        await Promise.race([ready, lock])
      }
    )
    try {
      const answer = await speech.space.remove(blocked.requestId, {
        digest: sha(blocked.audio),
        change: null
      })
      assert.ok(tried, 'deletion reached the real file after its checks')
      assert.deepEqual(answer, { ok: false, code: 'failed' })
    } finally {
      undo()
      unlock()
      await lock
    }
    await bothWhole()
    await p.close()

    // At the same UTC date, end the process inside the real unlink, before the
    // deletion service resumes. The drive returns the same name while it is down.
    await killedAt({
      do: 'recording',
      work: 'remove',
      userData: p.userData,
      time: p.board.time,
      request: returning.requestId,
      sound: 65,
      stopAt: 'user recording unlinked'
    })
    await whole(plain, null)
    await put(plain, returning.audio)
    await p.open()
    await bothWhole()

    await days(p, 1)
    await whole(stillThere, null) // The refused deletion did not reset the thirty dates.
    assert.equal(
      (await view(speechOf(p), returning)).recordingState,
      'available',
      'the returned file must survive the first later UTC date'
    )
    await whole(plain, returning.audio)
    await days(p, 28, () => whole(plain, returning.audio))
    await days(p, 1)
    await whole(plain, null)
  }))

for (const first of ['expiry', 'user deletion'] as const) {
  test(`A10 when ${first} wins the unlink, the returned recording starts a new count`, () =>
    withLibrary(async (p, root) => {
      p.recordingStep('', 'refuse') // Install the worker's recording disk observer.
      await p.restart()
      const speech = speechOf(p)
      const request = sample(67)
      const id = request.requestId
      const file = inDrive(p, root, initial(id))
      const name = `/recordings/${id}[.]wav$`
      await configure(speech)
      await assessed(speech, request)
      await p.sent()
      await p.pass()
      await days(p, 29, () => whole(file, request.audio))

      // Expiry must decide the file is due while it is still present. If expiry wins,
      // pause it before it marks the removal, then let the user reach the real unlink.
      // If the user wins, hold expiry at the unlink itself, after its checks and mark.
      const gate = first === 'expiry' ? 'remove' : 'unlink'
      const resumeExpiry = p.order([gate], name, 'hold')
      let resumeUser!: () => void
      const heldUser = new Promise<void>((resolve) => {
        resumeUser = resolve
      })
      let userAtUnlink = false
      const undo = observeRecordingDisk(
        (candidate) => path.normalize(candidate) === file,
        async (step) => {
          if (step !== 'before unlink') return
          userAtUnlink = true
          if (first === 'expiry') await heldUser
        }
      )
      p.clock.tick(DAY)
      const expiry = p.pass()
      const remove = () => speech.space.remove(id, { digest: sha(request.audio), change: null })
      let userDeletion: ReturnType<typeof remove> | undefined
      try {
        await atCall(
          'the due pass has reached the deletion gate',
          () => p.underWay(gate, name),
          expiry
        )
        userDeletion = remove()
        if (first === 'expiry') {
          await atCall('the user deletion has reached unlink', () => userAtUnlink, userDeletion)
          resumeExpiry()
          await expiry
          await whole(file, null)
          resumeUser()
          assert.equal((await userDeletion).ok, false, 'the user unlink finds the file gone')
        } else {
          assert.ok((await userDeletion).ok, 'the user removed the file')
          await whole(file, null)
          resumeExpiry()
          await expiry
          assert.equal(p.events('unlink', name, 'failed'), 1, 'the expiry unlink finds it gone')
        }
      } finally {
        resumeUser()
        resumeExpiry()
        await Promise.allSettled([expiry, userDeletion])
        undo()
      }

      await put(file, request.audio)
      await p.pass()
      assert.equal(
        (await view(speech, request)).recordingState,
        'available',
        'the losing unlink must not cancel the successful removal of the same file'
      )
      await whole(file, request.audio)
      await days(p, 29, () => whole(file, request.audio))
      await days(p, 1)
      await whole(file, null)
    }))
}

for (const superseded of [false, true]) {
  test(`A7 a take-back without any copy ${superseded ? 'is dropped by a newer Keep' : 'survives until the kept file arrives'}`, () =>
    withLibrary(async (p, root) => {
      const request = sample(62)
      const id = request.requestId
      await assessed(speechOf(p), request)
      await wish(p, id, true, null)
      await p.sent()
      const yes = await line(root, id, 'recording-keep')
      const kept = inDrive(p, root, placement(id, yes.change, true))
      await whole(kept, request.audio)
      await whole(waiting(p, id), null)
      await whole(inDrive(p, root, initial(id)), null)
      await rm(kept)

      await wish(p, id, false, yes.change)
      await p.pass()
      const no = await line(root, id, 'recording-keep')
      const plain = inDrive(p, root, placement(id, no.change, false))
      await days(p, 2, () => whole(plain, null))
      await p.restart()
      assert.equal((await view(speechOf(p), request)).keepChange, no.change)
      await whole(kept, null)
      await whole(plain, null)

      if (superseded) {
        await wish(p, id, true, no.change)
        await p.pass()
        const newer = await line(root, id, 'recording-keep')
        await put(kept, request.audio)
        await p.pass()
        await whole(inDrive(p, root, placement(id, newer.change, true)), request.audio)
        await whole(kept, request.audio)
        await whole(plain, null)
      } else {
        await put(kept, request.audio)
        // Refuse publication of the new plain copy at the real disk port. The old kept
        // file must still be there until a pass both publishes and verifies the destination.
        const name = `/recordings/${id}[.]${no.change}[.]wav$`
        const refuse = p.order(['replace'], name, { code: 'EIO' })
        try {
          await p.pass()
          await whole(plain, null)
          await whole(kept, request.audio)
        } finally {
          refuse()
        }
        await p.pass()
        assert.equal((await view(speechOf(p), request)).recordingState, 'available')
        await whole(plain, request.audio)
        await whole(kept, null)
      }
    }))
}

for (const damage of ['truncated', 'equal length'] as const) {
  test(`A6 a ${damage} replacement after writing Keep must not inherit verification`, () =>
    withLibrary(async (p, root) => {
      const speech = speechOf(p)
      const request = sample(63)
      const id = request.requestId
      await assessed(speech, request)
      await p.sent()
      const plain = inDrive(p, root, initial(id))
      const pattern = `/recordings/kept/${id}[.].+[.]wav$`
      await wish(p, id, true, null)
      // Pause delivery of the disk's successful replace answer to arrange a real drive
      // replacement before the same pass can associate verification with the filename.
      const release = p.order(['replace'], pattern, 'hold', 'after')
      const publishing = watch(p.pass())
      const damaged = damage === 'truncated' ? request.audio.subarray(0, 90) : sample(64).audio
      let kept: string
      try {
        await until(
          'the verified write has finished',
          () => p.events('replace', pattern, 'after') > 0
        )
        const yes = await line(root, id, 'recording-keep')
        kept = inDrive(p, root, placement(id, yes.change, true))
        await whole(kept, request.audio)
        await rm(plain) // The drive takes away the source for the following pass.
        await rm(kept)
        await put(kept, damaged)
      } finally {
        release()
        await publishing.promise
      }

      async function shown() {
        const attempt = await view(speech, request)
        const space = await speech.space.list()
        assert.ok(space.ok)
        return [attempt.keep, space.value.files.find((row) => row.id === id)?.keep]
      }
      await whole(kept, damaged)
      const written = await shown()
      await p.pass()
      await whole(kept, damaged)
      const seen = await shown()
      await put(plain, request.audio)
      await p.pass()
      assert.deepEqual(
        {
          afterWrite: written,
          afterNextPass: seen,
          afterRepair: await shown(),
          repairedBytes: await digestOf(kept)
        },
        {
          afterWrite: ['copying', 'copying'],
          afterNextPass: ['copying', 'copying'],
          afterRepair: ['yes', 'yes'],
          repairedBytes: proof(request.audio)
        }
      )
    }))
}

test('the recording space pages 51 and 101 records without skips or duplicates', () =>
  withLibrary(async (p) => {
    const { space } = speechOf(p)
    const sampleRecording = sample()
    const digest = sha(sampleRecording.audio)
    const newest: string[] = []
    for (const count of [51, 101]) {
      // The real begin command supplies the records. Only their dates and IDs are controlled;
      // recording bytes on disk are unnecessary to check the cursor and ordering contract.
      while (newest.length < count) {
        const id = `${(101 - newest.length).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
        p.clock.tick()
        const saved = await p.db.call('speaking.begin', {
          id,
          text: sampleRecording.text,
          language: sampleRecording.language,
          digest,
          durationMs: 1000
        })
        assert.equal(saved.kind, 'created')
        newest.unshift(id)
      }

      let after: string | undefined
      for (let from = 0; from < count; from += 50) {
        const page = await space.list(after)
        assert.ok(page.ok)
        const ids = page.value.files.map(({ id }) => id)
        assert.deepEqual(
          ids,
          newest.slice(from, from + 50),
          `records ${from + 1}–${from + 50} of ${count}`
        )
        if (from + 50 < count) assert.ok(page.value.next, 'the next page has a cursor')
        else assert.equal(page.value.next, null)
        after = page.value.next ?? undefined
      }
    }
  }))
