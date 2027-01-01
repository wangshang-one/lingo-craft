import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import disk, { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DatabaseClient } from '../src/main/database'
import { createFolderStore } from '../src/main/database/folder-store'
import { recordingStore, type Deletion } from '../src/main/database/recordings'
import { look, type System } from '../src/main/drive/look'
import { windowsDrive } from '../src/main/drive/windows'
import { createDiskFiles, createFolder, inspectVault } from '../src/main/folder'
import { scanLibrary } from '../src/main/modules/library/scanner'
import { createSpeechSpace } from '../src/main/speech/space-service'
import { fixtureLinks } from './fixtures/drive-listing'
import { TEST_DRIVE_NAME } from './fixtures/drive-cloud-root'
import { wav } from './folder-app-wav'
import { DAY, put, withWorld, type Computer } from './folder-support'

const audio = Buffer.from(wav())
const digest = createHash('sha256').update(audio).digest('hex')
const recording = { kind: 'no_speech', engine: 'fixture' } as const
const system: System = { drive: () => ({ name: 'Test drive' }), ask: () => 'confirmed' }

async function temporary(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-drive-entries-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
async function withListing(
  root: string,
  files: string[],
  native: boolean,
  run: () => Promise<void>
) {
  const restore = await fixtureLinks(root, files, native)
  try {
    await run()
  } finally {
    restore()
  }
}

function folderWithSpeech(computer: Computer) {
  return createFolder({
    files: createDiskFiles(),
    root: computer.root,
    speech: path.join(computer.directory, 'speech'),
    now: computer.now,
    store: createFolderStore(computer.engine, { newId: computer.world.newId, now: computer.now })
  })
}

function spaceOf(computer: Computer) {
  const recordings = recordingStore(computer.engine)
  const db = {
    status: { libraryId: computer.libraryId },
    call(command: string, input: unknown) {
      switch (command) {
        case 'recording.ids':
          return recordings.ids()
        case 'recording.get':
          return recordings.get((input as { id: string }).id)
        case 'recording.deletion':
          return recordings.deletion(input as Deletion)
        default:
          throw Error('Unexpected recording command: ' + command)
      }
    }
  } as unknown as DatabaseClient
  return createSpeechSpace({
    database: Promise.resolve(db),
    speech: () => path.join(computer.directory, 'speech'),
    root: async () => computer.root,
    mayWrite: async () => computer.root
  }).space
}

for (const native of [false, true]) {
  const mode = native ? 'real Windows placeholder' : 'observed Windows Dirent shape'
  const options = {
    skip: native && process.platform !== 'win32' && 'SKIP: requires Windows Cloud Files'
  }

  for (const which of ['marker', 'record', 'note text'] as const) {
    test('15: the folder pass reads a ' + which + ' shown as a link (' + mode + ')', options, () =>
      withWorld(async (world) => {
        const peer = await world.computer('peer')
        const word = '桜'
        const title = 'Remote note'
        peer.saveWord(word)
        const id = peer.createNote(title, 'The peer wrote this text')
        await peer.pass()
        const log = (await peer.content()).lines[0]!.file
        const text = (await peer.currentFile(id)).file
        const receiver = await world.join(peer, 'receiver')
        const file =
          which === 'marker'
            ? receiver.part('vault.json')
            : receiver.part(which === 'record' ? log : text)
        await withListing(receiver.root, [file], native, async () => {
          const result = await receiver.folder.pass({ full: true })
          assert.equal(result.state, 'ours', 'the cloud marker is a regular file')
          if (which !== 'note text')
            assert.deepEqual(receiver.headwords(), [word], 'the record is imported')
          if (which !== 'record')
            assert.deepEqual(receiver.texts(), ['The peer wrote this text'], 'the text is imported')
        })
      })
    )
  }

  for (const keptAlreadyExists of [false, true]) {
    test(
      '15: a remote keep record protects an expiring recording ' +
        (keptAlreadyExists ? 'with a kept copy' : 'with only a plain copy') +
        ' (' +
        mode +
        ')',
      options,
      () =>
        withWorld(async (world) => {
          const receiver = await world.computer('receiver')
          const id = receiver.speak('protected', recording)
          const control = receiver.speak('expires normally', recording)
          const base = folderWithSpeech(receiver)
          const protectedFile = receiver.part('recordings/' + id + '.wav')
          const controlFile = receiver.part('recordings/' + control + '.wav')
          await put(protectedFile, audio)
          await put(controlFile, audio)
          await base.pass()
          // Neither recording has a keep record during the first thirty observations.
          for (let day = 1; day < 30; day++) {
            world.tick(DAY)
            await base.pass()
          }
          assert.deepEqual(await readFile(protectedFile), audio)
          assert.deepEqual(await readFile(controlFile), audio)
          const peer = await world.join(receiver, 'peer')
          await peer.pass()
          const records = recordingStore(peer.engine)
          assert.equal(records.keep({ id, kept: true, change: null }).kind, 'saved')
          await peer.pass()
          const keep = (await peer.content()).lines.find(
            (line) => line.kind === 'recording-keep' && line.id === id
          )
          assert.ok(keep)
          const log = receiver.part(keep.file)
          const keptFile = receiver.part('recordings/kept/' + id + '.' + keep.change + '.wav')
          await put(log, keep.raw + '\n')
          if (keptAlreadyExists) await put(keptFile, audio)
          else await assert.rejects(readFile(keptFile), { code: 'ENOENT' })
          world.tick(DAY)
          await withListing(
            receiver.root,
            keptAlreadyExists ? [log, keptFile] : [log],
            native,
            async () => {
              await base.pass({ full: true })
            }
          )
          await assert.rejects(
            readFile(controlFile),
            { code: 'ENOENT' },
            'unprotected control reaches expiry'
          )
          if (keptAlreadyExists) assert.deepEqual(await readFile(keptFile), audio)
          else {
            const copies = await Promise.all(
              [protectedFile, keptFile].map((file) =>
                readFile(file).catch((error: NodeJS.ErrnoException) => {
                  if (error.code === 'ENOENT') return null
                  throw error
                })
              )
            )
            assert.ok(
              copies.some((bytes) => bytes?.equals(audio)),
              'the protected audio remains whole in the folder'
            )
          }
          assert.equal(recordingStore(receiver.engine).get(id)?.change, keep.change)
        })
    )
  }

  for (const operation of ['sizes', 'remove'] as const) {
    test(
      '15: recording space ' + operation + ' sees a kept file shown as a link (' + mode + ')',
      options,
      () =>
        withWorld(async (world) => {
          const computer = await world.computer('audio')
          const id = computer.speak('keep on the other computer', recording)
          const plain = computer.part('recordings/' + id + '.wav')
          const kept = computer.part('recordings/kept/' + id + '.' + randomUUID() + '.wav')
          const speech = computer.part(
            'read-aloud/' + 'a'.repeat(64) + '.' + 'b'.repeat(64) + '.mp3'
          )
          await put(plain, audio)
          await put(kept, audio)
          await put(speech, Buffer.from('MP3 fixture bytes'))
          await withListing(
            computer.root,
            operation === 'sizes' ? [plain, kept, speech] : [kept],
            native,
            async () => {
              const space = spaceOf(computer)
              if (operation === 'sizes') {
                const found = await space.list()
                assert.ok(found.ok)
                assert.deepEqual(found.value.recordings, { count: 1, bytes: audio.length })
                assert.deepEqual(found.value.kept, { count: 1, bytes: audio.length })
                assert.deepEqual(found.value.audio, { count: 1, bytes: 17 })
                assert.equal(found.value.files[0]?.bytes, audio.length)
              } else {
                // There is deliberately no keep wish in the database yet. The
                // physical kept copy alone must prevent the removal of the plain file.
                assert.deepEqual(await space.remove(id, { digest, change: null }), {
                  ok: false,
                  code: 'kept'
                })
                assert.deepEqual(await readFile(plain), audio)
                assert.deepEqual(await readFile(kept), audio)
              }
            }
          )
        })
    )
  }

  test(
    '15: the drive look asks about a finished file reported as a link (' + mode + ')',
    options,
    () =>
      temporary(async (root) => {
        const library = randomUUID()
        const marker = 'Lingo Craft/vault.json'
        const recording = 'Lingo Craft/recordings/' + randomUUID() + '.wav'
        await put(path.join(root, marker), JSON.stringify({ layout: 2, library }))
        await put(path.join(root, recording), audio)
        await withListing(
          root,
          [path.join(root, marker), path.join(root, recording)],
          native,
          async () => {
            const asked: string[] = []
            const observed = native ? windowsDrive() : system
            assert.ok(observed)
            const found = look(
              {
                ...observed,
                ask(file) {
                  asked.push(file)
                  return observed.ask(file)
                }
              },
              root,
              library
            )
            assert.ok(found && found !== 'again')
            assert.equal(found.name, native ? TEST_DRIVE_NAME : 'Test drive')
            assert.deepEqual(found.files, [])
            assert.deepEqual(
              asked.sort(),
              [marker, recording].map((file) => path.join(root, file)).sort()
            )
          }
        )
      })
  )

  test('15: the material scanner lists a user file shown as a link (' + mode + ')', options, () =>
    temporary(async (root) => {
      const name = 'Material.pdf'
      const file = path.join(root, 'Course', name)
      await put(file, 'fixture PDF bytes')
      await withListing(root, [file], native, async () => {
        const result = await scanLibrary(root)
        assert.deepEqual(
          result.files.map(({ relativePath, size }) => ({ relativePath, size })),
          [{ relativePath: 'Course/' + name, size: 17 }]
        )
      })
    })
  )
}

function canSkipLink(t: TestContext, error: unknown, kind: string) {
  if (
    process.platform !== 'win32' ||
    !/^(EPERM|EACCES)$/.test((error as NodeJS.ErrnoException).code ?? '')
  )
    throw error
  t.skip('Windows did not grant permission to create a real ' + kind)
}

test('15: a real junction is neither traversed by the scanner nor accepted in place of the program directory', (t) =>
  temporary(async (root) => {
    const ref = path.join(root, 'outside')
    const chosen = path.join(root, 'chosen')
    const library = randomUUID()
    await put(path.join(ref, 'external.pdf'), 'outside')
    await put(path.join(ref, 'vault.json'), JSON.stringify({ layout: 2, library }))
    await mkdir(chosen)
    try {
      await symlink(
        ref,
        path.join(chosen, 'Linked'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      await symlink(
        ref,
        path.join(chosen, 'Lingo Craft'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
    } catch (error) {
      return canSkipLink(t, error, 'junction')
    }
    assert.deepEqual((await scanLibrary(chosen)).files, [])
    assert.equal((await inspectVault(createDiskFiles(), chosen, library)).kind, 'unreadable')
    assert.equal(look(system, chosen, library), null)
  }))

test('15: a real file symlink is not material and is refused as a vault marker', async (t) =>
  temporary(async (root) => {
    const chosen = path.join(root, 'chosen')
    const target = path.join(root, 'target')
    const library = randomUUID()
    await put(target, JSON.stringify({ layout: 2, library }))
    await mkdir(path.join(chosen, 'Lingo Craft'), { recursive: true })
    try {
      await symlink(target, path.join(chosen, 'Linked.pdf'), 'file')
      await symlink(target, path.join(chosen, 'Lingo Craft', 'vault.json'), 'file')
    } catch (error) {
      return canSkipLink(t, error, 'file symlink')
    }
    assert.deepEqual((await scanLibrary(chosen)).files, [])
    assert.equal((await inspectVault(createDiskFiles(), chosen, library)).kind, 'unreadable')
    assert.equal(look(system, chosen, library), null)
  }))

for (const code of ['ENOENT', 'EACCES'] as const) {
  test(
    '15: entryOf and entryOfSync preserve ' + code + ' while resolving a listed link',
    async () => {
      const { entryOf, entryOfSync } = await import('../src/main/cloud-entry')
      await temporary(async (root) => {
        const file = path.join(root, 'shown-as-link')
        await writeFile(file, 'real bytes')
        await withListing(root, [file], false, async () => {
          const entry = fs.readdirSync(root, { withFileTypes: true })[0]!
          assert.ok(entry.isSymbolicLink())
          if (code === 'ENOENT') await rm(file)
          const sync = fs.lstatSync
          const async = disk.lstat
          const failure = () => {
            throw Object.assign(Error('fixture access refused'), { code })
          }
          if (code === 'EACCES') {
            fs.lstatSync = failure
            disk.lstat = async () => failure()
            syncBuiltinESMExports()
          }
          try {
            await assert.rejects(entryOf(root, entry), { code })
            assert.throws(() => entryOfSync(root, entry), { code })
          } finally {
            fs.lstatSync = sync
            disk.lstat = async
            syncBuiltinESMExports()
          }
        })
      })
    }
  )

  test('15: the whole drive look cannot confirm after lstat returns ' + code, () =>
    temporary(async (root) => {
      const library = randomUUID()
      const marker = path.join(root, 'Lingo Craft', 'vault.json')
      const file = path.join(root, 'Lingo Craft', 'recordings', randomUUID() + '.wav')
      await put(marker, JSON.stringify({ layout: 2, library }))
      await put(file, audio)
      await withListing(root, [file], false, async () => {
        const real = fs.lstatSync
        fs.lstatSync = ((...args: Parameters<typeof real>) => {
          if (args[0] === file)
            throw Object.assign(Error('entry disappeared or is unreadable'), { code })
          return real(...args)
        }) as typeof real
        syncBuiltinESMExports()
        try {
          assert.equal(look(system, root, library), code === 'ENOENT' ? 'again' : null)
        } finally {
          fs.lstatSync = real
          syncBuiltinESMExports()
        }
      })
    })
  )
}

test('15: a failed lstat makes each disk enumeration unreadable instead of silently excluding the file', () =>
  temporary(async (root) => {
    const first = path.join(root, 'visible.jsonl')
    const refused = path.join(root, 'refused.jsonl')
    await writeFile(first, 'visible')
    await writeFile(refused, 'not readable')
    await withListing(root, [refused], false, async () => {
      const real = disk.lstat
      disk.lstat = ((...args: Parameters<typeof real>) => {
        if (args[0] === refused)
          return Promise.reject(Object.assign(Error('fixture access refused'), { code: 'EACCES' }))
        return real(...args)
      }) as typeof real
      syncBuiltinESMExports()
      try {
        const files = createDiskFiles()
        await assert.rejects(files.list(root), { code: 'EACCES' })
        await assert.rejects(files.names(root), { code: 'EACCES' })
      } finally {
        disk.lstat = real
        syncBuiltinESMExports()
      }
    })
  }))
