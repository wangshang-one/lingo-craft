import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { restoreCopy } from '../src/main/attachments/files'
import {
  killedAt,
  mark,
  markerOf,
  namesIn,
  Program,
  query,
  until,
  watch,
  withLibrary
} from './folder-app-support'
import { locked } from './image-lock'
import { lineText, put } from './folder-support'
import {
  assessed,
  atCall,
  configure,
  copyBytes,
  days,
  deliver,
  inDrive,
  initial,
  line,
  newer,
  placement,
  recordingPath,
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

test('A5 unusable markers before and during bringing, keeping and taking back', () =>
  withLibrary(async (p, root, lib) => {
    const request = sample(21)
    const id = request.requestId
    const memory = new SharedArrayBuffer(4)
    const gate = new Int32Array(memory)
    // Start with the observer installed but disarmed until the first pass reaches this test.
    p.recordingStep('', 'refuse', undefined, memory)
    await p.restart()
    const speech = speechOf(p)
    await configure(speech)
    await assessed(speech, request)
    const original = inDrive(p, root, initial(id))
    const local = waiting(p, id)
    const invalidMarkers = [
      null,
      '{"layout":',
      JSON.stringify({ layout: 2, library: randomUUID() }),
      JSON.stringify({ layout: 3, library: lib })
    ]
    const setMarker = (marker: string | null) =>
      marker === null ? rm(markerOf(root), { force: true }) : put(markerOf(root), marker)
    for (const marker of invalidMarkers) {
      await setMarker(marker)
      await p.pass()
      await whole(original, null)
      await whole(local, request.audio)
    }
    await mark(root, lib)

    async function changedDuring(destination: string) {
      for (const marker of invalidMarkers) {
        await setMarker(marker)
        await p.pass()
        await whole(destination, null)
        await mark(root, lib)
        Atomics.store(gate, 0, 0)
        p.recordingStep('flushed', 'pause')
        const operation = p.pass()
        try {
          await atCall(
            'temporary WAV has been flushed',
            () => Atomics.load(gate, 0) === 1,
            operation
          )
          await setMarker(marker)
        } finally {
          Atomics.store(gate, 0, 2)
          Atomics.notify(gate, 0)
          p.recordingStep('', 'refuse')
          await operation
        }
        await whole(destination, null)
        await mark(root, lib)
      }
    }

    await changedDuring(original)
    await whole(local, request.audio)
    await p.sent()
    await wish(p, id, true, null)
    // Capture the actual ID of the saved wish even when the asset write is held back.
    const block = p.order(['replace'], '/recordings/kept/', { code: 'EIO' })
    try {
      await p.pass()
    } finally {
      block()
    }
    const yes = await line(root, id, 'recording-keep')
    const kept = inDrive(p, root, placement(id, yes.change, true))
    await changedDuring(kept)
    await whole(original, request.audio)
    await p.sent()
    await whole(kept, request.audio)
    await wish(p, id, false, yes.change)
    const blockNo = p.order(['replace'], recordingPath, { code: 'EIO' })
    try {
      await p.pass()
    } finally {
      blockNo()
    }
    const no = await line(root, id, 'recording-keep')
    const plain = inDrive(p, root, placement(id, no.change, false))
    await changedDuring(plain)
    await whole(kept, request.audio)
    await p.sent()
    await whole(plain, request.audio)
    await whole(kept, null)
    for (const marker of invalidMarkers) {
      await setMarker(marker)
      assert.equal(
        (await speech.space.remove(id, { digest: sha(request.audio), change: no.change })).ok,
        false
      )
      await whole(plain, request.audio)
      await whole(original, request.audio)
    }
    await mark(root, lib)
  }))

test('A5 delivered Keep must have both a well-formed attempt id and change id', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(34)
    await assessed(speech, request)
    await p.sent()
    const id = request.requestId
    const device = randomUUID()
    const time = p.clock.now().toISOString()
    const journal = inDrive(p, root, `learning/speaking/${time.slice(0, 7)}.${device}.jsonl`)
    const envelope = { kind: 'recording-keep', device, time, data: { kept: true } }
    // A different writer could emit these envelopes. The checksums are real, only the ids
    // are malformed. Deliver them separately so a rejection cannot hide the other line.
    const badId = lineText({
      library: p.db.status.libraryId,
      ...envelope,
      id: 'invalid-attempt-id',
      change: randomUUID()
    })
    const badChange = lineText({
      library: p.db.status.libraryId,
      ...envelope,
      id,
      change: 'invalid-change-id'
    })
    await put(journal, badId + '\n')
    await p.pass()
    await assertNoWish()
    await put(journal, `${badId}\n${badChange}\n`)
    await p.pass('full')
    await assertNoWish()
    const change = randomUUID()
    await put(
      journal,
      `${badId}\n${badChange}\n${lineText({ library: p.db.status.libraryId, ...envelope, id, change })}\n`
    )
    await p.pass('full')
    assert.equal((await view(speech, request)).keepChange, change)
    await whole(inDrive(p, root, placement(id, change, true)), request.audio)

    async function assertNoWish() {
      assert.deepEqual(
        await query(
          p.db.status.file,
          "SELECT id,change FROM folder_rows WHERE kind='recording-keep'"
        ),
        []
      )
      assert.equal((await view(speech, request)).keepChange, null)
      assert.deepEqual(await namesIn(inDrive(p, root, 'recordings/kept')), [])
      await whole(inDrive(p, root, initial(id)), request.audio)
    }
  }))

for (const kind of ['speaking-attempt', 'recording-keep'] as const) {
  test(`A5 a future ${kind} holds both operations and every copy`, () =>
    withLibrary(async (p, root) => {
      const speech = speechOf(p)
      await configure(speech)
      const bringing = sample(22)
      const keeping = sample(23)
      const takingBack = sample(24)
      const deleting = sample(25)
      for (const request of [keeping, takingBack, deleting]) await assessed(speech, request)
      await p.sent()
      await wish(p, takingBack.requestId, true, null)
      await p.sent()
      const yes = await line(root, takingBack.requestId, 'recording-keep')
      const kept = inDrive(p, root, placement(yes.id, yes.change, true))
      await wish(p, yes.id, false, yes.change)
      const block = p.order(['replace'], recordingPath, { code: 'EIO' })
      try {
        await p.pass()
      } finally {
        block()
      }
      await assessed(speech, bringing)
      const futureFiles = new Map<string, Buffer>()
      for (const request of [bringing, keeping, takingBack, deleting]) {
        const file = await newer(p, root, request, kind)
        futureFiles.set(file, await readFile(file))
      }
      await p.pass()
      assert.ok((await p.app.status()).held >= 4)
      assert.deepEqual(await speech.space.keep(keeping.requestId, true, null), {
        ok: false,
        code: 'record_newer'
      })
      assert.deepEqual(
        await speech.space.remove(deleting.requestId, {
          digest: sha(deleting.audio),
          change: null
        }),
        { ok: false, code: 'record_newer' }
      )
      await whole(kept, takingBack.audio)
      const no = await line(root, yes.id, 'recording-keep')
      await whole(inDrive(p, root, placement(yes.id, no.change, false)), null)
      await whole(inDrive(p, root, initial(bringing.requestId)), null)
      await whole(waiting(p, bringing.requestId), bringing.audio)
      await whole(inDrive(p, root, initial(keeping.requestId)), keeping.audio)
      await whole(inDrive(p, root, initial(deleting.requestId)), deleting.audio)
      for (const [file, bytes] of futureFiles) await whole(file, bytes)
    }))
}

test('A6 Keep while waiting requests a pass, and reveals yes only after a whole copy', () =>
  withLibrary(async (p, root) => {
    const speech = speechOf(p)
    const request = sample(26)
    const id = request.requestId
    await assessed(speech, request)
    const count = p.events('replace', '/recordings/kept/')
    const release = p.order(['replace'], '/recordings/kept/', 'hold')
    try {
      const click = watch(speech.space.keep(id, true, null))
      await until(
        'the click asked for a pass to keep the recording',
        () => p.events('replace', '/recordings/kept/') > count || (click.done && p.ended),
        3500
      )
      assert.equal((await view(speech, request)).keep, 'copying')
      await whole(waiting(p, id), request.audio)
      await whole(inDrive(p, root, initial(id)), null)
      release()
      assert.ok((await click.promise).ok)
    } finally {
      release()
    }
    await p.sent()
    const yes = await line(root, id, 'recording-keep')
    await whole(inDrive(p, root, placement(id, yes.change, true)), request.audio)
    await whole(waiting(p, id), null)
    assert.equal((await view(speech, request)).keep, 'yes')
  }))

test('A6 a received Keep requires a whole recording verified on this computer', () =>
  withLibrary(async (author, root) => {
    const request = sample(38)
    const id = request.requestId
    const speech = speechOf(author)
    await configure(speech)
    await assessed(speech, request)
    await wish(author, id, true, null)
    await author.sent()
    const yes = await line(root, id, 'recording-keep')
    const name = placement(id, yes.change, true)
    const original = inDrive(author, root, name)
    await whole(original, request.audio)

    await withPeer(author, async (peer, other) => {
      await deliver(peer, other, await line(root, id))
      await deliver(peer, other, yes)
      await peer.pass()
      const received = speechOf(peer)
      const file = inDrive(peer, other, name)
      const cut = request.audio.subarray(0, 90)
      const wrong = sample(39, id).audio
      const shown = async (expected: 'copying' | 'yes', bytes: Uint8Array, why: string) => {
        const attempt = await view(received, request)
        const space = await received.space.list()
        assert.ok(space.ok)
        const row = space.value.files.find((entry) => entry.id === id)
        assert.ok(row, 'the received recording is in the space list')
        assert.deepEqual([attempt.keepChange, row.keepChange], [yes.change, yes.change])
        assert.deepEqual([attempt.keep, row.keep], [expected, expected], why)
        // Only the delivered file is available on this computer. No fallback can repair it.
        assert.deepEqual(await namesIn(path.dirname(path.dirname(file))), [
          name.slice('recordings/'.length)
        ])
        await whole(waiting(peer, id), null)
        await whole(file, bytes)
      }

      await put(file, cut)
      await peer.pass()
      await shown('copying', cut, 'the pass read a truncated recording')
      await put(file, wrong)
      await peer.pass()
      await shown('copying', wrong, 'the name and length match but the digest does not')

      await copyBytes(original, file)
      await shown('copying', request.audio, 'the whole file has arrived before a pass read it')
      await peer.pass()
      await shown('yes', request.audio, 'the pass verified the whole recording')

      await put(file, cut)
      await peer.pass()
      await shown('copying', cut, 'a later pass found damage at the verified name')
    })
  }))

test('A6 Keep on day 29, visible bytes without flush, restart and thirty days', () =>
  withLibrary(async (p, root) => {
    p.recordingStep('', 'refuse')
    await p.restart()
    const speech = speechOf(p)
    await configure(speech)
    const request = sample(27)
    const id = request.requestId
    await assessed(speech, request)
    await p.sent()
    const plain = inDrive(p, root, initial(id))
    await p.pass() // Day one was seen even if the listing preceded publication.
    await days(p, 28)
    await wish(p, id, true, null)
    p.recordingStep('before destination flush', 'refuse')
    await p.pass()
    const yes = await line(root, id, 'recording-keep')
    const kept = inDrive(p, root, placement(id, yes.change, true))
    await whole(kept, request.audio)
    await days(p, 2, () => whole(plain, request.audio)) // Day 30, then due.
    await p.restart()
    await whole(plain, request.audio)
    await days(p, 1, () => whole(plain, request.audio))
    p.recordingStep('', 'refuse')
    await p.pass()
    await whole(plain, null)
    await whole(kept, request.audio)
    assert.equal((await view(speechOf(p), request)).keep, 'yes')
  }))

for (const stopAt of ['before wish commit', 'after wish commit'] as const) {
  for (const kept of [true, false]) {
    test(`A${kept ? 6 : 7} real SQLite end ${stopAt}, Keep ${kept ? 'yes' : 'no'}`, () =>
      withLibrary(async (p, root) => {
        const request = sample(33)
        const id = request.requestId
        const speech = speechOf(p)
        await configure(speech)
        await assessed(speech, request)
        await p.sent()
        let prior: string | null = null
        if (!kept) {
          await wish(p, id, true, null)
          await p.sent()
          prior = (await line(root, id, 'recording-keep')).change
        }
        const source = inDrive(p, root, prior ? placement(id, prior, true) : initial(id))
        await whole(source, request.audio)
        await p.close()
        await killedAt({
          do: 'recording-wish',
          userData: p.userData,
          time: p.board.time,
          request: id,
          prior,
          stopAt
        })
        await whole(source, request.audio)
        await p.open()
        await p.sent()
        const shown = await view(speechOf(p), request)
        if (stopAt === 'before wish commit') {
          assert.equal(shown.keepChange, prior)
          assert.equal(shown.keep, kept ? 'no' : 'yes')
          await whole(source, request.audio)
        } else {
          assert.ok(shown.keepChange && shown.keepChange !== prior)
          assert.equal(shown.keep, kept ? 'yes' : 'no')
          await whole(inDrive(p, root, placement(id, shown.keepChange, kept)), request.audio)
          await whole(source, kept ? request.audio : null)
        }
      }))
  }
}

for (const step of [
  'temporary-written',
  'flushed',
  'renamed',
  'destination-flushed',
  'verified',
  'before folder removal',
  'folder removed'
]) {
  test(`A6 A7 Keep and take back survive a real end at ${step}`, () =>
    withLibrary(async (p, root) => {
      const speech = speechOf(p)
      await configure(speech)
      const request = sample(28)
      const id = request.requestId
      const plain = inDrive(p, root, initial(id))
      await assessed(speech, request)
      await p.sent()
      const first = !step.includes('folder remov')
      for (const kept of first ? [true, false] : [false]) {
        if (!kept && !first) {
          await wish(p, id, true, null)
          await p.sent()
        }
        const previous = kept ? null : await line(root, id, 'recording-keep')
        const previousFile = previous
          ? inDrive(p, root, placement(id, previous.change, true))
          : plain
        const block = p.order(['replace'], recordingPath, { code: 'EIO' })
        await wish(p, id, kept, previous?.change ?? null)
        await p.pass()
        const change = await line(root, id, 'recording-keep')
        const target = inDrive(p, root, placement(id, change.change, kept))
        await p.close()
        block()
        await killedAt({
          do: 'recording',
          work: 'pass',
          userData: p.userData,
          time: p.board.time,
          request: id,
          sound: 28,
          stopAt: step
        })
        await whole(previousFile, step === 'folder removed' ? null : request.audio)
        if (
          [
            'renamed',
            'destination-flushed',
            'verified',
            'before folder removal',
            'folder removed'
          ].includes(step)
        )
          await whole(target, request.audio)
        await p.open()
        await p.sent()
        await whole(target, request.audio)
        await whole(previousFile, kept ? request.audio : null)
      }
    }))
}

test(
  'A7 failed plain flush, a locked kept file beyond day 30 and a restored database',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (p, root, lib) => {
      p.recordingStep('', 'refuse')
      await p.restart()
      const speech = speechOf(p)
      await configure(speech)
      const request = sample(29)
      const id = request.requestId
      await assessed(speech, request)
      await p.sent()
      await wish(p, id, true, null)
      await p.sent()
      const yes = await line(root, id, 'recording-keep')
      const kept = inDrive(p, root, placement(id, yes.change, true))
      await wish(p, id, false, yes.change)
      p.recordingStep('before destination flush', 'refuse')
      await p.pass()
      const no = await line(root, id, 'recording-keep')
      const plain = inDrive(p, root, placement(id, no.change, false))
      const original = inDrive(p, root, initial(id))
      await whole(kept, request.audio)
      await whole(plain, request.audio)
      const backup = await p.db.call('backup', {
        directory: path.join(p.directory, 'take-back'),
        keep: 1
      })
      p.recordingStep('', 'refuse')
      await locked(kept, async () => {
        const confirmation = { digest: sha(request.audio), change: no.change }
        assert.equal((await speech.space.remove(id, confirmation)).ok, false)
        await days(p, 31, async () => {
          await whole(plain, request.audio)
          await whole(original, request.audio)
        })
      })
      await whole(kept, request.audio)
      const restored = new Program(p.directory, path.join(p.directory, 'restored-profile'))
      try {
        assert.equal(await restoreCopy(backup.file, restored.userData), lib)
        await restored.start()
        await restored.choose(root)
        await restored.pass('full')
        await whole(kept, request.audio)
      } finally {
        await restored.clean()
      }
      await p.pass()
      await whole(kept, null)
      await whole(plain, request.audio)
      await p.pass()
      await whole(plain, request.audio)
      await days(p, 29, () => whole(plain, request.audio))
      await days(p, 1)
      await whole(plain, null)
    })
)

test('A8 a remote no never removes kept audio, and a newer yes survives late files and removes', () =>
  withLibrary(async (a, root) =>
    withPeer(a, async (b, other) => {
      const speech = speechOf(a)
      const remote = speechOf(b)
      await configure(speech)
      const request = sample(30)
      const id = request.requestId
      await assessed(speech, request)
      await a.sent()
      await deliver(b, other, await line(root, id))
      await wish(a, id, true, null)
      await a.sent()
      const yes = await line(root, id, 'recording-keep')
      const oldName = placement(id, yes.change, true)
      const old = inDrive(b, other, oldName)
      // The file arrives before the wish. Its name alone cannot set Keep.
      await copyBytes(inDrive(a, root, oldName), old)
      await b.pass()
      assert.equal((await view(remote, request)).keep, 'no')
      await deliver(b, other, yes)
      await b.pass()
      assert.equal((await view(remote, request)).keep, 'yes')

      assert.ok((await speech.space.keep(id, false, yes.change)).ok)
      await a.sent()
      const no = await line(root, id, 'recording-keep')
      const plain = placement(id, no.change, false)
      // The wish arrives before the new plain file. After the complete pair, B still
      // has no local order to remove the old file, even though `replace` would succeed.
      await deliver(b, other, no)
      await b.pass()
      await copyBytes(inDrive(a, root, plain), inDrive(b, other, plain))
      await b.pass()
      await whole(old, request.audio)
      assert.deepEqual(await remote.space.keep(id, true, yes.change), {
        ok: false,
        code: 'changed'
      })

      await wish(b, id, true, no.change)
      await b.sent()
      const again = await line(other, id, 'recording-keep')
      const currentName = placement(id, again.change, true)
      assert.notEqual(currentName, oldName)
      await deliver(a, root, again)
      await a.pass()
      await rm(old) // delayed removal from A
      await deliver(b, other, yes) // delayed duplicate of an older wish
      await b.pass('full')
      for (const [p, folder] of [
        [a, root],
        [b, other]
      ] as const) {
        await whole(inDrive(p, folder, currentName), request.audio)
        await whole(inDrive(p, folder, oldName), null)
        assert.equal((await view(speechOf(p), request)).keepChange, again.change)
      }
      await serve(remote, id, 200, request.audio)
    })
  ))

test('A7 an overtaken local take-back order is dropped before it can unlink', () =>
  withLibrary(async (p, root) => {
    const request = sample(31)
    const id = request.requestId
    await assessed(speechOf(p), request)
    await p.sent()
    await wish(p, id, true, null)
    await p.sent()
    const yes = await line(root, id, 'recording-keep')
    const old = inDrive(p, root, placement(id, yes.change, true))
    const stop = p.order(['replace'], recordingPath, { code: 'EIO' })
    try {
      await wish(p, id, false, yes.change)
      await p.pass()
      const no = await line(root, id, 'recording-keep')
      await wish(p, id, true, no.change)
    } finally {
      stop()
    }
    await p.sent()
    await whole(old, request.audio)
    const now = await line(root, id, 'recording-keep')
    assert.notEqual(now.change, yes.change)
    await whole(inDrive(p, root, placement(id, now.change, true)), request.audio)
  }))

for (const delivery of ['wish first', 'score first', 'failed assessment'] as const) {
  test(`A9 independent score and Keep, ${delivery}`, () =>
    withLibrary(async (a, root) =>
      withPeer(a, async (b, other) => {
        const source = speechOf(
          a,
          delivery === 'failed assessment'
            ? {
                fetch: async () => new Response('test refusal', { status: 401 })
              }
            : {}
        )
        const remote = speechOf(b)
        const request = sample(32)
        const id = request.requestId
        await assessed(source, request)
        await a.sent()
        const pending = await line(root, id)
        await deliver(b, other, pending)
        await copyBytes(inDrive(a, root, initial(id)), inDrive(b, other, initial(id)))
        await b.pass()
        await configure(source)
        await wish(b, id, true, null)
        await b.sent()
        const yes = await line(other, id, 'recording-keep')
        if (delivery === 'wish first') {
          await deliver(a, root, yes)
          await a.pass()
        }
        const retried = await source.api.retryAssessment(id)
        assert.ok(retried.ok)
        await a.sent()
        await deliver(b, other, await line(root, id))
        await b.pass()
        if (delivery !== 'wish first') {
          await deliver(a, root, yes)
          await a.pass()
        }
        for (const [p, folder, speech] of [
          [a, root, source],
          [b, other, remote]
        ] as const) {
          const shown = await view(speech, request)
          assert.equal(shown.keepChange, yes.change)
          assert.equal(shown.keep, 'yes')
          assert.equal(shown.status, delivery === 'failed assessment' ? 'pending' : 'assessed')
          assert.equal(shown.error, delivery === 'failed assessment' ? 'unauthorized' : null)
          assert.equal(
            shown.result?.pronunciation,
            delivery === 'failed assessment' ? undefined : score.pronunciation
          )
          await whole(inDrive(p, folder, placement(id, yes.change, true)), request.audio)
        }
        assert.equal(remote.calls.length, 0)
      })
    ))
}
