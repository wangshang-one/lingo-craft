import assert from 'node:assert/strict'
import { rm, utimes } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { PNG } from './folder-app-images'
import {
  assertFileBytes as unchanged,
  assertBytes,
  latest,
  lineText,
  put,
  withWorld
} from './folder-support'
import {
  bytesAt,
  confirmedDrive,
  digestOfBytes,
  folderPath,
  libraryAt,
  marker
} from './library-support'
import { mp3 } from './read-aloud-fixture'

const windows = { skip: process.platform !== 'win32' }
const full = { full: true }

for (const area of ['dictionaries', 'files/pdf'])
  test('LF1 material: only stale transfer temporaries go in ' + area, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const dir = area + '/' + world.newId()
      const basename = area === 'dictionaries' ? 'a'.repeat(64) + '.mdx' : '資料.pdf'
      const stale = a.part(dir + '/.~' + basename + '.' + world.newId() + '.tmp')
      const young = a.part(dir + '/.~' + basename + '.' + world.newId() + '.tmp')
      const unknown = stale + '.user'
      const finished = a.part(dir + '/' + basename)
      for (const [kind, file] of Object.entries({ stale, young, unknown, finished })) {
        await put(file, kind)
        const time = new Date(a.now().getTime() - (kind === 'young' ? 23 : 25) * 3600000)
        await utimes(file, time, time)
      }
      await libraryAt(a).pass(full)
      await unchanged(young, 'young')
      await unchanged(unknown, 'unknown')
      await unchanged(finished, 'finished')
      assertBytes(await bytesAt(stale), null, 'stale transfer temporary in ' + area + ' must go')
    })
  )

for (const situation of ['matching record', 'different target bytes', 'no record'] as const)
  test('LF1 material: a former PDF with ' + situation, windows, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const bytes = Buffer.from('%PDF-1.7 former original')
      const record =
        situation === 'no record' ? null : await a.addMaterial('material.pdf', bytes.length, bytes)
      const name = record?.relativePath ?? 'files/pdf/' + world.newId() + '/material.pdf'
      const source = folderPath(old, name)
      const target = a.part(name)
      if (record) await rm(target)
      if (record) {
        await a.pass(full)
        const original = latest((await a.content()).lines, 'asset', record.assetId)!
        assert.ok(original)
        await put(
          folderPath(old, 'files/index/imported.jsonl'),
          lineText({
            ...original,
            time: world.iso(1000),
            change: world.newId(),
            data: original.data
          }) + '\n'
        )
      }
      await put(source, bytes)
      const other = Buffer.from('%PDF-1.7 competing bytes')
      if (situation === 'different target bytes') await put(target, other)
      const report = await libraryAt(a, [old], confirmedDrive).pass(full)
      if (situation === 'matching record') {
        await unchanged(target, bytes)
        assertBytes(
          await bytesAt(source),
          null,
          'the carried PDF was read back before the source went'
        )
      } else {
        await unchanged(source, bytes)
        if (situation === 'different target bytes') {
          await unchanged(target, other)
          assert.ok(
            report.skipped.some(({ file, reason }) => file === target && reason === 'damaged'),
            'the competing target was reported'
          )
        } else assertBytes(await bytesAt(target), null)
      }
    })
  )

test(
  'LF1 material: a merged marker permits anonymous content but keeps B’s lines and notes foreign',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const b = await world.computer('B')
      const noteId = b.createNote('B note', 'B’s private text')
      b.saveWord('B word')
      await b.pass(full)
      const note = await b.currentFile(noteId)
      const word = (await b.content()).lines.find(({ kind }) => kind === 'language-entry')!
      const notePath = b.part(note.file)
      const originalNote = readFileSync(notePath)
      const logPath = b.part(word.file)
      const log = await bytesAt(logPath)
      assert.ok(log)
      const dictionary = Buffer.from('unregistered dictionary part')
      const audio = mp3(9)
      const content = new Map<string, Buffer>([
        [`images/${digestOfBytes(PNG)}.png`, PNG],
        [`dictionaries/${world.newId()}/${digestOfBytes(dictionary)}.mdx`, dictionary],
        [`read-aloud/${'a'.repeat(64)}.${digestOfBytes(audio)}.mp3`, audio]
      ])
      for (const [name, bytes] of content) await put(b.part(name), bytes)
      await marker(b.root, a.libraryId, 2)
      const disk = createDiskFiles()
      const taken = new Set<string>()
      const bySource = new Map([...content].map(([name, bytes]) => [b.part(name), { name, bytes }]))
      await libraryAt(a, [b.root], confirmedDrive, {
        ...disk,
        async take(file, may) {
          const expected = bySource.get(file)
          assert.ok(expected, 'only the three anonymous content files may be taken: ' + file)
          assertBytes(readFileSync(a.part(expected.name)), expected.bytes)
          const result = await disk.take(file, may)
          if (result === 'removed') taken.add(file)
          return result
        }
      }).pass(full)
      assert.deepEqual(taken, new Set(bySource.keys()))
      assert.deepEqual(a.texts(), [])
      assert.deepEqual(a.headwords(), [])
      assert.deepEqual(a.dictionaryTitles(), [])
      assert.deepEqual((await a.content()).lines, [])
      await unchanged(notePath, originalNote)
      await unchanged(logPath, log)
      for (const [name, bytes] of content) {
        await unchanged(a.part(name), bytes)
        assertBytes(await bytesAt(b.part(name)), null)
      }
    })
)
