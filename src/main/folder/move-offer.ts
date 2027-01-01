import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rmdir, stat, statfs, realpath } from 'node:fs/promises'
import type { MoveOffer } from '../../shared/contracts/folder'
import type { System } from '../drive/look'
import { inspectVault, fileVersion, uuid, type FolderFiles } from './disk'
import { libraryRoot, PART } from './layout'
import { numberOf, folderKey, plainParents } from './places'
import type { Move } from './move'
export const identity = (s: unknown) => typeof s === 'string' && /^\d+:[1-9]\d*$/.test(s)
export const partialName = (id: string) => PART + '.' + id + '.partial'
export const partialPath = (root: string) =>
  path
    .resolve(root)
    .split(path.sep)
    .some(
      (name) =>
        name.toLowerCase().startsWith(PART.toLowerCase() + '.') &&
        name.toLowerCase().endsWith('.partial') &&
        uuid.test(name.slice(PART.length + 1, -8))
    )
export function validMove(move: Move, root: string) {
  const end = move?.ended
  return (
    move &&
    typeof move.id === 'string' &&
    uuid.test(move.id) &&
    move.from === root &&
    typeof move.to === 'string' &&
    path.isAbsolute(move.to) &&
    !move.to.includes('\0') &&
    !partialPath(move.to) &&
    folderKey(root) !== folderKey(move.to) &&
    identity(move.source) &&
    (move.leaves === null || typeof move.leaves === 'string') &&
    typeof move.release === 'boolean' &&
    (move.way === 'rename'
      ? !move.release && move.place === undefined && ['begun', 'tried', 'ended'].includes(move.step)
      : move.way === 'copy' &&
        ['begun', 'publishing', 'ended'].includes(move.step) &&
        (move.place === undefined ? move.step !== 'publishing' : identity(move.place))) &&
    (move.step === 'ended'
      ? end &&
        (end.at === 'from' || (end.at === 'to' && end.why === 'picked')) &&
        [
          'back',
          'cancelled',
          'busy',
          'unreadable',
          'failed',
          'changing',
          'no-room',
          'picked',
          'cancelled-pick'
        ].includes(end.why) &&
        (end.why === 'picked' ? identity(end.place) : end.place === undefined) &&
        (end.file === undefined || typeof end.file === 'string')
      : end === undefined)
  )
}
export function absent(error: NodeJS.ErrnoException) {
  if (error.code === 'ENOENT') return null
  throw error
}
export async function inventory(base: string, files: FolderFiles, all = false) {
  const entries = new Map<string, { version: string; size: number }>()
  const dirs: string[] = []
  async function walk(relative: string) {
    const dir = path.join(base, relative)
    if (!plainParents(base, path.join(dir, 'file'))) throw Error('Not a directory')
    const list = await files.list(dir)
    if (!list) throw Error('Listing failed')
    for (const e of list) {
      if (!all && e.name.startsWith('.~')) continue
      const name = path.join(relative, e.name)
      if (e.directory) await walk(name)
      else {
        const info = await lstat(path.join(base, name), { bigint: true }).catch(absent)
        if (info?.isFile())
          entries.set(name, { version: fileVersion(info), size: Number(info.size) })
      }
    }
    dirs.push(dir)
  }
  await walk('')
  return { entries, dirs }
}
export async function offerMove(
  from: string,
  library: string,
  to: string,
  files: FolderFiles,
  drive: System | null
): Promise<MoveOffer> {
  const refuse = (state: Extract<MoveOffer, { kind: 'refused' }>['state']): MoveOffer => ({
    kind: 'refused',
    state,
    path: to
  })
  try {
    if ((await inspectVault(files, from, library)).kind !== 'ours') return refuse('not-here')
    const base = libraryRoot(from)
    const target = await realpath(to)
    if (folderKey(target) === folderKey(await realpath(from))) return refuse('same')
    const relative = path.relative(await realpath(base), target)
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
      return refuse('inside')
    await readdir(to)
    if (await lstat(libraryRoot(to)).catch(absent)) return refuse('taken')
    const probe = path.join(to, '.~' + randomUUID())
    try {
      await mkdir(probe)
      await rmdir(probe)
    } catch {
      return refuse('read-only')
    }
    const way =
      (await lstat(base, { bigint: true })).dev === (await stat(to, { bigint: true })).dev
        ? 'rename'
        : 'copy'
    const { entries } = await inventory(base, files)
    let bytes = 0
    let online = 0
    for (const [name, info] of entries) {
      bytes += info.size
      if (drive?.online?.(path.join(base, name))) online++
    }
    if (way === 'copy') {
      const space = await statfs(to, { bigint: true })
      if (space.bavail * space.bsize < BigInt(bytes)) return refuse('no-room')
    }
    const old = drive?.drive(from)
    const next = drive?.drive(to)
    return {
      kind: 'move',
      path: to,
      way,
      files: entries.size,
      bytes,
      online,
      leaves: old && (!next || !old.place || old.place !== next.place) ? (old.name ?? '') : null,
      enters: next ? (next.name ?? '') : null
    }
  } catch {
    return refuse('unreadable')
  }
}
export async function movePlace(
  files: FolderFiles,
  root: string,
  library: string,
  destination = false
) {
  const before = await numberOf(libraryRoot(root)).catch(() => null)
  const { kind } = await inspectVault(files, root, library)
  if (kind !== 'ours')
    return {
      root,
      pending: kind === 'arriving' || kind === 'unreadable' || (kind === 'missing' && !destination),
      changed: null,
      number: null
    }
  const base = libraryRoot(root)
  try {
    if (!before || before !== (await numberOf(base))) throw Error('Changed folder')
    return {
      root,
      pending: false,
      number: before,
      changed: (await lstat(base)).mtime.toISOString()
    }
  } catch {
    return { root, pending: true, number: null, changed: null }
  }
}
