import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, rm } from 'node:fs/promises'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import type { Answer, System } from '../src/main/drive/look'
import { wav } from './folder-app-wav'
import { PNG } from './folder-app-images'
import { mp3 } from './read-aloud-fixture'
import { locked } from './image-lock'
import {
  bodyOf,
  copyIdOf,
  latest,
  lineText,
  noteFileText,
  printOf,
  put,
  readPart,
  treeOf,
  withWorld,
  type Computer,
  type World
} from './folder-support'
import {
  bytesAt,
  confirmedDrive,
  digestOfBytes,
  folderPath,
  legacyLine,
  legacyNote,
  libraryAt,
  marker,
  unchanged
} from './library-support'

const windows = { skip: process.platform !== 'win32' }

test(
  'LF1 former: an uncovered note stays until both the preserved copy and final deletion are confirmed',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('old title', 'text seen before deletion')
      await a.pass()
      const original = await a.currentFile(id)
      a.purgeNote(id)
      await a.pass()
      const deletion = latest((await a.content()).lines, 'note-deletion', id)
      assert.ok(deletion)
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const uncovered = {
        ...original,
        counts: { ...original.counts, [world.newId()]: 1 },
        title: 'uncovered branch',
        body: bodyOf('uncovered former text'),
        revision: world.newId()
      }
      const copy = copyIdOf(uncovered)
      const raw = noteFileText(uncovered)
      const source = folderPath(old, original.file)
      await put(source, raw)
      const real = createDiskFiles()
      let refusals = 0
      const refusing = libraryAt(a, [old], confirmedDrive, {
        ...real,
        replace(file, bytes, may) {
          if (path.dirname(file) === a.part(`notes/${copy}`)) {
            refusals++
            throw Object.assign(new Error('fixture refuses copy publication'), { code: 'EACCES' })
          }
          return real.replace(file, bytes, may)
        }
      })
      await refusing.pass({ full: true })
      assert.ok(refusals, 'proof text could not reach the library')
      await unchanged(source, raw)
      assert.equal((await a.noteFiles(copy)).length, 0)
      let withheld = a.part(deletion.file)
      const asked = new Set<string>()
      const pass = libraryAt(a, [old], {
        drive: () => ({ name: 'Fixture Drive' }),
        ask(file) {
          asked.add(file)
          return file === withheld ? 'unconfirmed' : 'confirmed'
        }
      })
      await pass.pass({ full: true })
      await pass.pass({ full: true })
      const copied = await a.currentFile(copy)
      assert.equal(copied.from, id)
      assert.equal(copied.body, uncovered.body)
      assert.ok(asked.has(withheld))
      await unchanged(source, raw)
      withheld = a.part(copied.file)
      asked.clear()
      await pass.pass({ full: true, release: true })
      assert.ok(asked.has(withheld))
      await unchanged(source, raw)
      withheld = ''
      await pass.pass({ full: true })
      assert.equal(await bytesAt(source), null)
      assert.deepEqual(a.texts(), ['uncovered former text'])
    })
)

test('LF1 former: matching layout-1 child is an input even under a foreign marker', windows, () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const old = path.join(world.directory, 'shared former')
    const another = world.newId()
    await marker(old, another, 2)
    const id = world.newId()
    const text = {
      id,
      counts: { [world.newId()]: 1 },
      savedAt: world.iso(),
      title: '旧構成の本文',
      body: bodyOf('正しい資料庫の本文')
    }
    const legacy = folderPath(old, a.libraryId, `notes/${id}/version.json`)
    const other = folderPath(old, `notes/${id}/version.json`)
    await put(legacy, legacyNote(text))
    // Even a signed line or text of ours in the direct tree is barred by this marker.
    const foreign = noteFileText({ ...text, library: a.libraryId, body: bodyOf('別の本文') })
    await put(other, foreign)
    const pass = libraryAt(a, [old], confirmedDrive)
    await pass.pass({ full: true })
    await pass.pass({ full: true })
    assert.deepEqual(a.texts(), ['正しい資料庫の本文'])
    assert.equal(await bytesAt(legacy), null, 'the covered layout-1 source was taken')
    await unchanged(other, foreign)
    await unchanged(folderPath(old, 'vault.json'), JSON.stringify({ layout: 2, library: another }))
  })
)

async function earlier(world: World) {
  const a = await world.computer('A')
  const old = path.join(world.directory, 'former')
  await marker(old, a.libraryId, 2)
  const digest = digestOfBytes(PNG)
  const asset = world.newId()
  const line = {
    library: a.libraryId,
    kind: 'managed-asset',
    id: asset,
    change: world.newId(),
    time: world.iso(),
    data: {
      revision: digest,
      mime: 'image/png',
      size: PNG.length,
      width: 1,
      height: 1,
      name: '図.png'
    }
  }
  const file = `images/${digest}.png`
  const log = folderPath(old, 'images/index/earlier.jsonl')
  const source = folderPath(old, file)
  await put(log, lineText(line) + '\n')
  await put(source, PNG)
  return { a, old, file, source, log, line, target: a.part(file) }
}

test(
  'LF1 former: an input never serves as the current name, presence or deletion proof',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const note = a.createNote('題', '初めの本文')
      const word = a.saveWord('桜')
      await a.pass()
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const original = await a.currentFile(note)
      const alternate = `notes/${note}/different-name.json`
      await put(folderPath(old, alternate), original.raw)
      const wordLog = folderPath(old, 'learning/words/from-peer.jsonl')
      const wordLines = (await a.content()).lines.filter(({ id }) => id === word)
      await put(wordLog, wordLines.map(({ raw }) => raw + '\n').join(''))
      const files = createDiskFiles()
      const tried: string[] = []
      const pass = libraryAt(
        a,
        [old],
        {
          drive: () => ({ name: 'Fixture Drive' }),
          ask: (file) =>
            file.startsWith(a.part(`notes/${note}`) + path.sep) ? 'unconfirmed' : 'confirmed'
        },
        {
          ...files,
          replace(file, bytes, may) {
            tried.push(file)
            return files.replace(file, bytes, may)
          }
        }
      )
      await rm(a.part(original.file))
      for (const file of new Set(wordLines.map((line) => line.file))) await rm(a.part(file))
      assert.equal((await pass.pass({ full: true })).state, 'ours')
      const restored = await a.currentFile(note)
      assert.equal(restored.raw, original.raw)
      assert.notEqual(restored.file, alternate)
      assert.ok(tried.includes(a.part(restored.file)))
      await pass.pass({ full: true })
      const lines = (await a.content()).lines
      for (const line of wordLines) assert.ok(lines.some(({ raw }) => raw === line.raw))
      assert.equal(await bytesAt(wordLog), null, 'confirmed word log was taken')
      await unchanged(folderPath(old, alternate), original.raw)

      // A final line read only in the former place cannot authorize removing the
      // current version when publication of that line is refused.
      const deletion = lineText({
        library: a.libraryId,
        kind: 'note-deletion',
        id: note,
        change: world.newId(),
        time: world.iso(60_000),
        data: { counts: original.counts, from: null }
      })
      await put(folderPath(old, 'notes/index/deletion.jsonl'), deletion + '\n')
      const blocked = libraryAt(a, [old], confirmedDrive, {
        ...files,
        append(file, bytes, inspect) {
          if (file.startsWith(a.part('notes/index')))
            throw Object.assign(Error('fixture refusal'), { code: 'EACCES' })
          return files.append(file, bytes, inspect)
        }
      })
      await blocked.pass({ full: true })
      assert.deepEqual(a.notes(), [])
      await unchanged(a.part(restored.file), original.raw)
      await unchanged(folderPath(old, 'notes/index/deletion.jsonl'), deletion + '\n')
    })
)

for (const answer of ['confirmed', 'unconfirmed', 'unknown', 'gone', 'none'] as const)
  test(`LF1 former: exact destination proof with drive answer ${answer}`, windows, () =>
    withWorld(async (world) => {
      const { a, old, source, target } = await earlier(world)
      const asked: string[] = []
      const drive: System = {
        drive(root) {
          assert.equal(root, a.root)
          return answer === 'none' ? null : { name: 'Fixture Drive' }
        },
        ask(file): Answer {
          asked.push(file)
          assert.ok(file.startsWith(a.part() + path.sep), file)
          assert.ok(existsSync(file), file)
          return file === target && answer !== 'none' ? answer : 'confirmed'
        }
      }
      const pass = libraryAt(a, [old], drive)
      await pass.pass({ full: true })
      const report = await pass.pass({ full: true })
      await unchanged(target, PNG)
      if (answer === 'none') assert.deepEqual(asked, [])
      else assert.ok(asked.includes(target), 'the proof file was queried')
      if (answer === 'confirmed') {
        assert.equal(await bytesAt(source), null)
      } else {
        await unchanged(source, PNG)
        assert.ok(report.former.some(({ left }) => left >= 1))
        if (answer === 'none') assert.ok(report.former.some(({ waiting }) => waiting >= 1))
        await pass.pass({ full: true, release: true })
        if (answer === 'none') assert.equal(await bytesAt(source), null)
        else await unchanged(source, PNG)
      }
      assert.ok(existsSync(folderPath(old, 'vault.json')), 'only a move removes that marker')
    })
  )

async function contentControl(a: Computer, old: string) {
  const bytes = mp3(72)
  const file = `read-aloud/${'f'.repeat(64)}.${digestOfBytes(bytes)}.mp3`
  const source = folderPath(old, file)
  await put(source, bytes)
  await put(a.part(file), bytes)
  return {
    async removed() {
      assert.equal(await bytesAt(source), null, 'the eligible former audio was taken')
      await unchanged(a.part(file), bytes)
    }
  }
}

test('LF1 former: valid source and a different destination both stay', windows, () =>
  withWorld(async (world) => {
    const { a, old, source, target } = await earlier(world)
    const occupied = Buffer.from('another file already has that name')
    await put(target, occupied)
    const control = await contentControl(a, old)
    const pass = libraryAt(a, [old], confirmedDrive)
    for (let count = 0; count < 2; count++) {
      const report = await pass.pass({ full: true })
      await unchanged(source, PNG)
      await unchanged(target, occupied)
      assert.ok(report.former.some(({ left }) => left > 0))
      assert.ok(report.skipped.some(({ file }) => file === source || file === target))
    }
    await control.removed()
  })
)

test('LF1 former: a destination changed before readback supplies no proof', windows, () =>
  withWorld(async (world) => {
    const { a, old, source, target } = await earlier(world)
    const damaged = Buffer.from('bytes changed after destination flush')
    let touched = false
    let changed = false
    const control = await contentControl(a, old)
    const files = createDiskFiles((step, file) => {
      if (step !== 'destination-flushed' || file !== target || touched) return
      touched = true
      try {
        writeFileSync(target, damaged)
        changed = true
      } catch (error) {
        // An exclusive destination handle can close the real race itself.
        assert.match(String((error as NodeJS.ErrnoException).code), /^(EBUSY|EACCES|EPERM)$/)
      }
    })
    const pass = libraryAt(a, [old], confirmedDrive, files)
    await pass.pass({ full: true })
    assert.ok(touched, 'the write was attempted between flush and readback')
    if (changed) {
      await unchanged(source, PNG)
      await unchanged(target, damaged)
      await pass.pass({ full: true })
      await unchanged(source, PNG)
      await unchanged(target, damaged)
    } else {
      await unchanged(target, PNG)
      await pass.pass({ full: true })
      assert.equal(await bytesAt(source), null)
    }
    await control.removed()
  })
)

test(
  'LF1 former: a source changed immediately before take stays with the appended record',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, log } = await earlier(world)
      const files = createDiskFiles()
      const first = await readFile(log)
      const entry = a.saveWord('直前')
      await a.pass()
      const late = (await a.content()).lines
        .filter(
          ({ id, kind, data }) => id === entry || (kind === 'entry-save' && data.entryId === entry)
        )
        .map(({ raw }) => raw + '\n')
        .join('')
      assert.equal(late.trimEnd().split('\n').length, 2, 'entry and save arrive together')
      // Remove the current word proof. Independently add the last line at take,
      // after the pass has read and settled the former input.
      await rm(a.part('learning/words'), { recursive: true })
      const peer = await world.computer('B', { root: a.root, library: a.libraryId })
      let challenged = false
      const pass = libraryAt(peer, [old], confirmedDrive, {
        ...files,
        async take(file, may) {
          if (file === log && !challenged) {
            challenged = true
            await appendFile(file, late)
          }
          return files.take(file, may)
        }
      })
      for (let count = 0; !challenged && count < 3; count++) await pass.pass({ full: true })
      assert.ok(challenged, 'the former log was offered for removal')
      await unchanged(log, Buffer.concat([first, Buffer.from(late)]))
      await pass.pass({ full: true })
      assert.deepEqual(peer.headwords(), ['直前'])
    })
)

test(
  'LF1 former: late arrivals survive after the last list and a restart of an empty or gone place',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, source } = await earlier(world)
      const files = createDiskFiles()
      const stranded = path.join(path.dirname(source), 'unrelated.txt')
      let arrived = false
      const pass = libraryAt(a, [old], confirmedDrive, {
        ...files,
        async take(file, may) {
          if (file === source && !arrived) {
            arrived = true
            await put(stranded, 'arrived after the former listing')
          }
          return files.take(file, may)
        }
      })
      for (let count = 0; !arrived && count < 3; count++) await pass.pass({ full: true })
      assert.ok(arrived)
      assert.equal(await bytesAt(source), null)
      await unchanged(stranded, 'arrived after the former listing')
      await rm(old, { recursive: true })
      await pass.pass({ full: true })
      await mkdir(old)
      await pass.pass({ full: true })
      await a.restart()
      const id = world.newId()
      const text = noteFileText({
        library: a.libraryId,
        id,
        counts: { [world.newId()]: 1 },
        savedAt: world.iso(),
        title: '遅い到着',
        body: bodyOf('遅れて届いた本文')
      })
      await put(folderPath(old, `notes/${id}/arrived.json`), text)
      await libraryAt(a, [old]).pass({ full: true })
      assert.deepEqual(a.texts(), ['遅れて届いた本文'])
      assert.equal((await a.currentFile(id)).raw, text)
      assert.ok(existsSync(old), 'the chosen root is kept')
    })
)

test('LF1 former: an unreadable former path makes the whole pass incomplete', windows, () =>
  withWorld(async (world) => {
    const { a, old, source, target } = await earlier(world)
    const other = path.join(world.directory, 'second former')
    await marker(other, a.libraryId, 2)
    const lockedFile = folderPath(other, 'learning/words/locked.jsonl')
    await put(lockedFile, 'unknown content\n')
    await locked(lockedFile, async () => {
      const report = await libraryAt(a, [old, other], confirmedDrive).pass({ full: true })
      assert.ok(
        report.skipped.some(({ file, reason }) => file === lockedFile && reason === 'unopened')
      )
      await unchanged(source, PNG)
    })
    const pass = libraryAt(a, [old, other], confirmedDrive)
    await pass.pass({ full: true })
    await pass.pass({ full: true })
    await unchanged(target, PNG)
    assert.equal(await bytesAt(source), null)
  })
)

test(
  'LF1 former: a missing marker permits named records only and another marker protects the whole place',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, source, target, log, line } = await earlier(world)
      const foreign = world.newId()
      await marker(old, foreign, 2)
      const before = printOf(await treeOf(old), true)
      const own = path.join(world.directory, 'marked former control')
      await marker(own, a.libraryId, 2)
      const control = await contentControl(a, own)
      const pass = libraryAt(a, [old, own], confirmedDrive)
      await pass.pass({ full: true })
      await control.removed()
      assert.equal(await bytesAt(target), null)
      assert.deepEqual(printOf(await treeOf(old), true), before)
      await rm(folderPath(old, 'vault.json'))
      await rm(log)
      const unrelatedAudio = Buffer.from('ID3 former read-aloud')
      const readAloud = `read-aloud/${'a'.repeat(64)}.${digestOfBytes(unrelatedAudio)}.mp3`
      await put(folderPath(old, readAloud), unrelatedAudio)
      await put(log, legacyLine(line) + '\n')
      const attempt = world.newId()
      const recordingName = `recordings/${attempt}.wav`
      const recording = folderPath(old, recordingName)
      await put(recording, wav())
      await pass.pass({ full: true })
      assert.equal(await bytesAt(target), null)
      await unchanged(source, PNG)
      await unchanged(recording, wav())
      await unchanged(folderPath(old, readAloud), unrelatedAudio)
      assert.equal(await bytesAt(a.part(recordingName)), null)
      assert.equal(await bytesAt(a.part(readAloud)), null)
      // Matching destination bytes still cannot establish that either old audio source is ours.
      await put(a.part(recordingName), wav())
      await put(a.part(readAloud), unrelatedAudio)
      await put(log, lineText(line) + '\n')
      await pass.pass({ full: true })
      await pass.pass({ full: true })
      assert.equal((await readPart(a.root)).lines.find(({ id }) => id === line.id)?.kind, line.kind)
      await unchanged(target, PNG)
      assert.equal(await bytesAt(source), null, 'the image acquired a record and was taken')
      await unchanged(recording, wav())
      await unchanged(folderPath(old, readAloud), unrelatedAudio)
    })
)

test(
  'LF1 former: removing a log requires confirmation of every destination that accounts for it',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('二つの証拠')
      a.answer(word, 3)
      await a.pass()
      const present = (await a.content()).lines
      const sources = present.filter(({ kind }) => kind === 'entry-save' || kind === 'review-event')
      assert.deepEqual(sources.map(({ kind }) => kind).sort(), ['entry-save', 'review-event'])
      const proof = sources.find(({ kind }) => kind === 'review-event')!
      const old = path.join(world.directory, 'old')
      await marker(old, a.libraryId, 2)
      const log = folderPath(old, 'settings/mixed.jsonl')
      const raw = sources.map((line) => line.raw + '\n').join('')
      await put(log, raw)
      const asked = new Set<string>()
      const drive: System = {
        drive: () => ({ name: 'fixture' }),
        ask(file) {
          asked.add(file)
          return file === a.part(proof.file) ? 'unconfirmed' : 'confirmed'
        }
      }
      const pass = libraryAt(a, [old], drive)
      await pass.pass({ full: true })
      assert.ok(asked.has(a.part(proof.file)))
      await unchanged(log, raw)
      drive.ask = () => 'confirmed'
      await pass.pass({ full: true })
      assert.equal(await bytesAt(log), null)
      assert.equal(a.answersCounted(), 1, 'the duplicate answer counted once')
    })
)

test(
  'LF1 former: a pruned dictionary look never returns and its accounted log can leave',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.addDictionary('履歴のある辞書')
      a.saveLook(id, { css: 'a { color: red }' })
      a.saveLook(id, { css: 'a { color: green }' })
      await a.pass()
      const first = (await a.content()).lines.find(
        ({ kind }) => kind === 'dictionary-style-version'
      )
      assert.ok(first)
      const old = path.join(world.directory, 'old')
      await marker(old, a.libraryId, 2)
      const log = folderPath(old, 'dictionaries/index/old-look.jsonl')
      await put(log, first.raw + '\n')
      for (let index = 0; index < 23; index++)
        a.saveLook(id, { css: `a { color: rgb(${index} 0 0) }` })
      await a.pass()
      // Use a new computer and only the last 20 rows' actual file representations.
      const b = await world.computer('B', { library: a.libraryId })
      const content = await a.content()
      const looks = content.lines
        .filter(({ kind }) => kind === 'dictionary-style-version')
        .sort(
          (left, right) =>
            String(left.data.savedAt).localeCompare(String(right.data.savedAt)) ||
            left.id.localeCompare(right.id)
        )
        .slice(-20)
      assert.equal(looks.length, 20)
      assert.ok(!looks.some(({ id }) => id === first.id))
      await put(
        b.part('dictionaries/index/current.jsonl'),
        [...content.lines.filter(({ kind }) => kind !== 'dictionary-style-version'), ...looks]
          .map(({ raw }) => raw + '\n')
          .join('')
      )
      const pass = libraryAt(b, [old], confirmedDrive)
      await pass.pass({ full: true })
      await pass.pass({ full: true })
      assert.deepEqual(
        b
          .sql<{ id: string }>(
            'SELECT id FROM dictionary_style_versions WHERE dictionary_id=? ORDER BY id',
            id
          )
          .map((row) => row.id),
        looks.map((row) => row.id).sort()
      )
      assert.equal(await bytesAt(log), null)
    })
)
