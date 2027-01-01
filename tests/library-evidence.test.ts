import assert from 'node:assert/strict'
import { link, readFile, rename, rmdir, symlink, truncate } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { bodyOf, latest, lineText, noteFileText, put, withWorld } from './folder-support'
import {
  bytesAt,
  confirmedDrive,
  digestOfBytes,
  folderPath,
  libraryAt,
  marker,
  unchanged
} from './library-support'
import { mp3 } from './read-aloud-fixture'

const windows = { skip: process.platform !== 'win32' }
const full = { full: true }
const release = { full: true, release: true }

test(
  'LF1 evidence: a deletion with the same change ID but a different signature keeps its log',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const id = a.createNote('original', 'original text')
      await a.pass()
      a.purgeNote(id)
      await a.pass()
      const deletion = latest((await a.content()).lines, 'note-deletion', id)!
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const control = folderPath(old, 'notes/index/control.jsonl')
      const source = folderPath(old, 'notes/index/signature-disagrees.jsonl')
      const different = lineText({ ...deletion, time: world.iso(1000) })
      assert.notEqual(different, deletion.raw)
      await put(control, deletion.raw + '\n')
      const contents = deletion.raw + '\n' + different + '\n'
      await put(source, contents)
      const report = await libraryAt(a, [old], confirmedDrive).pass(full)
      assert.deepEqual(
        report.skipped.filter(({ file }) => file === source),
        []
      )
      assert.equal(await bytesAt(control), null, 'the exact deletion releases the clean log')
      assert.equal(latest((await a.content()).lines, 'note-deletion', id)?.raw, deletion.raw)
      await unchanged(source, contents)
    })
)

test('LF1 evidence: an uncovered note with an unpublished conflict copy stays', windows, () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const id = a.createNote('base', 'base')
    await a.pass()
    const base = await a.currentFile(id)
    a.purgeNote(id)
    await a.pass()
    const deletion = latest((await a.content()).lines, 'note-deletion', id)!
    const old = path.join(world.directory, 'former')
    await marker(old, a.libraryId, 2)
    const source = folderPath(old, base.file)
    const text = noteFileText({
      ...base,
      counts: { ...base.counts, [world.newId()]: 1 },
      body: bodyOf('the branch never seen by the deletion'),
      revision: world.newId()
    })
    const control = folderPath(old, 'notes/index/control.jsonl')
    await put(source, text)
    await put(control, deletion.raw + '\n')
    const disk = createDiskFiles()
    let refused = 0
    const pass = libraryAt(a, [old], confirmedDrive, {
      ...disk,
      async replace(file) {
        assert.ok(file.startsWith(a.part('notes') + path.sep))
        refused++
        return false
      }
    })
    await pass.pass(full)
    assert.ok(refused, 'the branch was refused without a disk error')
    assert.equal(await bytesAt(control), null)
    await unchanged(source, text)
  })
)

test(
  'LF1 evidence: a settled log row whose append vanished supplies no removal proof',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      a.saveWord('control')
      await a.pass()
      const controlLine = (await a.content()).lines.find(({ kind }) => kind === 'entry-save')!
      a.saveWord('vanishing proof')
      await a.pass()
      const all = (await a.content()).lines
      const word = all.find(({ kind, id }) => kind === 'entry-save' && id !== controlLine.id)!
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const source = folderPath(old, 'settings/word.jsonl')
      const control = folderPath(old, 'settings/control.jsonl')
      // The two sources have different proof files. The destination append can be
      // accepted, then truncated by another writer before the carry readback.
      await put(a.part(word.file), '')
      await put(a.part('settings/control.jsonl'), controlLine.raw + '\n')
      const raw = word.raw + '\n'
      await put(source, raw)
      await put(control, controlLine.raw + '\n')
      const disk = createDiskFiles()
      let vanished = false
      await libraryAt(a, [old], confirmedDrive, {
        ...disk,
        async append(file, bytes, check) {
          const result = await disk.append(file, bytes, check)
          if (file === a.part(word.file) && Buffer.from(bytes).includes(word.raw)) {
            await truncate(file, 0)
            vanished = true
          }
          return result
        }
      }).pass(full)
      assert.ok(vanished, 'the append happened and the replacement disappeared before readback')
      assert.ok(a.headwords().includes('vanishing proof'))
      await unchanged(a.part(word.file), '')
      assert.equal(await bytesAt(control), null)
      await unchanged(source, raw)
    })
)

test(
  'LF1 evidence: a save superseded while take has its source open keeps the source',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const word = a.saveWord('changed during take')
      a.saveWord('stable control')
      await a.pass()
      const saves = (await a.content()).lines.filter(({ kind }) => kind === 'entry-save')
      const original = saves.find(({ data }) => data.entryId === word)!
      const stable = saves.find(({ id }) => id !== original.id)!
      const proofBytes = await readFile(a.part(original.file))
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const source = folderPath(old, 'settings/changing.jsonl')
      const control = folderPath(old, 'settings/control.jsonl')
      await put(source, original.raw + '\n')
      await put(control, stable.raw + '\n')
      const disk = createDiskFiles()
      let changed = false
      const pass = libraryAt(a, [old], confirmedDrive, {
        ...disk,
        take(file, may) {
          return disk.take(file, (bytes) => {
            if (file === source && !changed) {
              a.unsaveWord(word)
              changed = true
            }
            return may(bytes)
          })
        }
      })
      await pass.pass(full)
      assert.ok(changed, 'the real take opened the old log before the database changed')
      assert.ok(!a.headwords().includes('changed during take'))
      assert.equal(await bytesAt(control), null)
      await unchanged(a.part(original.file), proofBytes)
      await unchanged(source, original.raw + '\n')
      await pass.pass(full)
      assert.equal(await bytesAt(source), null, 'the newly published winner permits removal')
    })
)

async function junction(t: TestContext, target: string, alias: string) {
  try {
    await symlink(target, alias, 'junction')
    return true
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    t.skip('Windows denied the fixture junction')
    return false
  }
}

for (const authority of ['a confirmed drive', 'the release order'])
  test(
    'LF1 alias: the former root becomes a junction to the live library with ' + authority,
    windows,
    (t) =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const id = a.createNote('live', 'the only live note')
        a.saveWord('live log')
        await a.pass()
        const note = await a.currentFile(id)
        const log = (await a.content()).lines.find(({ kind }) => kind === 'entry-save')!
        const sound = mp3(14)
        const name = 'read-aloud/' + 'a'.repeat(64) + '.' + digestOfBytes(sound) + '.mp3'
        const part = Buffer.from('a late copy of a deleted dictionary part')
        const digest = digestOfBytes(part)
        const registered = a.dictionaries.register(a.deviceId, {
          title: 'already deleted',
          files: [{ role: 'mdx', digest, size: part.length, name: 'original.mdx' }]
        })
        assert.equal(registered.kind, 'registered')
        const dictionary = registered.record.id
        a.purgeDictionary(dictionary)
        await a.pass()
        const discarded = 'dictionaries/' + dictionary + '/' + digest + '.mdx'
        const old = path.join(world.directory, 'former')
        const parked = old + '-parked'
        const probe = old + '-probe'
        if (!(await junction(t, a.root, probe))) return
        await rmdir(probe)
        await marker(old, a.libraryId, 2)
        await put(a.part(name), sound)
        // A discard has no replacement, so the per-file identity gate alone
        // cannot detect that this supposed former file is actually live.
        await put(a.part(discarded), part)
        const paths = [note.file, log.file, name, discarded]
        const live = await Promise.all(paths.map((file) => bytesAt(a.part(file))))
        assert.ok(live.every((bytes) => bytes !== null))
        for (const [i, file] of paths.entries()) await put(folderPath(old, file), live[i]!)
        const independent = path.join(world.directory, 'independent former')
        await marker(independent, a.libraryId, 2)
        const control = folderPath(independent, name)
        await put(control, sound)
        const discardControl = folderPath(independent, discarded)
        await put(discardControl, part)
        const disk = createDiskFiles()
        let swapped = 0
        let isAlias = false
        const reset = async () => {
          if (!isAlias) return
          await rmdir(old)
          await rename(parked, old)
          isAlias = false
        }
        const pass = libraryAt(
          a,
          [old, independent],
          authority === 'a confirmed drive' ? confirmedDrive : null,
          {
            ...disk,
            async list(directory) {
              const entries = await disk.list(directory)
              // The scan has accepted the former root. Swap it only after its
              // files were examined. The former root's own name is the junction,
              // so lstat of the child "Lingo Craft" still sees a directory.
              if (directory === folderPath(independent) && !isAlias) {
                await rename(old, parked)
                await symlink(a.root, old, 'junction')
                isAlias = true
                swapped++
              }
              return entries
            }
          }
        )
        try {
          await pass.pass(full)
          if (authority === 'the release order') {
            await reset()
            await pass.pass(release)
          }
          assert.equal(swapped, authority === 'the release order' ? 2 : 1)
          for (const [i, file] of paths.entries()) await unchanged(a.part(file), live[i]!)
          assert.equal(await bytesAt(control), null, 'a genuinely separate source was removed')
          assert.equal(
            await bytesAt(discardControl),
            null,
            'a genuinely separate discard was removed'
          )
        } finally {
          await reset()
        }
      })
  )

test(
  'LF1 alias: a hard-linked file in a separate former tree stays on the same file number',
  windows,
  (t) =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const old = path.join(world.directory, 'former')
      await marker(old, a.libraryId, 2)
      const bytes = mp3(15)
      const name = 'read-aloud/' + 'b'.repeat(64) + '.' + digestOfBytes(bytes) + '.mp3'
      const target = a.part(name)
      const source = folderPath(old, name)
      await put(target, bytes)
      const independent = 'read-aloud/' + 'c'.repeat(64) + '.' + digestOfBytes(bytes) + '.mp3'
      await put(a.part(independent), bytes)
      await put(folderPath(old, independent), bytes)
      try {
        await link(target, source)
      } catch (error) {
        if (!['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        return t.skip('Windows denied the fixture hard link')
      }
      await libraryAt(a, [old], confirmedDrive).pass(full)
      assert.equal(await bytesAt(folderPath(old, independent)), null)
      await unchanged(source, bytes)
      await unchanged(target, bytes)
    })
)
