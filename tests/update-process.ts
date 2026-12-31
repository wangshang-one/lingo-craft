import assert from 'node:assert/strict'
import fs, { writeSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import type { UpdateParts, UpdateStep } from '../src/main/update'
import { digest, inventory, newest, partsFor } from './update-fixture'

const [, , program, feed, stopAt] = process.argv
assert.ok(program && feed && stopAt)

function waitForEnd(value: object): Promise<never> {
  // Announce the point synchronously and keep the process there until the parent ends it.
  writeSync(1, JSON.stringify(value) + '\n')
  setInterval(() => {}, 1_000)
  return new Promise(() => {})
}

const step: NonNullable<UpdateParts['step']> = async (at: UpdateStep) => {
  if (at === stopAt) await waitForEnd({ at })
}
const unpack: UpdateParts['unpack'] =
  stopAt === 'live-tar'
    ? (archive: string, folder: string) => waitForEnd({ at: stopAt, archive, folder })
    : undefined

function observeFlushing(fault: string) {
  const descriptors = new Map<number, string>()
  const flushed = new Map<string, ReturnType<typeof fingerprint>>()
  const attempts: string[] = []
  const update = path.join(program, 'update') + path.sep
  const destination = path.join(program, 'app-' + newest)
  const open = fs.open
  const sync = fs.fsync
  const rename = fs.rename
  let publishing: string[] | undefined

  fs.open = ((...args: unknown[]) => {
    const [file] = args
    const last = args.length - 1
    const answer = args[last] as (error: NodeJS.ErrnoException | null, fd: number) => void
    args[last] = (error: NodeJS.ErrnoException | null, fd: number) => {
      if (!error && typeof file === 'string') descriptors.set(fd, file)
      answer(error, fd)
    }
    Reflect.apply(open, fs, args)
  }) as typeof fs.open
  function fingerprint(file: string) {
    const status = fs.statSync(file, { bigint: true })
    return {
      digest: digest(fs.readFileSync(file)),
      identity: status.ino,
      modified: status.mtimeNs
    }
  }
  fs.fsync = ((fd, done) => {
    const file = descriptors.get(fd)
    if (!file?.startsWith(update) || !fs.fstatSync(fd).isFile()) return sync(fd, done)
    attempts.push(file)
    if (fault === String(attempts.length)) {
      queueMicrotask(() =>
        done(Object.assign(new Error('injected fsync failure'), { code: 'EIO' }))
      )
      return
    }
    // Fault run: make the caller think the flush succeeded, without a real syscall.
    if (fault === 'omitted') {
      queueMicrotask(() => done(null))
      return
    }
    sync(fd, (error) => {
      if (!error) flushed.set(file, fingerprint(file))
      done(error)
    })
  }) as typeof fs.fsync
  fs.rename = ((from, to, done) => {
    if (to !== destination || typeof from !== 'string') return rename(from, to, done)
    // The comparison happens at the actual rename boundary, before passing it through.
    void inventory(from)
      .then((entries) => {
        publishing = []
        for (const [name, kind] of entries) {
          if (kind === 'directory') continue
          const file = path.join(from, name)
          const evidence = flushed.get(file)
          assert.ok(evidence, 'no real fsync before publishing ' + name)
          assert.deepEqual(evidence, fingerprint(file), name + ' changed after fsync')
          publishing.push(name)
        }
        rename(from, to, done)
      })
      .catch((error: Error) => {
        // Preserve the actual assertion, even if look() converts the error to a disk failure.
        writeSync(2, error.message + '\n')
        done(error)
      })
  }) as typeof fs.rename
  syncBuiltinESMExports()
  return () => ({ attempts: attempts.map((file) => path.basename(file)), publishing })
}

async function run() {
  const flush = stopAt.startsWith('flush:')
  const evidence = flush ? observeFlushing(stopAt.slice('flush:'.length)) : undefined
  const { createUpdater } = await import('../src/main/update')
  const answer = await createUpdater({ ...partsFor(program, feed), step, unpack }).look()
  if (evidence) {
    const report = evidence()
    writeSync(1, JSON.stringify({ ...report, answer }) + '\n')
    const fault = stopAt.slice('flush:'.length)
    if (fault === 'ok' || fault === 'omitted') {
      assert.equal(answer.kind, 'ready', 'publishing requires a real fsync for each file')
      assert.ok(report.publishing?.length)
    } else {
      assert.deepEqual(answer, { kind: 'failed', reason: 'disk' })
      assert.equal(report.publishing, undefined, 'a failed flush never reaches publishing')
    }
    return
  }
  console.error('The update returned before the interruption', answer)
  process.exitCode = 1
}

void run().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
