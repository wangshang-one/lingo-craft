import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { promisify } from 'node:util'
import {
  assertBytes,
  assertFileBytes,
  latest,
  put,
  withDiskFaults,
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
import type { StopPoint, StopWork } from './library-stop-worker'
import { mp3 } from './read-aloud-fixture'

const writing = [
  'temporary-written',
  'flushed',
  'renamed',
  'destination-flushed',
  'verified'
] as const
const stops: readonly StopPoint[] = [
  ...(['note', 'content'] as const).flatMap((kind) => writing.map((step) => ({ kind, step }))),
  ...(['appended', 'append-flushed', 'verified'] as const).map((step) => ({
    kind: 'log' as const,
    step
  })),
  { kind: 'marker copy', step: 'publication' },
  ...(
    [
      'temporary-written',
      'flushed',
      'publication',
      'destination-flushed',
      'verified',
      'partial copy'
    ] as const
  ).map((step) => ({ kind: 'content' as const, step, noLinks: true as const })),
  { kind: 'source', step: 'before take' },
  { kind: 'source', step: 'taken' },
  { kind: 'second source', step: 'taken' }
]
const childProcess = promisify(execFile)

async function stopWorker(directory: string, work: StopWork) {
  const request = path.join(directory, 'work.json')
  await put(request, JSON.stringify(work))
  const child = await childProcess(
    process.execPath,
    [
      '--require',
      require.resolve('tsx/cjs'),
      path.join(__dirname, 'library-stop-worker.ts'),
      request
    ],
    { timeout: 30_000, encoding: 'utf8', windowsHide: true }
  ).then(
    (result) => ({ ...result, code: 0 }),
    (error) => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) })
  )
  assert.equal(child.code, 73, child.stderr)
  const reached = JSON.parse(child.stdout) as { step: string; file: string; taken: string[] }
  assert.equal(reached.step, work.stop.step)
  return reached
}

describe(
  'F6: stop on the current layout during publication and former-place release',
  { concurrency: 4 },
  () => {
    for (const stop of stops) {
      const databases =
        stop.kind === 'content' || stop.kind === 'source' || stop.kind === 'second source'
          ? (['same', 'restored', 'none'] as const)
          : (['same', 'restored'] as const)
      for (const database of databases) {
        test(
          stop.kind + '/' + stop.step + (stop.noLinks ? ' without links' : '') + ' / ' + database,
          {
            skip:
              (stop.kind === 'source' || stop.kind === 'second source') &&
              process.platform !== 'win32'
          },
          () =>
            withWorld(async (world) => {
              const a = await world.computer('A')
              const library = a.libraryId
              const old = path.join(world.directory, 'former')
              await marker(old, library, 2)
              const files = [mp3(1), mp3(2)].map((bytes, index) => ({
                bytes,
                name:
                  'read-aloud/' + String(index + 1).repeat(64) + '.' + digestOfBytes(bytes) + '.mp3'
              }))
              for (const { name, bytes } of files) await put(folderPath(old, name), bytes)
              const note = a.createNote('kept note', 'locally saved before the stop')
              a.setLimit(13)
              const backup =
                database === 'restored'
                  ? await a.engine.backup(path.join(a.directory, 'backup'), 1)
                  : undefined
              const work: StopWork = {
                directory: a.directory,
                root: a.root,
                library,
                device: a.deviceId,
                stop,
                note,
                former: old,
                content: a.part(files[0].name),
                sources: files.map(({ name }) => folderPath(old, name))
              }
              a.close()
              const reached = await stopWorker(world.directory, work)
              if (stop.step === 'partial copy')
                assert.equal(
                  (await bytesAt(reached.file))?.length,
                  Math.floor(files[0].bytes.length / 2)
                )
              if (stop.kind === 'second source')
                assert.deepEqual([...reached.taken].sort(), [...work.sources].sort())
              for (const { name, bytes } of files) {
                const final = await bytesAt(a.part(name))
                if (final) assertBytes(final, bytes, 'a published name must be whole')
                else await assertFileBytes(folderPath(old, name), bytes)
              }
              if (database !== 'same') {
                for (const end of ['', '-wal', '-shm'])
                  await rm(a.databaseFile + end, { force: true })
                if (backup) await copyFile(backup, a.databaseFile)
              }
              await a.open(undefined, library)
              const pass = libraryAt(a, [old], confirmedDrive)
              await withDiskFaults({ noLinks: stop.noLinks }, async () => {
                for (let step = 0; step < 4; step++)
                  assert.equal((await pass.pass({ full: true })).state, 'ours')
              })
              for (const { name, bytes } of files) await assertFileBytes(a.part(name), bytes)
              if (database !== 'none') {
                assert.ok(a.texts().includes('locally saved before the stop'))
                assert.equal(a.limit(), 13)
              }
            })
        )
      }
    }
  }
)

for (const kind of ['note source', 'log source'] as const) {
  test(
    'F6: stop just after removing the former ' + kind,
    { skip: process.platform !== 'win32' },
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const library = a.libraryId
        const old = path.join(world.directory, 'former')
        await marker(old, library, 2)
        const text = 'text accounted for before taking the former file'
        const word = '桜'
        const note = a.createNote('kept', text)
        const entry = a.saveWord(word)
        await a.pass({ full: true })
        const log = latest((await a.content()).lines, 'language-entry', entry)
        assert.ok(log)
        const relative = kind === 'note source' ? (await a.currentFile(note)).file : log.file
        const content = a.part(relative)
        const original = await bytesAt(content)
        assert.ok(original?.length)
        const source = folderPath(old, relative)
        await put(source, original)
        a.close()
        const reached = await stopWorker(world.directory, {
          directory: a.directory,
          root: a.root,
          library,
          device: a.deviceId,
          stop: { kind, step: 'taken' },
          note,
          former: old,
          content,
          sources: [source]
        })
        assert.equal(reached.file, source)
        assert.deepEqual(reached.taken, [source])
        await assertFileBytes(source, null)
        await assertFileBytes(content, original)
        for (const suffix of ['', '-wal', '-shm'])
          await rm(a.databaseFile + suffix, { force: true })
        await a.open(undefined, library)
        assert.deepEqual(a.texts(), [])
        const resumed = libraryAt(a, [old], confirmedDrive)
        assert.equal((await resumed.pass({ full: true })).state, 'ours')
        assert.deepEqual(a.texts(), [text])
        assert.deepEqual(a.headwords(), [word])
        await assertFileBytes(source, null)
        await assertFileBytes(content, original)
      })
  )
}
