import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  readFileSync,
  renameSync,
  statSync,
  truncateSync,
  appendFileSync,
  writeFileSync
} from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { startDatabase } from '../src/main/database'
import { createDiskFiles, type DiskStep } from '../src/main/folder/disk'
import * as windows from '../src/main/drive/windows'
import { registerTestDrive } from './fixtures/drive-cloud-root'
import { readPart } from './folder-support'

type Drive = Awaited<ReturnType<typeof registerTestDrive>>
const onWindows = { skip: process.platform !== 'win32' && 'SKIP: requires Windows Cloud Files' }
const more = Buffer.from('second line\n')
const first = Buffer.from('first line\n')
const bytesOnDisk = () => Buffer.concat([first, more])
const snapshot = (file: string) => {
  const { size, mtimeNs } = statSync(file, { bigint: true })
  return { size, mtimeNs, bytes: readFileSync(file) }
}

async function withRoot(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-drive-append-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
async function withCloud(root: string, run: (drive: Drive) => Promise<void>) {
  const drive = await registerTestDrive(root)
  try {
    await run(drive)
  } finally {
    drive.dispose()
  }
}

test('7: append waits for the notification for the inode it flushed before verification', async () => {
  await withRoot(async (root) => {
    const log = path.join(root, 'journal.jsonl')
    writeFileSync(log, first)
    const identity = statSync(log, { bigint: true }).ino
    const steps: string[] = []
    const disk = createDiskFiles(
      (step) => {
        steps.push(step)
      },
      async (file: string, id: bigint) => {
        assert.equal(file, log)
        assert.equal(id, identity)
        assert.deepEqual(readFileSync(file), bytesOnDisk())
        await new Promise<void>((resolve) => setImmediate(resolve))
        steps.push('notified')
      }
    )
    await disk.append(log, more, () => true)
    assert.deepEqual(steps, ['appended', 'append-flushed', 'notified', 'verified'])
  })
})

test(
  '7: Windows refusing to clear the mark leaves the flushed append valid and unconfirmed',
  onWindows,
  async () => {
    assert.equal(typeof windows.markChanged, 'function', 'needs markChanged')
    await withRoot((root) =>
      withCloud(root, async (drive) => {
        const koffi = await import('koffi')
        let denied = 0
        const refuse = () => {
          denied++
          return 0x80070005 | 0
        }
        const refused = Object.assign(refuse, {
          async(...args: unknown[]) {
            const callback = args.at(-1) as (error: null, value: number) => void
            callback(null, refuse())
          }
        })
        const load: typeof koffi.load = (...args: Parameters<typeof koffi.load>) => {
          const library = koffi.load(...args)
          return new Proxy(library, {
            get(target, property, receiver) {
              if (property !== 'func') return Reflect.get(target, property, receiver)
              return (...signature: unknown[]) =>
                signature.some(
                  (part) => typeof part === 'string' && part.includes('CfSetInSyncState')
                )
                  ? refused
                  : Reflect.apply(target.func, target, signature)
            }
          })
        }
        const log = path.join(root, 'journal.jsonl')
        writeFileSync(log, first)
        drive.mark(log)
        const disk = createDiskFiles(
          undefined,
          windows.markChanged(() => ({ load }))
        )
        assert.equal(await disk.append(log, more, () => true), bytesOnDisk().length)
        assert.equal(denied, 1)
        assert.deepEqual(readFileSync(log), bytesOnDisk())
        assert.ok(drive.state(log).modified > 0n)
        assert.equal(windows.windowsDrive()!.ask(log), 'unconfirmed')
      })
    )
  }
)

test(
  '7: the disk adapter clears the mark after a flushed append, preserving its bytes and time',
  onWindows,
  async () => {
    assert.equal(typeof windows.markChanged, 'function', 'needs markChanged')
    await withRoot((root) =>
      withCloud(root, async (drive) => {
        const log = path.join(root, '2026-12.jsonl')
        writeFileSync(log, first)
        drive.mark(log)
        let flushed: ReturnType<typeof snapshot> | undefined
        const disk = createDiskFiles((step) => {
          if (step === 'append-flushed') flushed = snapshot(log)
        }, windows.markChanged())
        assert.equal(await disk.append(log, more, () => true), bytesOnDisk().length)
        assert.ok(flushed)
        assert.deepEqual(flushed.bytes, bytesOnDisk())
        assert.deepEqual(snapshot(log), flushed)
        drive.rawMark(log, false)
        assert.equal(windows.windowsDrive()!.ask(log), 'unconfirmed')
        drive.confirm(log)
        assert.equal(windows.windowsDrive()!.ask(log), 'confirmed')
        assert.deepEqual(snapshot(log), flushed)
      })
    )
  }
)

for (const change of ['cut', 'lengthened', 'replaced'] as const) {
  test(
    '7: telling Windows changes no bytes after the flushed log is ' + change,
    onWindows,
    async () => {
      assert.equal(typeof windows.markChanged, 'function', 'needs markChanged')
      await withRoot((root) =>
        withCloud(root, async (drive) => {
          const file = path.join(root, 'journal.jsonl')
          const replacement = path.join(root, 'another.jsonl')
          const old = path.join(root, 'moved.jsonl')
          writeFileSync(file, first)
          drive.mark(file)
          if (change === 'replaced') {
            writeFileSync(replacement, 'another file\n')
            drive.mark(replacement)
          }
          let afterChange: ReturnType<typeof snapshot> | undefined
          let moved: ReturnType<typeof snapshot> | undefined
          let replacementMark: ReturnType<typeof drive.state> | undefined
          const step = (at: DiskStep) => {
            if (at !== 'append-flushed') return
            if (change === 'cut') truncateSync(file, first.length)
            if (change === 'lengthened') appendFileSync(file, 'from the drive\n')
            if (change === 'replaced') {
              renameSync(file, old)
              renameSync(replacement, file)
              moved = snapshot(old)
              // Windows can clear the sync mark on rename. Restore a dirty mark
              // at the final path so the file identity is what prevents clearing it.
              drive.confirm(file)
              appendFileSync(file, 'x\n')
              replacementMark = drive.state(file)
              assert.equal(replacementMark.inSync, true)
              assert.ok(replacementMark.modified > 0n)
            }
            afterChange = snapshot(file)
          }
          const told = windows.markChanged()
          let observed: { file: string; identity: bigint } | undefined
          const disk = createDiskFiles(step, async (named: string, identity: bigint) => {
            observed = { file: named, identity }
            await told(named, identity)
          })
          const original = statSync(file, { bigint: true }).ino
          await assert.rejects(
            disk.append(file, more, () => true),
            /Short read|Destination changed/
          )
          assert.deepEqual(observed, { file, identity: original })
          assert.ok(afterChange)
          assert.deepEqual(snapshot(file), afterChange)
          if (change === 'replaced') {
            assert.deepEqual(
              drive.state(file),
              replacementMark,
              'the replacement keeps its own mark'
            )
            assert.deepEqual(snapshot(old), moved)
          }
        })
      )
    }
  )
}

test(
  '7: telling with no modified bytes leaves the mark alone, and a plain folder still appends',
  onWindows,
  async () => {
    assert.equal(typeof windows.markChanged, 'function', 'needs markChanged')
    await withRoot(async (root) => {
      const registered = path.join(root, 'registered')
      await mkdir(registered)
      const appended = windows.markChanged()
      const file = path.join(root, 'plain.jsonl')
      writeFileSync(file, first)
      assert.equal(windows.windowsDrive()!.drive(root), null)
      assert.equal(
        await createDiskFiles(undefined, appended).append(file, more, () => true),
        bytesOnDisk().length
      )
      assert.deepEqual(readFileSync(file), bytesOnDisk())
      await withCloud(registered, async (drive) => {
        const log = path.join(registered, 'unchanged.jsonl')
        writeFileSync(log, first)
        drive.mark(log)
        const before = snapshot(log)
        await appended(log, statSync(log, { bigint: true }).ino)
        await createDiskFiles(undefined, appended).append(log, first, () => true)
        assert.deepEqual(snapshot(log), before)
        drive.rawMark(log, true)
      })
    })
  }
)

test('7: failure to load Koffi does not lose the appended bytes', async () => {
  assert.equal(typeof windows.markChanged, 'function', 'needs markChanged')
  await withRoot(async (root) => {
    let loads = 0
    const appended = windows.markChanged(() => {
      loads++
      throw Error('fixture cannot load Koffi')
    })
    const log = path.join(root, 'journal.jsonl')
    writeFileSync(log, first)
    assert.equal(
      await createDiskFiles(undefined, appended).append(log, more, () => true),
      bytesOnDisk().length
    )
    assert.deepEqual(readFileSync(log), bytesOnDisk())
    assert.equal(loads, process.platform === 'win32' ? 1 : 0)
  })
})

test(
  '7: the real database thread clears the mark on an existing log that its pass appends to',
  onWindows,
  async () => {
    await withRoot(async (root) => {
      const folder = path.join(root, 'drive')
      const libraryId = randomUUID()
      const part = path.join(folder, 'Lingo Craft')
      await mkdir(part, { recursive: true })
      writeFileSync(
        path.join(part, 'vault.json'),
        JSON.stringify({ layout: 2, library: libraryId })
      )
      const db = await startDatabase({
        workerFile: path.resolve('src/main/database/worker.ts'),
        databaseFile: path.join(root, 'database.sqlite'),
        backupDirectory: path.join(root, 'backups'),
        deviceId: randomUUID(),
        libraryId,
        folderRoot: folder
      })
      try {
        const word = (headword: string) =>
          db.call('words.save', {
            requestId: randomUUID(),
            entry: { language: 'ja', headword, reading: headword, source: null }
          })
        assert.equal((await word('桜')).kind, 'saved')
        assert.equal((await db.call('folder.pass', { full: true })).waiting, 0)
        const initial = (await readPart(folder, libraryId)).lines.filter(
          ({ kind }) => kind === 'entry-save'
        )
        assert.equal(initial.length, 1)
        const relative = initial[0]!.file
        const log = path.join(part, relative)
        const before = readFileSync(log)
        const inode = statSync(log, { bigint: true }).ino
        await withCloud(folder, async (drive) => {
          drive.mark(log)
          assert.equal((await word('梅')).kind, 'saved')
          assert.equal((await db.call('folder.pass', { full: true })).waiting, 0)
          const lines = (await readPart(folder, libraryId)).lines.filter(
            ({ kind }) => kind === 'entry-save'
          )
          assert.equal(lines.length, 2)
          assert.ok(
            lines.every(({ file }) => file === relative),
            'the same monthly log was appended'
          )
          const flushed = snapshot(log)
          assert.ok(flushed.bytes.subarray(0, before.length).equals(before))
          assert.ok(flushed.bytes.length > before.length)
          assert.equal(
            statSync(log, { bigint: true }).ino,
            inode,
            'the pass appends to the same file'
          )
          assert.equal(drive.state(log).inSync, false, 'the worker cleared the raw Windows mark')
          drive.confirm(log)
          assert.equal(windows.windowsDrive()!.ask(log), 'confirmed')
          assert.deepEqual(snapshot(log), flushed)
        })
      } finally {
        await db.close()
      }
    })
  }
)
