import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { digestOf, mark, markerOf, rowsOf, withLibrary } from './folder-app-support'
import { DAY, printOf, put, readPart, treeOf } from './folder-support'
import { paste, published } from './image-fixtures'
import { locked } from './image-lock'
import { observeRecordingDisk } from './recording-disk'
import {
  assessed,
  configure,
  copyBytes,
  days,
  deliver,
  inDrive,
  initial,
  line,
  newer,
  placement,
  sample,
  score,
  serve,
  sha,
  speechOf,
  view,
  waiting,
  whole,
  wish,
  withPeer
} from './recording-support'

test('A10 distinct local dates survive a restart and ignore the remote journal and clock jumps', () =>
  withLibrary(async (a, root) =>
    withPeer(a, async (b, other) => {
      let speech = speechOf(a)
      await configure(speech)
      const request = sample(41)
      const id = request.requestId
      await assessed(speech, request)
      await a.sent()
      const plain = inDrive(a, root, initial(id))
      await a.pass()
      const start = a.board.time
      // Thirty real remote changes, on thirty dates, in real exported lines. Only A's
      // passes with the recording here count. Same-date passes on A are the other extreme.
      for (let n = 0; n < 30; n++) {
        b.clock.tick(DAY)
        await b.word('語' + n)
      }
      await b.sent()
      const remote = (await readPart(other)).lines
      assert.equal(new Set(remote.map(({ time }) => time.slice(0, 10))).size, 30)
      for (const record of remote) await deliver(a, root, record)
      for (let n = 0; n < 31; n++) await a.pass()
      await whole(plain, request.audio)
      await deliver(b, other, await line(root, id))
      const otherPlain = inDrive(b, other, initial(id))
      await copyBytes(plain, otherPlain)
      b.board.time = start + 365 * DAY
      await b.pass('full')
      await whole(otherPlain, request.audio)
      a.board.time = start + 365 * DAY
      await a.pass()
      await whole(plain, request.audio)
      a.board.time = start + 10 * DAY
      await a.pass()
      await whole(plain, request.audio)
      a.board.time = start + 365 * DAY
      await a.restart()
      speech = speechOf(a)
      // Two dates have counted. Observe another 28, then one more for the removal.
      await days(a, 28, () => whole(plain, request.audio))
      await days(a, 1)
      await whole(plain, null)
      const shown = await view(speech, request)
      assert.equal(shown.recordingState, 'expired')
      assert.equal(shown.result?.pronunciation, score.pronunciation)
      await rm(otherPlain)
      await b.pass()
      assert.equal((await view(speechOf(b), request)).recordingState, 'missing')
      await put(plain, request.audio)
      await a.pass() // A reappearance at the same name starts a new count, even on the due date.
      await whole(plain, request.audio)
      await days(a, 1, () => whole(plain, request.audio))
      await serve(speech, id, 200, request.audio)
    })
  ))

test('A11 an incomplete list or intake, or a damaged current copy, permits no removal', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const pending = sample(42)
    await assessed(speech, pending)
    await configure(speech)
    const request = sample(43)
    const id = request.requestId
    await assessed(speech, request)
    const silent = sample(53)
    const silence = speechOf(p, {
      fetch: async () => Response.json({ RecognitionStatus: 'NoMatch' })
    })
    assert.equal((await assessed(silence, silent)).status, 'no_speech')
    await p.sent()
    const old = inDrive(p, root, initial(id))
    await p.pass()
    await days(p, 8)
    await wish(p, id, true, null)
    await p.sent()
    const yes = await line(root, id, 'recording-keep')
    await wish(p, id, false, yes.change)
    await p.sent()
    const no = await line(root, id, 'recording-keep')
    const current = inDrive(p, root, placement(id, no.change, false))
    const unknown = inDrive(p, root, placement(id, randomUUID(), false))
    await put(unknown, request.audio)
    await p.pass()
    await days(p, 21, () => whole(old, request.audio))
    p.clock.tick(DAY) // From now on the old name is due. Every attempt below is on this date.
    for (const [command, file] of [
      ['names', '/recordings$'],
      ['read', '/learning/speaking/.+[.]jsonl$']
    ] as const) {
      // The real list/read runs, but a late enumeration/intake error cannot be scheduled
      // on the local volume. Refuse its answer at the actual worker disk port.
      const faults = p.events(command, file, 'failed')
      const release = p.order([command], file, { code: 'EIO' }, 'after')
      try {
        await p.pass('full')
        assert.ok(p.events(command, file, 'failed') > faults)
        await whole(old, request.audio)
        await whole(current, request.audio)
      } finally {
        release()
      }
    }
    const bad = sample(44).audio
    await put(current, bad)
    await p.pass()
    await whole(old, request.audio)
    await whole(current, bad)
    await put(current, request.audio)
    // The newer name is still within its own 30 days. Only the older name can go.
    await p.pass()
    await whole(old, null)
    await whole(current, request.audio)
    await whole(unknown, request.audio)
    await whole(inDrive(p, root, initial(pending.requestId)), pending.audio)
    await whole(inDrive(p, root, initial(silent.requestId)), null)
    assert.equal((await view(speech, silent)).status, 'no_speech')
    assert.equal((await view(speech, pending)).status, 'pending')
    assert.equal((await view(speech, request)).result?.pronunciation, score.pronunciation)
  }))

test('A12 the confirmed digest and wish permit only known, whole plain files', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const pending = sample(45)
    await assessed(speech, pending)
    assert.deepEqual(
      await speech.space.remove(pending.requestId, { digest: sha(pending.audio), change: null }),
      { ok: false, code: 'pending' }
    )
    await configure(speech)
    const request = sample(46)
    const id = request.requestId
    await assessed(speech, request)
    const confirmation = { digest: sha(request.audio), change: null }
    const old = inDrive(p, root, initial(id))
    const local = waiting(p, id)
    assert.deepEqual(await speech.space.remove(id, confirmation), { ok: false, code: 'waiting' })
    await whole(local, request.audio)
    await p.sent()
    const unknown = inDrive(p, root, placement(id, randomUUID(), false))
    await put(unknown, request.audio)
    await wish(p, id, true, null)
    await p.sent()
    const yes = await line(root, id, 'recording-keep')
    const kept = inDrive(p, root, placement(id, yes.change, true))
    assert.equal((await speech.space.remove(id, confirmation)).ok, false)
    await whole(kept, request.audio)
    await whole(old, request.audio)
    await wish(p, id, false, yes.change)
    await p.sent()
    const no = await line(root, id, 'recording-keep')
    const current = inDrive(p, root, placement(id, no.change, false))
    assert.deepEqual(
      await speech.space.remove(id, {
        ...confirmation,
        change: no.change,
        digest: sha(sample(47).audio)
      }),
      { ok: false, code: 'changed' }
    )
    await whole(old, request.audio)
    await whole(current, request.audio)
    const corrupt = sample(48).audio
    await put(old, corrupt)
    assert.deepEqual(await speech.space.remove(id, { ...confirmation, change: no.change }), {
      ok: false,
      code: 'failed'
    })
    await whole(old, corrupt)
    await whole(unknown, request.audio)
    // Once no damaged known name remains, a definite success leaves the score and
    // the new name that has no corresponding record here.
    await put(old, request.audio)
    await put(current, request.audio)
    assert.ok((await speech.space.remove(id, { ...confirmation, change: no.change })).ok)
    await whole(old, null)
    await whole(current, null)
    await whole(unknown, request.audio)
    assert.equal((await view(speech, request)).result?.pronunciation, score.pronunciation)
  }))

for (const change of [
  'Keep',
  'waiting',
  'newer result',
  'newer Keep',
  'foreign marker',
  'higher layout',
  'unknown file'
]) {
  test(`A12 between two deletes, ${change}`, () =>
    withLibrary(async (p, root, library) => {
      const speech = speechOf(p)
      await configure(speech)
      const request = sample(49)
      const id = request.requestId
      await assessed(speech, request)
      await p.sent()
      await wish(p, id, true, null)
      await p.sent()
      const yes = await line(root, id, 'recording-keep')
      await wish(p, id, false, yes.change)
      await p.sent()
      const no = await line(root, id, 'recording-keep')
      const files = [initial(id), placement(id, no.change, false)].map((file) =>
        inDrive(p, root, file)
      )
      const unknown = inDrive(p, root, placement(id, randomUUID(), false))
      const present: string[] = []
      let removed: string | undefined
      // OS deletion is real. Only the arrival of the drive file / database command
      // is scheduled between unlink calls, regardless of which file is picked first.
      const undo = observeRecordingDisk(
        (file) => files.includes(path.normalize(file)),
        async (step, file) => {
          if (step !== 'unlinked' || removed) return
          removed = path.normalize(file)
          present.push(...files.filter((candidate) => candidate !== removed))
          if (change === 'Keep') await wish(p, id, true, no.change)
          if (change === 'waiting') await put(waiting(p, id), request.audio)
          if (change === 'foreign marker') await mark(root, randomUUID())
          if (change === 'higher layout')
            await put(markerOf(root), JSON.stringify({ layout: 3, library }))
          if (change === 'unknown file') await put(unknown, request.audio)
          if (change.startsWith('newer')) {
            await newer(
              p,
              root,
              request,
              change === 'newer result' ? 'speaking-attempt' : 'recording-keep'
            )
            await p.pass('full')
          }
        }
      )
      try {
        const answer = await speech.space.remove(id, {
          digest: sha(request.audio),
          change: no.change
        })
        assert.ok(removed, 'at least the first real deletion must happen')
        await whole(removed, null)
        for (const file of present)
          await whole(file, change === 'unknown file' ? null : request.audio)
        if (change === 'unknown file') {
          assert.ok(answer.ok)
          await whole(unknown, request.audio)
        } else assert.equal(answer.ok, false)
      } finally {
        undo()
      }
      if (change.endsWith('marker') || change === 'higher layout') await mark(root, library)
      if (change === 'waiting') await whole(waiting(p, id), request.audio)
    }))
}

test('A13 gone combines images and current kept recordings, then acknowledges once', () =>
  withLibrary(async (p, root) => {
    const request = sample(50)
    const id = request.requestId
    const image = await paste(p)
    await assessed(speechOf(p), request)
    await p.sent()
    await wish(p, id, true, null)
    await p.sent()
    const yes = await line(root, id, 'recording-keep')
    const kept = inDrive(p, root, placement(id, yes.change, true))
    await whole(kept, request.audio)
    await rm(published(root, image))
    await rm(inDrive(p, root, initial(id))) // No healthy plain copy can repair the missing kept one.
    await rm(kept)
    const name = '/recordings/kept$'
    const fail = p.order(['names'], name, { code: 'EIO' }, 'after')
    try {
      const partial = (await p.pass()).gone
      assert.equal(partial?.recordings ?? 0, 0)
    } finally {
      fail()
    }
    const both = (await p.pass()).gone
    assert.ok(both)
    assert.equal(both.count, 1)
    assert.equal(both.recordings, 1)
    await p.restart()
    assert.deepEqual((await p.app.status()).gone, both)
    await p.app.noted(both.upTo)
    await p.restart()
    assert.equal((await p.app.status()).gone, null)
    await put(kept, request.audio)
    assert.equal((await p.pass()).gone, null)
    await rm(kept)
    const again = (await p.pass()).gone
    assert.ok(again)
    assert.equal(again.recordings, 1)
    assert.ok(again.upTo > both.upTo)
  }))

test('A6 A13 incoming wishes with cut, locked, whole and obsolete kept files', () =>
  withLibrary(async (a, root) =>
    withPeer(a, async (b, other) => {
      const request = sample(51)
      const id = request.requestId
      await assessed(speechOf(a), request)
      await a.sent()
      await wish(a, id, true, null)
      await a.sent()
      const yes = await line(root, id, 'recording-keep')
      await deliver(b, other, await line(root, id))
      await deliver(b, other, yes)
      assert.equal((await b.pass()).gone, null, 'a recording never seen here cannot be gone')
      const speech = speechOf(b)
      const old = inDrive(b, other, placement(id, yes.change, true))
      assert.equal((await view(speech, request)).keep, 'copying')
      await put(old, request.audio.subarray(0, 100))
      await b.pass()
      await serve(speech, id, 422)
      assert.equal((await view(speech, request)).keep, 'copying')
      await put(old, request.audio)
      if (process.platform === 'win32')
        await locked(old, async () => {
          await b.pass()
          await serve(speech, id, 503)
          assert.equal((await view(speech, request)).keep, 'copying')
        })
      await b.pass()
      assert.equal((await view(speech, request)).keep, 'yes')
      await wish(a, id, false, yes.change)
      await a.sent()
      const no = await line(root, id, 'recording-keep')
      await rm(old)
      assert.equal((await b.pass()).gone?.recordings, 1)
      await deliver(b, other, no)
      assert.equal((await b.pass()).gone, null)
      await wish(a, id, true, no.change)
      await a.sent()
      const again = await line(root, id, 'recording-keep')
      const current = placement(id, again.change, true)
      await put(old, request.audio)
      await deliver(b, other, again)
      await copyBytes(inDrive(a, root, current), inDrive(b, other, current))
      await b.pass()
      await rm(old)
      assert.equal((await b.pass()).gone, null, 'a name that is no longer current is never counted')
      await whole(inDrive(b, other, current), request.audio)
    })
  ))

test('A18 opening the recording list is pure', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(52)
    await assessed(speech, request)
    await p.sent()
    const library = inDrive(p, root, '')
    const before = printOf(await treeOf(library), true)
    const db = await rowsOf(p.db.status.file)
    const passes = p.passes()
    let opened = 0
    const undo = observeRecordingDisk(
      (file) => file.startsWith(library + path.sep),
      () => {
        opened++
      }
    )
    try {
      for (let n = 0; n < 4; n++) {
        const listed = JSON.stringify(await speech.space.list())
        assert.ok(listed.includes(JSON.stringify(request.requestId)))
        assert.ok(listed.includes(JSON.stringify(sha(request.audio))))
      }
    } finally {
      undo()
    }
    assert.equal(opened, 0)
    assert.equal(p.passes(), passes)
    assert.deepEqual(printOf(await treeOf(library), true), before)
    assert.deepEqual(await rowsOf(p.db.status.file), db)
    assert.equal(await digestOf(path.join(p.userData, 'speech', 'space.sqlite')), null)
  }))
