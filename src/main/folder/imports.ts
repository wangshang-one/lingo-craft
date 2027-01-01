import type { ImportProblem, ImportState } from '../../shared/contracts/resources'
export type { ImportProblem } from '../../shared/contracts/resources'
import { randomUUID, createHash } from 'node:crypto'
import { lstatSync, type BigIntStats } from 'node:fs'
import { open, lstat, stat, realpath, mkdir, link, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseClient, PendingFile } from '../database'
import { fileDigest, fileVersion, uuid, type FolderFiles } from './disk'
import { locations, formerState, readableFormer, type FormerPlaces } from './places'
import { materialHandle, holdProof } from '../drive/windows'
import { compareFile, localPath, temporaryNumber, versionOf } from './material'
import { fileName, mediaKind, materialPath } from '../modules/library'
export interface ImportSource {
  readonly version?: string
  readonly source: string // absolute, from the dialog of the program, never from a page
}
export interface ImportReport {
  readonly done: readonly { readonly source: string; readonly assetId: string }[]
  readonly problems: readonly { readonly source: string; readonly problem: ImportProblem }[]
}
export type ImportStep =
  | 'noted'
  | 'copying' // after each part that was written
  | 'copied' // the open source was checked with the last read
  | 'digest-noted'
  | 'published'
  | 'recorded'
export interface ImportDeps {
  readonly database: DatabaseClient
  readonly former?: () => Promise<FormerPlaces>
  readonly root: () => string | null // libraryRoot of our library; null: none is ours now
  readonly computer: string
  readonly files: FolderFiles
  readonly mayWrite: () => Promise<boolean> // asked before the steps 2, 4 and 5
  readonly changed: () => void // asks for a full pass
  readonly newId?: () => string
  readonly step?: (step: ImportStep, source: string) => void | Promise<void> // tests stop here
}

type Progress = (done: number, of: number) => void
export interface Imports {
  unfinished(): Promise<ImportState['unfinished']>
  start(
    sources: readonly ImportSource[],
    progress: (done: number, of: number) => void
  ): Promise<ImportReport>
  cancel(): void // ends after the present step; what is done stays done
  resume(): Promise<ImportReport> // after a start and before a new import
  keep(copy: string): Promise<ImportReport> // a temporary file whose source is gone or changed, as a new entry
}
type Report = { [K in keyof ImportReport]: ImportReport[K][number][] }
class CopyCancelled extends Error {}
class Failure extends Error {
  constructor(readonly problem: ImportProblem) {
    super(problem)
  }
}
function fail(problem: ImportProblem): never {
  throw new Failure(problem)
}
function reason(error: unknown): ImportProblem {
  if (error instanceof Failure) return error.problem
  const { message, code } = error as NodeJS.ErrnoException
  if (code === 'ENOSPC' || message?.includes('database or disk is full')) return 'no-space'
  if (code === 'ENOENT' || code === 'EACCES') return 'unreadable'
  return 'failed'
}
const destination = (row: PendingFile) => ['files', row.kind, row.copy, row.name].join('/')
function validateRow(row: PendingFile) {
  const [first, computer, extension, ...extra] = path.posix.basename(row.staged).split('.').slice(1)
  if (
    !materialPath(destination(row)) ||
    path.posix.dirname(row.staged) !== 'files/' + row.kind ||
    !first?.startsWith('~') ||
    !uuid.test(first.slice(1)) ||
    !uuid.test(computer) ||
    extension !== 'import' ||
    extra.length ||
    row.staged !== 'files/' + row.kind + '/.~' + first.slice(1) + '.' + computer + '.import'
  )
    fail('failed')
}
const identity = (info: BigIntStats) => [info.dev, info.ino].join(':')
const times = (info: BigIntStats) => [info.mtimeNs, info.ctimeNs].join(':')
function sameSource(row: PendingFile, info: BigIntStats) {
  return (
    info.isFile() &&
    identity(info) === row.source_file &&
    times(info) === row.source_modified &&
    Number(info.size) === row.source_size
  )
}
async function existing(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
}
async function outside(root: string, file: string) {
  const relative = path.relative(await realpath(root), await realpath(file))
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
    fail('inside')
}
async function directory(root: string, relative: string) {
  let current = ''
  for (const component of relative.split('/')) {
    current = current ? current + '/' + component : component
    await mkdir(path.join(root, current)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e
    })
    await localPath(root, current)
  }
}
export function createImports(deps: ImportDeps): Imports {
  const { database, files, step } = deps
  const newId = deps.newId ?? randomUUID
  const state = () => database.call('material.state', null)
  const change = (input: import('../database').DatabaseCommands['material.change']['input']) =>
    database.call('material.change', input)
  let cancelled = false
  let busy = false
  async function permit(root: string) {
    if (deps.root() !== root || !(await deps.mayWrite()) || deps.root() !== root) fail('refused')
  }
  async function candidates(root: string, row: PendingFile) {
    validateRow(row)
    const dir = path.posix.dirname(row.staged)
    const directory = await localPath(root, dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!directory) return []
    const list = await files.list(directory).catch(() => null)
    if (!list) fail('unreadable')
    return list
      .flatMap((entry) => {
        const relative = dir + '/' + entry.name
        const number = temporaryNumber(row.staged, relative)
        return number && !entry.directory ? [{ relative, number, size: entry.size }] : []
      })
      .sort((a, b) => b.number - a.number)
  }

  async function earlier(root: string, unavailable?: () => void) {
    if (!deps.former) return []
    const places = locations(path.dirname(root), await deps.former(), database.status.libraryId)
    const bases: string[] = []
    for (const place of places.slice(1)) {
      const state = await formerState(files, place)
      if (readableFormer(state)) bases.push(place.base)
      else unavailable?.()
    }
    return bases
  }
  async function oldFiles(root: string, row: PendingFile, unavailable?: () => void) {
    validateRow(row)
    const found: { base: string; relative: string; size: number }[] = []
    for (const base of await earlier(root, unavailable)) {
      const file = destination(row)
      const info = await existing(path.join(base, file))
      if (info?.isFile()) found.push({ base, relative: file, size: info.size })
      for (const candidate of await candidates(base, row)) found.push({ ...candidate, base })
    }
    return found
  }
  // The only removal of an import temporary. On Windows check again under the delete handle.
  async function remove(
    root: string,
    file: string,
    version: string,
    proof?: { file: string; version: string }
  ) {
    await permit(root)
    if ((await versionOf(file)) !== version) return
    const release = proof && process.platform === 'win32' ? holdProof(proof.file) : () => {}
    if (!release) return
    try {
      if (proof && (await versionOf(proof.file)) !== proof.version) return
      if (process.platform === 'win32')
        await files.take?.(file, () => fileVersion(lstatSync(file, { bigint: true })) === version)
      else await unlink(file)
    } finally {
      release()
    }
  }
  async function clean(root: string, row: PendingFile, place: string, version: string) {
    for (const { relative, size } of await candidates(root, row)) {
      if (size > row.source_size) continue
      try {
        const file = await localPath(root, relative)
        const old = await compareFile(file)
        const target = await localPath(root, place)
        if (old.size > row.source_size || (await versionOf(target)) !== version) continue
        const digest =
          old.size === row.source_size ? row.digest : (await compareFile(target, old.size)).digest
        if (old.digest === digest && (await versionOf(target)) === version)
          await remove(root, file, old.version, { file: target, version })
      } catch {
        // Leave this one alone and check the others.
        continue
      }
    }
  }
  async function copy(
    root: string,
    row: PendingFile,
    relative: string,
    resuming: boolean,
    former?: string
  ) {
    await permit(root)
    if (row.kept && !former) {
      const original = (await state()).pending.find((one) => one.copy === row.kept)
      if (!original) fail('failed')
      validateRow(original)
      const relative = path.posix.dirname(original.staged) + '/' + path.basename(row.source)
      if (
        !temporaryNumber(original.staged, relative) &&
        !row.source.endsWith(path.normalize(destination(original)))
      )
        fail('failed')
      const old = (await oldFiles(root, original)).find(
        (item) => path.join(item.base, item.relative) === row.source
      )
      former = old?.base
      row.source = await localPath(former ?? root, old?.relative ?? relative)
    } else await outside(root, row.source)
    // Release the Windows read handle between parts so a rename by the user can finish.
    async function readPart(buffer: Buffer, offset: number) {
      if (former && !(await earlier(root)).includes(former)) fail('refused')
      const source = await open(row.source, 'r').catch((error: NodeJS.ErrnoException) => {
        if (offset > 0 && error.code === 'ENOENT') fail('changed')
        throw error
      })
      try {
        const info = await source.stat({ bigint: true })
        if (!sameSource(row, info) || (resuming && !info.ino)) fail('changed')
        const { bytesRead } = await source.read(
          buffer,
          0,
          Math.min(buffer.length, row.source_size - offset),
          offset
        )
        if (!sameSource(row, await source.stat({ bigint: true }))) fail('changed')
        return bytesRead
      } finally {
        await source.close()
      }
    }
    const temp = path.join(root, relative)
    let partial: string | undefined
    const info = await stat(row.source, { bigint: true })
    if (!sameSource(row, info) || (resuming && !info.ino)) fail('changed')
    try {
      await directory(root, path.posix.dirname(relative))
      const handle = await open(temp, 'wx')
      try {
        const hash = createHash('sha256')
        const buffer = Buffer.alloc(256 * 1024)
        let offset = 0
        if (!row.source_size) await readPart(buffer, 0)
        while (offset < row.source_size) {
          const bytesRead = await readPart(buffer, offset)
          if (!bytesRead) fail('changed')
          hash.update(buffer.subarray(0, bytesRead))
          let written = 0
          while (written < bytesRead) {
            const { bytesWritten } = await handle.write(buffer, written, bytesRead - written)
            if (!bytesWritten) fail('failed')
            written += bytesWritten
          }
          offset += bytesRead
          await step?.('copying', row.source)
          if (cancelled && offset < row.source_size) throw new CopyCancelled()
        }
        await step?.('copied', row.source)
        await handle.sync()
        const digest = hash.digest('hex')
        if (row.digest && digest !== row.digest) fail('changed')
        return digest
      } catch (error) {
        const actual = await handle.stat({ bigint: true })
        if (actual.size < BigInt(row.source_size)) partial = fileVersion(actual)
        throw error
      } finally {
        await handle.close()
      }
    } finally {
      if (partial) {
        await remove(root, temp, partial).catch(() => {})
        if (!resuming && !(await existing(temp)))
          await change({ action: 'discard', copy: row.copy })
      }
    }
  }
  async function verified(root: string, relative: string, digest: string, size: number) {
    const file = await localPath(root, relative)
    const info = await lstat(file, { bigint: true })
    const version = fileVersion(info)
    if (
      !info.isFile() ||
      !info.ino ||
      Number(info.size) !== size ||
      (await fileDigest(file)) !== digest ||
      (await versionOf(file)) !== version
    )
      fail('changed')
    return version
  }
  async function record(
    root: string,
    row: PendingFile,
    place: string,
    version: string,
    report: Report,
    cleanup = true,
    handle?: ReturnType<typeof materialHandle>
  ) {
    await permit(root)
    const file = await localPath(root, place)
    if ((await versionOf(file)) !== version) fail('changed')
    const retain: string[] = []
    if (deps.former) {
      const kept = row.kept && (await state()).pending.find((one) => one.copy === row.kept)
      for (const pending of [row, kept]) {
        if (!pending) continue
        let complete = true
        const old = await oldFiles(root, pending, () => {
          complete = false
        }).catch(() => null)
        if (!complete || !old || old.length) retain.push(pending.copy)
      }
    }
    if (retain.length) {
      await permit(root)
      if ((await versionOf(file)) !== version) fail('changed')
    }
    await change({ action: 'record', row, place, retain })
    handle?.close()
    report.done.push({ source: row.source, assetId: row.asset_id })
    if (cleanup) await clean(root, row, place, version).catch(() => {})
    if (row.kept) {
      const relative = path.posix.dirname(row.staged) + '/' + path.basename(row.source)
      const kept = await localPath(root, relative).catch(() => null)
      if (kept && (await versionOf(file).catch(() => null)) === version)
        await remove(
          root,
          kept,
          [row.source_file, row.source_size, row.source_modified].join(':'),
          { file, version }
        ).catch(() => {})
    }
    await step?.('recorded', row.source)
  }

  async function publish(
    root: string,
    row: PendingFile,
    report: Report,
    staged?: string,
    cleanup = true
  ) {
    const place = destination(row)
    const file = await localPath(root, staged ?? place)
    const handle = process.platform === 'win32' ? materialHandle(file, true) : undefined
    try {
      let version: string
      if (handle) {
        const info = handle.stat()
        if (!info.ino || info.size !== BigInt(row.source_size)) return false
        const hash = createHash('sha256')
        let left = row.source_size
        while (left) {
          const chunk = await handle.read(left)
          hash.update(chunk)
          left -= chunk.length
        }
        if (hash.digest('hex') !== row.digest) return false
        version = fileVersion(info)
      } else {
        const read = await compareFile(file)
        if (read.digest !== row.digest || read.size !== row.source_size) return false
        version = read.version
      }
      if (staged) {
        await directory(root, path.posix.dirname(place))
        await permit(root)
        if ((await versionOf(file)) !== version) fail('changed')
        const target = path.join(root, place)
        if (handle) {
          handle.rename(target)
          version = fileVersion(handle.stat())
        } else {
          await link(file, target)
          version = await verified(root, place, row.digest!, row.source_size)
        }
        await step?.('published', row.source)
      }
      await record(root, row, place, version, report, cleanup || !handle, handle)
      return true
    } finally {
      handle?.close()
    }
  }

  async function advance(root: string, row: PendingFile, report: Report, resuming: boolean) {
    await permit(root)
    validateRow(row)
    let staged: string | undefined
    if (resuming && row.digest) {
      const target = await existing(path.join(root, destination(row)))
      if (target?.isFile() && (await publish(root, row, report))) return
    }
    const previous = resuming ? await candidates(root, row) : []
    if (row.digest) {
      for (const candidate of previous) {
        if (
          candidate.size === row.source_size &&
          (await verified(root, candidate.relative, row.digest, row.source_size).catch(() => null))
        ) {
          staged = candidate.relative
          break
        }
      }
    }
    if (!staged) {
      const earlierFiles = resuming ? await oldFiles(root, row) : []
      if (earlierFiles.length && !row.digest && !row.kept) return
      staged = resuming
        ? row.staged.slice(0, -7) + '.' + ((previous[0]?.number ?? 1) + 1) + '.import'
        : row.staged
      try {
        let recovered = false
        if (row.digest)
          for (const item of earlierFiles) {
            if (
              item.size !== row.source_size ||
              !(await earlier(root)).includes(item.base) ||
              !(await verified(item.base, item.relative, row.digest, row.source_size).catch(
                () => null
              ))
            )
              continue
            const source = await localPath(item.base, item.relative)
            const info = await lstat(source, { bigint: true })
            await copy(
              root,
              { ...row, source, source_file: identity(info), source_modified: times(info) },
              staged,
              true,
              item.base
            )
            recovered = true
            break
          }
        if (!recovered) {
          if (earlierFiles.length && !row.kept) return
          if (!row.source_file) {
            if (previous.length || row.digest) fail('unreadable')
            return
          }
          row.digest = await copy(root, row, staged, resuming)
        }
      } catch (error) {
        if (
          resuming &&
          !row.digest &&
          !previous.length &&
          ['changed', 'unreadable'].includes(reason(error))
        ) {
          const original = await stat(row.source, { bigint: true }).catch(() => null)
          if (
            (!original || !original.ino || !sameSource(row, original)) &&
            !(await existing(path.join(root, destination(row)))) &&
            !(await candidates(root, row)).length
          ) {
            await permit(root)
            await change({ action: 'release', copy: row.copy })
          }
        }
        throw error
      }
      await change({ action: 'digest', copy: row.copy, digest: row.digest! })
      await step?.('digest-noted', row.source)
    }
    await permit(root)
    if (resuming && (await existing(path.join(root, destination(row))))) {
      const next = newId()
      await change({ action: 'redraw', copy: row.copy, next })
      row.copy = next
    }
    if (!(await publish(root, row, report, staged, resuming))) fail('changed')
  }

  type Job = ImportSource & {
    keep?: PendingFile
    resume?: PendingFile
  }
  async function processFile(job: Job, report: Report) {
    const { source, keep } = job
    const root = deps.root()
    if (!root) fail('refused')
    await permit(root)
    if (job.resume) return advance(root, job.resume, report, true)
    const original = keep?.name ?? path.basename(source).normalize('NFC')
    const kind = mediaKind(original)
    if (!kind) fail('unsupported')
    if (!path.isAbsolute(source)) fail('failed')
    if (!keep) await outside(root, source)
    const info = await stat(source, { bigint: true })
    if (job.version !== undefined && job.version !== fileVersion(info)) fail('changed')
    if (!info.isFile()) fail('unreadable')
    const copyId = newId()
    const dir = 'files/' + kind
    const room = Math.min(120, 258 - path.join(root, dir, copyId).length)
    if (room < 20) fail('path-too-long')
    const row: PendingFile = {
      copy: copyId,
      asset_id: copyId,
      resource_id: newId(),
      staged: dir + '/.~' + copyId + '.' + deps.computer + '.import',
      source,
      source_file: identity(info),
      source_size: Number(info.size),
      source_modified: times(info),
      name: fileName(original, room),
      kind,
      digest: null,
      started_at: new Date().toISOString(),
      original,
      kept: keep?.copy ?? null
    }
    await change({ action: 'note', row })
    await step?.('noted', source)
    await advance(root, row, report, false)
  }
  async function batch(jobs: readonly Job[], progress?: Progress) {
    const report: Report = { done: [], problems: [] }
    if (busy)
      return {
        ...report,
        problems: jobs.map(({ source }) => ({ source, problem: 'refused' as const }))
      }
    busy = true
    cancelled = false
    try {
      for (const [index, job] of jobs.entries()) {
        if (cancelled) break
        try {
          await processFile(job, report)
        } catch (error) {
          if (error instanceof CopyCancelled) break
          report.problems.push({ source: job.source, problem: reason(error) })
        }
        progress?.(index + 1, jobs.length)
      }
      return report
    } finally {
      busy = false
      if (report.done.length) deps.changed()
    }
  }
  const largestOf = async (root: string, row: PendingFile) =>
    (await candidates(root, row))
      .map((item) => ({ ...item, base: root }))
      .concat((await oldFiles(root, row)).map((item) => ({ ...item, number: 0 })))
      .sort((a, b) => b.size - a.size)[0]
  return {
    async unfinished() {
      const root = deps.root()
      if (!root) return []
      const result = []
      for (const row of (await state()).pending) {
        if (row.done) continue
        const largest = await largestOf(root, row).catch(() => null)
        if (largest)
          result.push({ copy: row.copy, name: row.name, whole: largest.size === row.source_size })
      }
      return result
    },
    start: batch,
    cancel() {
      cancelled = true
    },
    async resume() {
      const { pending } = await state()
      const keeping = new Set(pending.map((row) => row.kept))
      return batch(
        pending
          .filter((row) => !row.done && !keeping.has(row.copy))
          .map((resume) => ({ source: resume.source, resume }))
      )
    },
    async keep(copy) {
      const row = (await state()).pending.find((one) => one.copy === copy)
      let source = row?.source ?? ''
      try {
        const root = deps.root()
        if (!root) fail('refused')
        if (!row || row.done) fail('failed')
        await permit(root)
        const largest = await largestOf(root, row)
        if (!largest) fail('unreadable')
        source = await localPath(largest.base, largest.relative)
        return batch([{ source, keep: row }])
      } catch (error) {
        return { done: [], problems: [{ source, problem: reason(error) }] }
      }
    }
  }
}
