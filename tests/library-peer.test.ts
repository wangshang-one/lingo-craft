import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { convertVault, createDiskFiles } from '../src/main/folder'
import { recordingStore } from '../src/main/database/recordings'
import { Program, query, until, withLibrary, type Page } from './folder-app-support'
import { PNG } from './folder-app-images'
import { paste, png, published, savePicture, waitingFile } from './image-fixtures'
import { wav } from './folder-app-wav'
import {
  bodyOf,
  copyFolder,
  latest,
  noteFileText,
  put,
  printOf,
  readPart,
  treeOf,
  withWorld
} from './folder-support'
import {
  assessed,
  configure,
  initial,
  line,
  placement,
  sample,
  serve,
  speechOf,
  waiting,
  wish
} from './recording-support'
import {
  bytesAt,
  digestOfBytes,
  folderPath,
  legacyLine,
  legacyNote,
  legacyPath,
  libraryAt,
  marker,
  unchanged
} from './library-support'

test('LF1 peer: an answer already acknowledged locally, both texts and an unsent kept WAV reach the converted library', () =>
  withWorld(async (world) => {
    const { a, b } = await world.pair()
    const shared = a.createNote('同じノート', '共通')
    await a.pass()
    await copyFolder(a.root, b.root)
    await b.pass()
    a.editNote(shared, '一台目の本文')
    b.editNote(shared, '二台目の本文')
    const word = b.saveWord('未送信')
    const answer = b.answer(word, 3)
    const attempt = b.speak('二台目にだけある録音', { kind: 'no_speech', engine: 'fixture' })
    assert.equal(
      recordingStore(b.engine).keep({ id: attempt, kept: true, change: null }).kind,
      'saved'
    )
    await a.pass()
    assert.equal((await b.pass()).waiting, 0, 'the local database has acknowledged the answer')
    const bData = await b.content()
    const said = latest(bData.lines, 'review-event', answer.eventId)!
    const keep = latest(bData.lines, 'recording-keep', attempt)!
    assert.ok(said && keep)

    for (const side of [a, b]) {
      const content = await side.content()
      for (const note of content.notes)
        await put(legacyPath(side.root, a.libraryId, note.file), legacyNote(note))
      const grouped = new Map<string, string[]>()
      for (const row of content.lines) {
        if (row.change === said.change) continue
        const file = `records/${side.id}/${row.time.slice(0, 7)}.jsonl`
        const selected = grouped.get(file) ?? []
        selected.push(legacyLine(row))
        grouped.set(file, selected)
      }
      for (const [file, lines] of grouped)
        await put(legacyPath(side.root, a.libraryId, file), lines.join('\n') + '\n')
      for (const name of ['notes', 'learning', 'settings'])
        await rm(side.part(name), { recursive: true, force: true })
      await marker(side.root, a.libraryId, 1)
    }
    assert.ok(!(await b.content()).lines.some(({ change }) => change === said.change))
    const kept = placement(attempt, keep.change, true)
    await put(legacyPath(b.root, a.libraryId, kept), wav())
    const image = `images/${digestOfBytes(PNG)}.png`
    const imageRecord = {
      kind: 'managed-asset',
      id: world.newId(),
      change: world.newId(),
      time: world.iso(),
      data: {
        revision: digestOfBytes(PNG),
        mime: 'image/png',
        size: PNG.length,
        width: 1,
        height: 1,
        name: '図.png'
      }
    }
    await put(
      legacyPath(b.root, a.libraryId, 'records/late/image.jsonl'),
      legacyLine(imageRecord) + '\n'
    )
    await Promise.all(
      [a, b].map(async (side) =>
        assert.equal(await convertVault(createDiskFiles(), side.root, a.libraryId), true)
      )
    )
    await Promise.all([libraryAt(a).pass({ full: true }), libraryAt(b).pass({ full: true })])
    const exported = latest((await b.content()).lines, 'review-event', answer.eventId)
    assert.ok(exported)
    assert.equal(exported.raw, said.raw)
    await unchanged(b.part(kept), wav())
    // The drive can bring old-layout bytes even after both markers changed.
    await put(legacyPath(b.root, a.libraryId, image), PNG)
    await copyFolder(b.root, a.root)
    const pass = libraryAt(a)
    await pass.pass({ full: true })
    await pass.pass({ full: true })
    assert.deepEqual(a.texts(), ['一台目の本文', '二台目の本文'].sort())
    assert.equal(a.answersCounted(), 1)
    assert.equal(latest((await a.content()).lines, 'review-event', answer.eventId)?.raw, said.raw)
    await unchanged(a.part(kept), wav())
    await unchanged(a.part(image), PNG)
  }))

for (const oldPlace of ['empty', 'half emptied', 'drive gone'] as const)
  test(`LF1 peer: ${oldPlace} keeps the database, refuses another library and remembers the former root`, () =>
    withLibrary(async (a, current, library) => {
      const old = await a.folder('other computer drive')
      const b = new Program(a.directory, path.join(a.directory, 'peer-user-data'))
      try {
        await copyFolder(folderPath(current), folderPath(old))
        await b.start()
        await b.choose(old)
        const note = await b.note('端末', '待ち続ける本文')
        const word = await b.word('未送信')
        const speech = speechOf(b)
        await configure(speech)
        const onlyHere = sample(17)
        await assessed(speech, onlyHere)
        await b.sent()
        await wish(b, onlyHere.requestId, true, null)
        await b.sent()
        const keep = await line(old, onlyHere.requestId, 'recording-keep')
        const name = placement(onlyHere.requestId, keep.change, true)
        const storage = folderPath(old, name)
        await unchanged(storage, onlyHere.audio)
        assert.equal(await b.details(note).then(({ note }) => note.title), '端末')
        const pending = (): Promise<Page[]> => b.pages()
        const pages = await pending()
        if (oldPlace === 'half emptied') {
          await rm(folderPath(old, 'vault.json'))
          await rm(folderPath(old, 'notes'), { recursive: true })
        } else if (oldPlace === 'empty') await rm(folderPath(old), { recursive: true })
        else await rm(old, { recursive: true })
        const before = printOf(await treeOf(old), true)
        await b.restart()
        const status = await b.pass('full')
        assert.ok(
          ['missing', 'none', 'arriving'].includes(status.state ?? ''),
          String(status.state)
        )
        assert.equal(await b.app.mayWrite(), null)
        assert.deepEqual(await pending(), pages)
        assert.ok((await b.headwords()).includes('未送信'))
        await b.edit(note, '待っている間の編集')
        await b.answer(word, 1)
        await b.pass('full')
        assert.deepEqual(printOf(await treeOf(old), true), before)

        const wrong = await b.folder('different library')
        await marker(wrong, '00000000-0000-4000-a000-000000000bbb', 2)
        const wrongBefore = printOf(await treeOf(wrong), true)
        const offer = await b.look(wrong, true)
        assert.ok(offer?.kind === 'refused' && offer.state === 'other')
        assert.equal(await b.app.choose(offer, 'open'), 'refused')
        assert.equal(b.db.status.libraryId, library)
        assert.deepEqual(printOf(await treeOf(wrong), true), wrongBefore)
        if (oldPlace === 'drive gone') {
          assert.equal(await b.app.mayWrite(), null)
          assert.deepEqual(await b.texts(), ['待っている間の編集'])
          assert.deepEqual(printOf(await treeOf(old), true), before)
          return
        }
        assert.deepEqual(await a.texts(), [])
        await b.choose(current)
        await b.sent()
        const binding = JSON.parse(await readFile(b.recordFile, 'utf8'))
        assert.equal(binding.format, 2)
        assert.equal(binding.root, current)
        assert.equal(binding.library, library)
        await b.restart()
        await b.sent()
        assert.deepEqual(await b.texts(), ['待っている間の編集'])
        if (oldPlace === 'half emptied') {
          await unchanged(folderPath(current, name), onlyHere.audio)
          await serve(speechOf(b), onlyHere.requestId, 200, onlyHere.audio)
          await unchanged(storage, onlyHere.audio)
          if (process.platform === 'win32') {
            assert.equal(await b.app.release(), 'done')
            await b.sent()
            assert.equal(await bytesAt(storage), null)
            await unchanged(folderPath(current, name), onlyHere.audio)
          }
        }
        const late = {
          id: randomUUID(),
          library,
          counts: { [randomUUID()]: 1 },
          savedAt: b.clock.now().toISOString(),
          title: '遅い到着',
          body: bodyOf('旧い場所に遅れて届いた本文')
        }
        const nameOfLate = `notes/${late.id}/late.json`
        const lateRaw = noteFileText(late)
        await put(folderPath(old, nameOfLate), lateRaw)
        await b.sent()
        assert.deepEqual(
          await b.texts(),
          ['旧い場所に遅れて届いた本文', '待っている間の編集'].sort()
        )
        assert.equal((await readPart(current)).notes.find(({ id }) => id === late.id)?.raw, lateRaw)
        assert.ok(!(await treeOf(old)).has('Lingo Craft/vault.json'))
        assert.deepEqual(binding.former, [{ root: old, library }])
      } finally {
        if (b.app && !b.ended) await b.close()
        await b.clean()
      }
    }))

for (const where of ['its previous root', 'a new root'])
  test(`LF1 peer: switching from A to B and back to A at ${where} carries a late recording`, () =>
    withLibrary(async (p, old, library) => {
      const speech = speechOf(p)
      await configure(speech)
      const recording = sample(24)
      await assessed(speech, recording)
      await p.sent()
      await wish(p, recording.requestId, true, null)
      await p.sent()
      const keep = await line(old, recording.requestId, 'recording-keep')
      const name = placement(recording.requestId, keep.change, true)
      const unkept = initial(recording.requestId)
      const source = folderPath(old, name)
      await unchanged(source, recording.audio)
      await rm(source)
      await rm(folderPath(old, unkept), { force: true })
      assert.equal(await bytesAt(waiting(p, recording.requestId)), null)

      const current = await p.folder('A second root')
      await marker(current, library, 2)
      await p.choose(current)
      await p.sent()
      const other = await p.folder('library B')
      await p.choose(other, 'start')
      const libraryB = p.db.status.libraryId
      assert.notEqual(libraryB, library)
      // Only the drive's late arrival at the first root can supply the WAV.
      for (const file of [name, unkept]) await rm(folderPath(current, file), { force: true })
      await put(source, recording.audio)
      await p.sent()
      assert.equal(await bytesAt(folderPath(other, name)), null, 'B never carries the late WAV')
      await unchanged(source, recording.audio)

      const former = [old]
      let returned = current
      if (where === 'a new root') {
        returned = await p.folder('A third root')
        await marker(returned, library, 2)
        former.push(current)
      }
      await p.choose(returned)
      await p.restart()
      await p.sent()
      assert.equal(p.db.status.libraryId, library)
      const arrival = await bytesAt(folderPath(returned, name))
      assert.ok(
        arrival?.equals(recording.audio),
        'the late WAV from the first root is carried to A'
      )
      await serve(speechOf(p), recording.requestId, 200, recording.audio)
      assert.deepEqual(new Set(await p.app.former()), new Set(former))
      const binding = await p.record()
      assert.equal(binding?.former?.length, former.length + 1)
      assert.deepEqual(
        new Set(binding?.former),
        new Set([...former.map((root) => ({ root, library })), { root: other, library: libraryB }])
      )
    }))

test('LF1 peer: FolderApp opens layout 1 read-only until the user converts', () =>
  withLibrary(async (a, current, library) => {
    const old = await a.folder('legacy folder')
    await marker(old, library, 1)
    const text = {
      id: '00000000-0000-4000-a000-000000000012',
      counts: { '00000000-0000-4000-a000-000000000013': 1 },
      title: '旧構成',
      body: bodyOf('変換を待つ本文'),
      savedAt: a.clock.now().toISOString()
    }
    await put(legacyPath(old, library, `notes/${text.id}/older.json`), legacyNote(text))
    const b = new Program(a.directory, path.join(a.directory, 'legacy profile'))
    try {
      await b.start()
      await b.choose(old)
      await b.close()
      await put(b.recordFile, JSON.stringify({ format: 1, root: old, library }))
      await b.open()
      assert.equal((await b.app.status()).state, 'older')
      assert.equal(await b.app.mayWrite(), null)
      assert.deepEqual(await b.texts(), [])
      const before = printOf(await treeOf(old), true)
      await b.note('端末', '待つ間のノート')
      assert.equal((await b.pass('full')).state, 'older')
      assert.deepEqual(printOf(await treeOf(old), true), before)
      assert.equal(await b.app.convert(), 'done')
      await b.sent()
      assert.deepEqual(await b.texts(), ['変換を待つ本文', '待つ間のノート'].sort())
      assert.equal(await b.app.mayWrite(), old)
      assert.equal(await a.app.mayWrite(), current)
    } finally {
      if (b.app && !b.ended) await b.close()
      await b.clean()
    }
  }))

test('LF1 peer: an image and recording created in older wait locally until convert publishes them', () =>
  withLibrary(async (p, root, library) => {
    await marker(root, library, 1)
    assert.equal((await p.pass('full')).state, 'older')
    const before = printOf(await treeOf(root), true)
    const picture = await paste(p)
    await savePicture(p, picture)
    const speech = speechOf(p)
    const recording = sample(23)
    await configure(speech)
    await assessed(speech, recording)
    const localImage = waitingFile(p, picture)
    const localRecording = waiting(p, recording.requestId)
    const remoteImage = published(root, picture)
    const remoteRecording = folderPath(root, initial(recording.requestId))
    assert.equal((await p.pass('full')).state, 'older')
    await unchanged(localImage, PNG)
    await unchanged(localRecording, recording.audio)
    assert.equal(await bytesAt(remoteImage), null)
    assert.equal(await bytesAt(remoteRecording), null)
    assert.deepEqual(printOf(await treeOf(root), true), before)
    assert.equal(await p.app.convert(), 'done')
    await p.sent()
    await unchanged(remoteImage, PNG)
    await unchanged(remoteRecording, recording.audio)
    assert.equal(await bytesAt(localImage), null)
    assert.equal(await bytesAt(localRecording), null)
  }))

test('LF1 peer: on the first converted pass only a truly missing image is reported gone', () =>
  withLibrary(async (p, root, library) => {
    await paste(p)
    const missing = await paste(p, png(92))
    const speech = speechOf(p)
    await configure(speech)
    const ordinary = sample(31)
    const kept = sample(32)
    await assessed(speech, ordinary)
    await assessed(speech, kept)
    await p.sent()
    await wish(p, kept.requestId, true, null)
    await p.sent()
    const keep = await line(root, kept.requestId, 'recording-keep')
    const present = [
      [`images/${digestOfBytes(PNG)}.png`, PNG],
      [initial(ordinary.requestId), ordinary.audio],
      [placement(kept.requestId, keep.change, true), kept.audio]
    ] as const
    assert.equal((await p.app.status()).gone, null)
    await marker(root, library, 1)
    assert.equal((await p.pass('full')).state, 'older')
    // Keeping can leave a plain copy behind. The kept recording, too, must
    // have no usable WAV outside the legacy subtree when the pass starts.
    await rm(folderPath(root, initial(kept.requestId)), { force: true })
    assert.equal(await bytesAt(waiting(p, kept.requestId)), null)
    assert.equal(await bytesAt(waiting(p, ordinary.requestId)), null)
    for (const [name, bytes] of present) {
      await unchanged(folderPath(root, name), bytes)
      await put(legacyPath(root, library, name), bytes)
      await rm(folderPath(root, name))
    }
    await unchanged(published(root, missing), png(92))
    await rm(published(root, missing))
    const before = p.messages.length
    assert.equal(await p.app.convert(), 'done')
    const convertedPass = () =>
      p.messages.slice(before).find(({ status }) => status.state === 'ours' && !status.running)
    await until('first converted pass', () => !!convertedPass())
    const converted = convertedPass()!
    assert.ok(
      converted.status.former?.some(({ left }) => left > 0),
      'former files still wait for the order'
    )
    for (const [name, bytes] of present) await unchanged(folderPath(root, name), bytes)
    assert.deepEqual(
      [converted.status.gone?.count, converted.status.gone?.recordings],
      [1, 0],
      'the only disappearance is the image absent from both places'
    )
    assert.deepEqual(
      await query(p.db.status.file, "SELECT name FROM folder_images WHERE state='gone'"),
      [{ name: path.basename(published(root, missing)) }]
    )
    assert.deepEqual(
      (await p.pass('full')).gone,
      converted.status.gone,
      'the same loss keeps its finding number'
    )
    await p.app.noted(converted.status.gone!.upTo)
    assert.equal((await p.pass('full')).gone, null, 'the acknowledged loss is not announced again')
  }))

for (const unreadable of ['former library', 'former images folder'] as const)
  test(`LF1 peer: an unreadable ${unreadable} defers image and recording loss notices`, () =>
    withLibrary(async (p, old, library) => {
      const current = await p.folder('current library')
      await marker(current, library, 2)
      await p.choose(current)
      await p.sent()
      assert.deepEqual(await p.app.former(), [old])

      const missingImage = await paste(p, png(93))
      const formerImage = await paste(p)
      const speech = speechOf(p)
      await configure(speech)
      const missingRecording = sample(33)
      const formerRecording = sample(34)
      for (const recording of [missingRecording, formerRecording]) await assessed(speech, recording)
      await p.sent()
      const keptNames: string[] = []
      for (const { requestId } of [missingRecording, formerRecording]) {
        await wish(p, requestId, true, null)
        await p.sent()
        const keep = await line(current, requestId, 'recording-keep')
        keptNames.push(placement(requestId, keep.change, true))
        assert.equal(await bytesAt(waiting(p, requestId)), null)
        await rm(folderPath(current, initial(requestId)), { force: true })
      }

      const missingImageFile = published(current, missingImage)
      const formerImageFile = published(current, formerImage)
      await unchanged(missingImageFile, png(93))
      await unchanged(formerImageFile, PNG)
      await unchanged(folderPath(current, keptNames[0]), missingRecording.audio)
      await unchanged(folderPath(current, keptNames[1]), formerRecording.audio)
      assert.equal(await bytesAt(waitingFile(p, missingImage)), null)
      assert.equal(await bytesAt(waitingFile(p, formerImage)), null)
      assert.equal((await p.app.status()).gone, null)
      await put(published(old, formerImage), PNG)
      await put(folderPath(old, keptNames[1]), formerRecording.audio)
      await rm(formerImageFile)
      await rm(folderPath(current, keptNames[1]))
      await rm(missingImageFile)
      await rm(folderPath(current, keptNames[0]))

      const denied = folderPath(old, ...(unreadable === 'former library' ? [] : ['images']))
      const pattern = denied
        .split(path.sep)
        .join('/')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const restore = p.order(['list'], `^${pattern}$`, { code: 'EACCES' })
      let partial
      try {
        partial = await p.pass('full')
        assert.ok(
          partial.skipped.some(({ file, reason }) => file === denied && reason === 'unopened')
        )
      } finally {
        restore()
      }

      const recovered = (await p.pass('full')).gone
      assert.ok(recovered)
      assert.deepEqual(
        { whileUnreadable: partial.gone, recovered: [recovered.count, recovered.recordings] },
        { whileUnreadable: null, recovered: [1, 1] },
        'only files absent from every place are reported, after the former place can be listed'
      )
      await unchanged(formerImageFile, PNG)
      await unchanged(folderPath(current, keptNames[1]), formerRecording.audio)
      assert.deepEqual(
        await query(
          p.db.status.file,
          "SELECT name FROM folder_images WHERE state='gone' ORDER BY name"
        ),
        [path.basename(missingImageFile), keptNames[0].slice('recordings/'.length)]
          .sort()
          .map((name) => ({ name }))
      )
      assert.deepEqual((await p.pass('full')).gone, recovered, 'no new finding on another pass')
      await p.app.noted(recovered.upTo)
      assert.equal((await p.pass('full')).gone, null, 'acknowledged losses stay acknowledged')
    }))
