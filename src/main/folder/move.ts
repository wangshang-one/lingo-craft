import path from 'node:path'
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, mkdir, readdir, rmdir } from 'node:fs/promises'
import type { MoveAnswer, MoveEnd, MoveQuestion } from '../../shared/contracts/folder'
import type { System } from '../drive/look'
import { absent, inventory, partialName, movePlace } from './move-offer'
import { holdProof, materialHandle, moveNew } from '../drive/windows'
import { inspectFolder, fileVersion, fileDigest, type FolderFiles } from './disk'
import { libraryRoot } from './layout'
import { numberOf, plainParents, sameFolder } from './places'
import { renameFolder } from './move-rename'
import { compareFile, versionOf } from './material'
export type { MoveEnd }
type Why = Extract<MoveEnd, { kind: 'kept' }>['why']
export interface Move {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly way: 'copy' | 'rename'
  readonly step: 'begun' | 'tried' | 'publishing' | 'ended'
  readonly ended?: { at: 'from' | 'to'; why: string; file?: string; place?: string }
  readonly source: string
  readonly place?: string
  readonly leaves: string | null
  readonly release: boolean
}
export type MoveStep = 'tried' | 'renamed' | 'made' | 'copied' | 'listed' | 'publishing' | 'named'
export interface Dependencies {
  files: FolderFiles
  note(move: Move): Promise<void>
  progress(done: number, of: number): void
  cancelled(): boolean
  answer?: Exclude<MoveAnswer, 'again' | 'without' | 'cancel'>
  drive: System | null
  step?(at: MoveStep): Promise<void>
}
const marker = 'vault.json'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const plain = (base: string, name: string) => plainParents(base, path.join(base, name))
async function copyOne(
  files: FolderFiles,
  source: string,
  target: string,
  valid: () => Promise<boolean>,
  expected: string
) {
  const existing = await lstat(target).catch(absent)
  if (existing && !existing.isFile()) throw Error('Name taken')
  if ((await lstat(source)).size > 32 * 1024 * 1024 && !source.endsWith('.jsonl')) {
    const read = await compareFile(source)
    if (existing) {
      if ((await fileDigest(target)) !== read.digest) throw Error('Different content')
    } else if (files.carryNew && (await valid()))
      await files.carryNew(target, source, read.digest, valid)
    else throw Error('Cannot copy')
    return
  }
  const bytes = await files.read(source)
  if (!(await valid())) throw Error('Folder changed')
  if ((await versionOf(source).catch(absent)) !== expected) return false
  if (!existing) return files.writeNew(target, bytes)
  if (Buffer.from(await files.read(target)).equals(bytes)) return
  if (!source.endsWith('.jsonl')) throw Error('Different content')
  const heldLog = materialHandle(target, true)
  try {
    const version = await versionOf(target)
    const guard = Object.assign(
      (old: Uint8Array | null) => !!old && Buffer.from(bytes.subarray(0, old.length)).equals(old),
      {
        heldLog,
        validate: async () => (await valid()) && (await versionOf(target)) === version
      }
    )
    if (!(await files.replace(target, bytes, guard))) throw Error('Different log')
  } finally {
    heldLog.close()
  }
}

export async function advanceMove(
  initial: Move,
  library: string,
  deps: Dependencies
): Promise<MoveEnd> {
  const { files, drive, answer, step, cancelled, progress } = deps
  let move = initial
  const { from, to, source, way } = move
  const base = libraryRoot(from)
  const target = libraryRoot(to)
  const name = partialName(move.id)
  const partial = path.join(to, name)
  const at = (root: string) => movePlace(files, root, library, root === to)
  const original = async () => (await at(from)).number === source
  const staged = async () =>
    !!move.place && (await numberOf(partial).catch(() => null)) === move.place
  const marked = async () =>
    (await staged()) &&
    (await inspectFolder(files, partial, library)).kind === 'ours' &&
    (await staged())
  const valid = async () => (await original()) && (await marked())
  const save = async (change: Partial<Move>) => {
    const next = { ...move, ...change }
    await deps.note(next)
    move = next
  }
  const ask = async (what: MoveQuestion['what']): Promise<MoveEnd> => {
    const places = await Promise.all([at(from), at(to)])
    return {
      kind: 'ask',
      what,
      places: places.filter((p) => p.number).map(({ root, changed }) => ({ root, changed }))
    }
  }
  async function clean() {
    const local = () => move.release && !drive?.drive(to)
    if (!local() || !(await original()) || !(await staged())) return false
    if (!(await readdir(partial)).length) {
      await rmdir(partial)
      return true
    }
    if (!(await marked())) return false
    const { entries, dirs } = await inventory(partial, files, true)
    async function remove(relative: string) {
      if (!local() || !(await valid()) || !plain(base, relative) || !plain(partial, relative))
        return
      const file = path.join(base, relative)
      const copy = path.join(partial, relative)
      if (!(await lstat(file)).isFile()) return
      const release = holdProof(file)
      if (!release) return
      try {
        const proof = await compareFile(file)
        const stamp = (p: string) => fileVersion(lstatSync(p, { bigint: true }))
        const marks = () => stamp(path.join(base, marker)) + '/' + stamp(path.join(partial, marker))
        const before = marks()
        if (!(await valid())) return
        await files.take?.(
          copy,
          (bytes) =>
            local() &&
            (bytes instanceof Uint8Array ? hash(bytes) : bytes.sha256) === proof.digest &&
            stamp(file) === proof.version &&
            sameFolder(base, source) &&
            sameFolder(partial, move.place!) &&
            marks() === before &&
            plain(base, relative) &&
            plain(partial, relative) &&
            stamp(copy) === entries.get(relative)?.version
        )
      } finally {
        release()
      }
    }
    for (const relative of entries.keys())
      if (relative !== marker) await remove(relative).catch(() => {})
    for (const dir of dirs)
      if (
        dir !== partial &&
        (await valid()) &&
        plain(partial, path.relative(partial, dir) + path.sep + 'file')
      )
        await rmdir(dir).catch(() => {})
    if (!(await valid()) || (await readdir(partial)).length !== 1) return false
    await remove(marker)
    if (!(await staged())) return false
    await rmdir(partial)
    return true
  }
  async function finish(ended: NonNullable<Move['ended']>): Promise<MoveEnd> {
    if (move.ended !== ended) await save({ step: 'ended', ended })
    if (ended.place) {
      const picked = await at(move[ended.at])
      if (picked.pending) return ask('neither')
      if (picked.number !== ended.place) return ask('both')
    }
    const rest = move.place && !(await clean().catch(() => false)) ? { rest: name } : {}
    return ended.at === 'to'
      ? { kind: 'moved', ...rest }
      : {
          kind: 'kept',
          why:
            ended.why === 'picked'
              ? 'back'
              : ended.why === 'cancelled-pick'
                ? 'cancelled'
                : (ended.why as Why),
          ...(ended.file ? { file: ended.file } : {}),
          ...rest
        }
  }
  const keep = (why: Why, file?: string) => finish({ at: 'from', why, ...(file ? { file } : {}) })
  async function choose(): Promise<MoveEnd> {
    if (typeof answer === 'object' && (answer.root === to || answer.root === from)) {
      const picked = await at(answer.root)
      if (picked.pending) return ask('neither')
      if (picked.number)
        return finish({
          at: answer.root === to ? 'to' : 'from',
          why: 'picked',
          place: picked.number
        })
    }
    return ask('both')
  }
  if (move.ended)
    return move.ended.place && typeof answer === 'object' ? choose() : finish(move.ended)
  let current: string | undefined
  async function renameResult(failure?: Why): Promise<MoveEnd> {
    const a = await at(from)
    const b = await at(to)
    if (a.pending || b.pending) return ask('neither')
    if ((a.number && a.number !== source) || (b.number && (a.number || b.number !== source)))
      return choose()
    if (!a.number && !b.number) return ask('neither')
    if (move.leaves !== null && (b.number ? answer !== 'out' : answer === 'out'))
      return ask('answer')
    return b.number ? { kind: 'moved' } : keep(failure ?? 'back', current)
  }
  if (way === 'rename') {
    if (move.step !== 'begun') return renameResult()
    const destination = await at(to)
    if (destination.pending) return ask('neither')
    if (destination.number) return choose()
    if (await lstat(target).catch(absent)) return keep('busy')
    if (!(await original())) return ask('neither')

    if (cancelled()) return keep('cancelled')
    await save({ step: 'tried' })
    await step?.('tried')
    let error: number
    try {
      error = await renameFolder(base, target, original, deps, (file) => {
        current = file
      })
    } catch {
      return renameResult('unreadable')
    }
    if (!error) await step?.('renamed')
    return renameResult(
      error ? (cancelled() ? 'cancelled' : error === 32 ? 'busy' : 'failed') : undefined
    )
  }
  async function collision(): Promise<MoveEnd | undefined> {
    const b = await at(to)
    const a = await at(from)
    if (a.pending || b.pending) return ask('neither')
    if (b.number) {
      if (move.step === 'publishing' && b.number === move.place) return { kind: 'moved' }
      if (cancelled() && (await original())) return finish({ at: 'from', why: 'cancelled-pick' })
      return choose()
    }
    if (cancelled()) return keep('cancelled')
    if (a.number !== source) return ask('neither')
    if (move.place && !(await staged())) return ask('neither')
  }
  const already = await collision()
  if (already) return already
  try {
    if (await lstat(target).catch(absent)) return keep('busy')
    if (!move.place) {
      await mkdir(partial).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      const place = await numberOf(partial)
      if ((await readdir(partial)).length) return keep('busy')
      await save({ place })
      await step?.('made')
    }
    const copies = new Map<string, string>()
    for (let round = 0; round <= 5; round++) {
      if (cancelled()) return keep('cancelled')
      if (!(await original()) || !(await staged())) return ask('neither')
      const { entries } = await inventory(base, files)
      if (!entries.has(marker)) return ask('neither')
      const todo = [...entries.keys()].filter(
        (file) => copies.get(file) !== entries.get(file)!.version
      )
      if (round) {
        await step?.('listed')
        if (cancelled()) return keep('cancelled')
        if (!todo.length) {
          if (!(await valid())) return ask('neither')
          for (const [file, info] of entries) {
            current = file
            if (!plain(partial, file) || !plain(base, file) || !(await valid()))
              return ask('neither')
            const src = path.join(base, file)
            const dst = path.join(partial, file)
            if ((await versionOf(src).catch(absent)) !== info.version) {
              todo.push(file)
              continue
            }
            if (!(await lstat(dst)).isFile() || (await fileDigest(dst)) !== (await fileDigest(src)))
              todo.push(file)
          }
          if (!todo.length) {
            // A file can arrive while the last byte comparison runs.
            const check = await inventory(base, files)
            for (const [file, info] of check.entries)
              if (entries.get(file)?.version !== info.version) todo.push(file)
            if (!todo.length) break
            if (round === 5) return keep('changing')
            continue
          }
        }
        if (round === 5) return keep('changing')
      }
      todo.sort((a, b) => Number(b === marker) - Number(a === marker))
      let done = entries.size - todo.length
      for (const file of todo) {
        current = file
        if (cancelled()) return keep('cancelled')
        const guard = async () =>
          (await original()) &&
          (await staged()) &&
          (file === marker || (await marked())) &&
          plain(base, file) &&
          plain(partial, file)
        if (!(await guard())) return ask('neither')
        progress(done, entries.size)
        const src = path.join(base, file)
        const expected = entries.get(file)!.version
        if ((await versionOf(src).catch(absent)) !== expected) continue
        if ((await copyOne(files, src, path.join(partial, file), guard, expected)) === false)
          continue
        copies.set(file, expected)
        progress(++done, entries.size)
        await step?.('copied')
      }
      current = undefined
    }
    current = undefined
    const pending = await collision()
    if (pending) return pending
    if (!(await valid())) return ask('neither')
    await save({ step: 'publishing' })
    await step?.('publishing')
    if (cancelled()) return keep('cancelled')
    if (!(await valid())) return ask('neither')
    if (cancelled()) return keep('cancelled')
    if (moveNew(partial, target)) return (await collision()) ?? keep('busy')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return keep(code === 'ENOSPC' ? 'no-room' : code === 'EBUSY' ? 'busy' : 'unreadable', current)
  }
  await step?.('named')
  return (await collision()) ?? ask('neither')
}
