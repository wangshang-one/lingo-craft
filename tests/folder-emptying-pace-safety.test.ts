import assert from 'node:assert/strict'
import { existsSync, renameSync, unlinkSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, utimes } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createFolderStore } from '../src/main/database/folder-store'
import { createDiskFiles, createFolder } from '../src/main/folder'
import { fileVersion } from '../src/main/folder/disk'
import { counts, emptyingFixture, order, sound, windows } from './folder-emptying-pace-support'
import { put, withWorld } from './folder-support'
import { bytesAt, folderPath, marker, unchanged } from './library-support'
import { watchPathAccess } from './path-access-probe'

for (const arrival of ['new', 'new version'] as const)
  test(`O1 an order in the pause removes counted files and leaves a ${arrival} file`, windows, () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 20)
      await put(audio.target, audio.bytes)
      if (arrival === 'new version') await put(audio.source, audio.bytes)
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      const before = arrival === 'new' ? 1 : 2
      assert.deepEqual(counts(await folder.pass(), fixture.old), [before, before, 0])
      if (arrival === 'new') await put(audio.source, audio.bytes)
      else {
        const past = new Date('2027-01-01T00:00:00Z')
        await utimes(audio.source, past, past)
      }
      const report = await folder.pass(order)
      assert.equal(
        await bytesAt(fixture.source),
        null,
        'the order bypassed the pause for a counted file'
      )
      await unchanged(audio.source, audio.bytes)
      assert.deepEqual(
        counts(report, fixture.old),
        [1, 1, 0],
        'the order counted the new version anew'
      )
      await folder.pass(order)
      assert.equal(await bytesAt(audio.source), null)
    })
  )

test('O2 an order as the first pass after a restart has no counted files', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    assert.deepEqual(counts(await createFolder(fixture.options).pass(), fixture.old), [1, 1, 0])
    await fixture.computer.restart()
    const fresh = createFolder({
      ...fixture.options,
      store: createFolderStore(fixture.computer.engine, {
        newId: world.newId,
        now: fixture.computer.now
      })
    })
    assert.deepEqual(counts(await fresh.pass(order), fixture.old), [1, 1, 0])
    await unchanged(fixture.source, fixture.bytes)
    await fresh.pass(order)
    assert.equal(await bytesAt(fixture.source), null)
  })
)

test(
  'O3 an observed disappearance drops the token even when the very same file returns',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 21)
      await put(audio.target, audio.bytes)
      await put(audio.source, audio.bytes)
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      assert.deepEqual(counts(await folder.pass(), fixture.old), [2, 2, 0])
      const directory = path.dirname(audio.source)
      const aside = path.join(world.directory, 'Offline audio')
      const version = fileVersion(await lstat(audio.source, { bigint: true }))
      // Rename the parent, so the file keeps its own identity and timestamps.
      await rename(directory, aside)
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 0])
      await rename(aside, directory)
      assert.equal(fileVersion(await lstat(audio.source, { bigint: true })), version)
      const back = await folder.pass()
      assert.deepEqual(
        counts(back, fixture.old),
        [2, 1, 0],
        'rediscovery does not resurrect a token'
      )
      await folder.pass(order)
      assert.equal(await bytesAt(fixture.source), null)
      await unchanged(audio.source, audio.bytes)
      await folder.pass(order)
      assert.equal(await bytesAt(audio.source), null)
    })
)

test(
  'O4 a file returned after removal needs another word and the count survives a short pass',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      fixture.control.answer = 'confirmed'
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      await folder.pass()
      assert.equal(await bytesAt(fixture.source), null)
      await put(fixture.source, fixture.bytes, new Date('2027-01-01T00:00:00Z'))
      fixture.clear()
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 0, 0])
      assert.deepEqual(fixture.calls.asked, [], 'the returned file has not yet been compared')
      fixture.clock.time = 1_110
      // Give this working through a nonzero cost at its drive boundary.
      fixture.control.asked = () => {
        fixture.clock.time += 10
        fixture.control.asked = () => {}
      }
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 1])
      fixture.clear()
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 1])
      assert.deepEqual(fixture.calls.asked, [])
      await unchanged(fixture.source, fixture.bytes)
      await folder.pass(order)
      assert.equal(await bytesAt(fixture.source), null)
    })
)

test(
  'O5 a partial listing forgets the entire place and preserves the other place’s order',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const other = path.join(world.directory, 'Second former')
      await marker(other, fixture.computer.libraryId, 2)
      const second = folderPath(other, path.relative(folderPath(fixture.old), fixture.source))
      await put(second, fixture.bytes)
      // Make a second directory unreadable while the first journal can still be listed.
      const unreadable = folderPath(fixture.old, 'read-aloud')
      await mkdir(unreadable)
      fixture.clock.settleCost = 10
      const folder = createFolder({ ...fixture.options, former: [fixture.old, other] })
      const before = await folder.pass()
      assert.deepEqual(counts(before, fixture.old), [1, 1, 0])
      assert.deepEqual(counts(before, other), [1, 1, 0])
      // A directory listing can fail on a drive while the visible sibling stays accessible.
      await mkdir(unreadable, { recursive: true })
      fixture.control.list = async (directory) => {
        if (directory === unreadable) throw Object.assign(Error('Cannot list'), { code: 'EACCES' })
        return fixture.disk.list(directory)
      }
      const partial = await folder.pass()
      assert.deepEqual(counts(partial, fixture.old), [1, 0, 0])
      assert.deepEqual(counts(partial, other), [1, 1, 0])
      fixture.control.list = fixture.disk.list
      const released = await folder.pass(order)
      await unchanged(fixture.source, fixture.bytes)
      assert.equal(await bytesAt(second), null, 'the second place still has a counted version')
      assert.deepEqual(counts(released, fixture.old), [1, 1, 0])
      await folder.pass(order)
      assert.equal(await bytesAt(fixture.source), null)
    })
)

test('O6 a proof changed by a save in the pause needs a fresh order', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const folder = createFolder(fixture.options)
    fixture.clock.settleCost = 10
    assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 0])

    const saved = fixture.computer.saveWord('追記')
    await folder.pass()
    assert.ok(
      (await fixture.computer.content()).lines.some(
        ({ id, file }) => id === saved && fixture.computer.part(file) === fixture.target
      ),
      'the ordinary save appended to this proof log'
    )
    await unchanged(fixture.source, fixture.bytes)

    const recounted = await folder.pass(order)
    await unchanged(fixture.source, fixture.bytes)
    assert.deepEqual(counts(recounted, fixture.old), [1, 1, 0])
    await folder.pass(order)
    assert.equal(await bytesAt(fixture.source), null)
  })
)

for (const place of ['library', 'former'] as const)
  test(`G1 exchanging the ${place} before publication keeps the file at its source`, () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 22)
      await put(audio.source, audio.bytes)
      const root = place === 'library' ? fixture.computer.root : fixture.old
      const incoming = path.join(world.directory, 'Incoming')
      const retired = path.join(world.directory, 'Retired')
      await marker(incoming, world.newId(), 2)
      let exchanged = false
      const browse = fixture.options.files
      const folder = createFolder({
        ...fixture.options,
        files: {
          ...browse,
          async carryNew(file, source, expected, permit) {
            assert.equal(file, audio.target)
            if (place === 'former')
              await rename(path.dirname(source), folderPath(incoming, 'read-aloud'))
            await rename(folderPath(root), retired)
            await rename(folderPath(incoming), folderPath(root))
            exchanged = true
            await fixture.disk.carryNew!(file, source, expected, permit)
          }
        }
      })
      await folder.pass()
      assert.equal(exchanged, true, 'the place changed after the decision to try publication')
      assert.equal(existsSync(audio.target), false, 'the exchanged place received no audio')
      await unchanged(audio.source, audio.bytes)
    }))

for (const place of ['library', 'former'] as const)
  for (const effect of ['append', 'remove'] as const)
    test(`G2 exchanging the ${place} for another library prevents ${effect}`, windows, () =>
      withWorld(async (world) => {
        const fixture = await emptyingFixture(world)
        const incoming = path.join(world.directory, 'Incoming')
        const retired = path.join(world.directory, 'Retired')
        await marker(incoming, world.newId(), 2)
        const root = place === 'library' ? fixture.computer.root : fixture.old
        const journal = place === 'library' ? fixture.target : fixture.source
        const relative = path.relative(folderPath(root), journal)
        const sameFile = folderPath(incoming, relative)
        await mkdir(path.dirname(path.dirname(sameFile)), { recursive: true })
        const version = fileVersion(await lstat(journal, { bigint: true }))
        let exchanged = false
        let notices = 0
        let takes = 0
        fixture.control.answer = effect === 'append' ? 'unconfirmed' : 'confirmed'
        const exchange = () => {
          // Move the journal's parent with it. Its file version stays the same.
          renameSync(path.dirname(journal), path.dirname(sameFile))
          renameSync(folderPath(root), retired)
          renameSync(folderPath(incoming), folderPath(root))
          exchanged = true
        }
        fixture.control.asked = (file) => {
          if (place === 'former' && file === fixture.target && !exchanged) exchange()
        }
        const folder = createFolder({
          ...fixture.options,
          files: {
            ...fixture.options.files,
            async read(file) {
              const bytes = await fixture.options.files.read(file)
              // Windows prevents renaming the live place while the proof is held.
              // Exchange it after reading the proof bytes, before acquiring the handle.
              if (place === 'library' && file === journal && fixture.calls.drive && !exchanged)
                exchange()
              return bytes
            },
            async appended(file) {
              if (file === fixture.target) notices++
            },
            take(file, permit) {
              if (file === fixture.source) takes++
              return fixture.disk.take(file, permit)
            }
          }
        })
        await folder.pass()
        assert.ok(exchanged)
        await unchanged(fixture.source, fixture.bytes)
        assert.equal(fileVersion(await lstat(journal, { bigint: true })), version)
        await unchanged(fixture.target, fixture.bytes)
        assert.deepEqual([notices, takes], [0, 0])
      })
    )

test('G3 the removal guard checks the place again with the source handle open', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const replacement = path.join(world.directory, 'Foreign')
    const oldMarker = folderPath(fixture.old, 'vault.json')
    await marker(replacement, world.newId(), 2)
    fixture.control.answer = 'confirmed'
    let guarded = false
    const folder = createFolder({
      ...fixture.options,
      files: {
        ...fixture.options.files,
        take(file, permit) {
          return fixture.disk.take(file, (bytes) => {
            if (file === fixture.source && !guarded) {
              renameSync(folderPath(replacement, 'vault.json'), oldMarker)
              guarded = true
            }
            return permit(bytes)
          })
        }
      }
    })
    await folder.pass()
    assert.ok(guarded)
    await unchanged(fixture.source, fixture.bytes)
    await unchanged(fixture.target, fixture.bytes)
    await rm(oldMarker)
    await marker(fixture.old, fixture.computer.libraryId, 2)
    await folder.pass(order)
    assert.equal(
      await bytesAt(fixture.source),
      null,
      'without the race the drive and proof suffice'
    )
  })
)

test('G4 a stopped pass does not tell the drive of a compared log', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    let active = true
    let answering = false
    let notices = 0
    fixture.control.answer = 'unconfirmed'
    fixture.control.asked = (file) => {
      if (file !== fixture.target) return
      answering = true
      active = false
    }
    const folder = createFolder({
      ...fixture.options,
      active: () => active,
      files: {
        ...fixture.options.files,
        async appended(file) {
          if (file === fixture.target) notices++
        }
      }
    })
    await folder.pass()
    assert.ok(answering)
    assert.equal(notices, 0)
    await unchanged(fixture.source, fixture.bytes)
  })
)

test('G5 a log changed after the drive answered is not reported to it', windows, () =>
  withWorld(async (world) => {
    const fixture = await emptyingFixture(world)
    const incoming = path.join(world.directory, 'Changed proof')
    const replacement = Buffer.concat([fixture.bytes, Buffer.from('\n')])
    await put(incoming, replacement)
    fixture.control.answer = 'unconfirmed'
    let answered = false
    let changed = false
    let notices = 0
    fixture.control.asked = (file) => {
      if (file === fixture.target) answered = true
    }
    const stop = watchPathAccess((operation, file) => {
      if (answered && !changed && file === fixture.target && /^lstat/.test(operation)) {
        // The first lookup after the answer can see the replacement once the hold ends.
        renameSync(incoming, file)
        changed = true
      }
    })
    try {
      const folder = createFolder({
        ...fixture.options,
        files: {
          ...fixture.options.files,
          async appended(file) {
            if (file === fixture.target) notices++
          }
        }
      })
      await folder.pass()
      assert.ok(answered)
      assert.equal(notices, 0)
      assert.ok(changed, 'the proof changed after the answer')
    } finally {
      stop()
    }
    await unchanged(fixture.source, fixture.bytes)
    await unchanged(fixture.target, replacement)
  })
)

test('V1 the disk listing reports the file version and an empty directory version', () =>
  withWorld(async (world) => {
    const disk = createDiskFiles()
    const file = path.join(world.directory, 'file')
    const directory = path.join(world.directory, 'folder')
    await put(file, 'versioned bytes')
    await mkdir(directory)
    const entries = await disk.list(world.directory)
    assert.ok(entries)
    const versionOf = (name: string) => {
      const entry = entries.find((item) => item.name === name)
      assert.ok(entry)
      return 'version' in entry ? entry.version : undefined
    }
    assert.deepEqual(
      [versionOf('file'), versionOf('folder')],
      [fileVersion(await lstat(file, { bigint: true })), '']
    )
  }))

test('V2 a file lost between readdir and stat has an empty version', () =>
  withWorld(async (world) => {
    const disk = createDiskFiles()
    const file = path.join(world.directory, 'vanishing file')
    await put(file, 'versioned bytes')
    let vanished = false
    // The name has been listed. The real stat will now get ENOENT.
    const stop = watchPathAccess((operation, at) => {
      if (!vanished && at === file && /^lstat/.test(operation)) {
        unlinkSync(file)
        vanished = true
      }
    })
    try {
      const entries = await disk.list(world.directory)
      assert.ok(vanished)
      const entry = entries?.find(({ name }) => name === path.basename(file))
      assert.ok(entry)
      assert.equal(entry.size, -1)
      assert.equal('version' in entry ? entry.version : undefined, '')
    } finally {
      stop()
    }
  }))

for (const fault of ['vanishing entry', 'changed marker'] as const)
  test(`O7 a ${fault} invalidates every order in that former place`, windows, () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const audio = sound(fixture.old, fixture.computer.root, 24)
      const formerBase = folderPath(fixture.old)
      const foreign = path.join(world.directory, 'Foreign')
      await marker(foreign, world.newId(), 2)
      await put(audio.source, audio.bytes)
      await put(audio.target, audio.bytes)
      fixture.clock.settleCost = 10
      const folder = createFolder(fixture.options)
      assert.deepEqual(counts(await folder.pass(), fixture.old), [2, 2, 0])
      let interrupted = false
      const stop = watchPathAccess((operation, file) => {
        if (
          fault === 'vanishing entry' &&
          !interrupted &&
          file === audio.source &&
          /^lstat/.test(operation)
        ) {
          unlinkSync(file)
          interrupted = true
        }
      })
      try {
        if (fault === 'changed marker')
          fixture.control.list = async (directory) => {
            const entries = await fixture.disk.list(directory)
            if (directory === formerBase && entries) {
              // Visit the intact audio before the journal directory detects the different marker.
              return [...entries].sort(
                (a, b) => Number(b.name === 'read-aloud') - Number(a.name === 'read-aloud')
              )
            }
            if (directory === path.dirname(audio.source) && !interrupted) {
              renameSync(folderPath(foreign, 'vault.json'), folderPath(fixture.old, 'vault.json'))
              interrupted = true
            }
            return entries
          }
        const partial = await folder.pass()
        assert.ok(interrupted)
        assert.deepEqual(counts(partial, fixture.old), [1, 0, 0])
        const inaccessible =
          fault === 'vanishing entry' ? audio.source : folderPath(fixture.old, 'learning')
        assert.ok(
          partial.skipped.some(({ file, reason }) => file === inaccessible && reason === 'unopened')
        )
      } finally {
        stop()
        fixture.control.list = fixture.disk.list
      }
      if (fault === 'changed marker') await marker(fixture.old, fixture.computer.libraryId, 2)
      const stillPresent = fault === 'vanishing entry' ? fixture.source : audio.source
      const expected = fault === 'vanishing entry' ? fixture.bytes : audio.bytes
      await folder.pass(order)
      await unchanged(stillPresent, expected)
      await folder.pass(order)
      assert.equal(await bytesAt(stillPresent), null)
    })
  )

test(
  'O8 removal spends the order even when later work breaks off and the same file returns',
  windows,
  () =>
    withWorld(async (world) => {
      const fixture = await emptyingFixture(world)
      const journalDirectory = path.dirname(fixture.source)
      const aside = path.join(world.directory, 'Removed journal directory')
      const originalVersion = fileVersion(await lstat(fixture.source, { bigint: true }))
      let removed = false
      let breakOff = false
      const folder = createFolder({
        ...fixture.options,
        active() {
          if (breakOff) throw Error('Later work broke off')
          return true
        },
        files: {
          ...fixture.options.files,
          async take(file, permit) {
            if (file !== fixture.source || removed) return fixture.disk.take(file, permit)
            assert.ok(permit(await readFile(file)))
            // Simulate a drive putting back the original file with the same version.
            // Moving the parent removes the source name while retaining its file metadata.
            await rename(journalDirectory, aside)
            removed = true
            fixture.clock.time += 10
            breakOff = true
            return 'removed'
          }
        }
      })
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 1, 0])
      await assert.rejects(folder.pass(order), /Later work broke off/)
      assert.ok(removed)
      assert.equal(await bytesAt(fixture.source), null)
      breakOff = false

      await rename(aside, journalDirectory)
      assert.equal(fileVersion(await lstat(fixture.source, { bigint: true })), originalVersion)
      assert.deepEqual(counts(await folder.pass(), fixture.old), [1, 0, 0])
      assert.deepEqual(counts(await folder.pass(order), fixture.old), [1, 1, 1])
      await unchanged(fixture.source, fixture.bytes)
      await folder.pass(order)
      assert.equal(await bytesAt(fixture.source), null)
    })
)

test('V3 disk listing preserves the fractional modified time from lstat', () =>
  withWorld(async (world) => {
    const file = path.join(world.directory, 'fractional mtime')
    await put(file, 'bytes')
    await utimes(file, 1_800_000_000, 1_800_000_000.123456)
    const expected = (await lstat(file)).mtimeMs
    assert.notEqual(expected, Math.trunc(expected), 'the fixture has a fractional mtime')
    const entries = await createDiskFiles().list(world.directory)
    assert.equal(entries?.find(({ name }) => name === path.basename(file))?.modified, expected)
  }))
