import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { namesIn, withLibrary } from './folder-app-support'
import { lineText, printOf, put, treeOf } from './folder-support'
import {
  assessed,
  configure,
  copyBytes,
  days,
  deliver,
  inDrive,
  initial,
  key,
  line,
  placement,
  sample,
  score,
  serve,
  speechOf,
  view,
  waiting,
  whole,
  wish,
  withPeer
} from './recording-support'

test('A18 rebuild from the folder without a key, switch libraries, and leave legacy speech files alone', () =>
  withLibrary(async (a, root, library) => {
    const legacy = path.join(a.userData, 'speech')
    const request = sample(71)
    const id = request.requestId
    await put(path.join(legacy, initial(id)), sample(72).audio)
    await put(path.join(legacy, 'cache', 'f'.repeat(64) + '.mp3'), 'old fake cache')
    const old = () =>
      Promise.all(
        ['recordings', 'cache'].map(async (name) =>
          printOf(await treeOf(path.join(legacy, name)), true)
        )
      )
    const before = await old()
    const errorText = 'private response text from speech test'
    const failed = speechOf(a, { fetch: async () => new Response(errorText, { status: 401 }) })
    await configure(failed)
    await assessed(failed, sample(73))
    const speech = speechOf(a)
    const answer = await assessed(speech, request)
    assert.equal(answer.result?.pronunciation, score.pronunciation)
    await a.sent()
    await wish(a, id, true, null)
    await days(a, 1)
    const yes = await line(root, id, 'recording-keep')
    const shared = placement(id, yes.change, true)
    const kept = inDrive(a, root, shared)
    await whole(kept, request.audio)
    const folderBefore = printOf(await treeOf(inDrive(a, root, '')), true)
    const different = await a.folder('another-library')
    await a.choose(different, 'start')
    const other = speechOf(a)
    await serve(other, id, 404)
    assert.equal((await other.api.status()).ok, true)
    const alternate = sample(74, id)
    await assessed(other, alternate)
    await a.sent()
    await serve(other, id, 200, alternate.audio)
    await a.choose(root)
    assert.equal(a.db.status.libraryId, library)
    await serve(speechOf(a), id, 200, request.audio)
    await whole(waiting(a, id), null)
    assert.deepEqual(await old(), before)
    assert.deepEqual(printOf(await treeOf(inDrive(a, root, '')), true), folderBefore)

    await withPeer(a, async (b, otherRoot) => {
      const otherSpeech = speechOf(b)
      const status = await otherSpeech.api.status()
      assert.ok(status.ok && !status.providers.azure.configured)
      assert.equal(b.db.status.formatVersion, 20)
      // One file at a time, without copying the local database or any profile settings.
      await copyBytes(kept, inDrive(b, otherRoot, shared))
      await deliver(b, otherRoot, yes)
      const record = await line(root, id)
      await deliver(b, otherRoot, record)
      // The previous writer did not know recordingDigest. Its valid older record
      // and a file with its old name can both arrive, but cannot prove a recording.
      const withoutDigest = sample(71)
      const data: Record<string, unknown> = {
        ...record.data,
        recording: `${withoutDigest.requestId}.wav`
      }
      delete data.recordingDigest
      const legacyRecord = {
        ...record,
        id: withoutDigest.requestId,
        change: randomUUID(),
        format: 2,
        data
      }
      await deliver(b, otherRoot, { ...legacyRecord, raw: lineText(legacyRecord) })
      await put(inDrive(b, otherRoot, initial(withoutDigest.requestId)), withoutDigest.audio)
      await b.pass()
      await serve(otherSpeech, id, 200, request.audio)
      await serve(otherSpeech, withoutDigest.requestId, 404)
      assert.equal((await view(otherSpeech, withoutDigest)).recording, null)
      const shown = await view(otherSpeech, request)
      assert.equal(shown.result?.pronunciation, score.pronunciation)
      assert.equal(shown.keep, 'yes')
      assert.equal(otherSpeech.calls.length, 0)
      assert.ok(!(await namesIn(b.userData)).includes('speech/space.sqlite'))
    })
    const signs = [key, key.split('').reverse().join(''), errorText, a.userData]
    for (const folder of [root, different])
      for (const [name, { bytes }] of await treeOf(path.join(folder, 'Lingo Craft'))) {
        const text = bytes.toString('utf8')
        for (const sign of signs)
          for (const spelling of [
            sign,
            sign.replaceAll('\\', '/'),
            JSON.stringify(sign).slice(1, -1)
          ]) {
            assert.ok(!text.includes(spelling), `${name} contains private local data`)
            assert.ok(!name.includes(spelling), 'the filename contains private local data')
          }
      }
    assert.ok((await readFile(path.join(legacy, 'credentials.json'), 'utf8')).includes('azure'))
  }))
