import { lstatSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import {
  createDiskFiles,
  inspectFolder,
  type FolderFiles,
  inspectVault,
  olderLibrary,
  uuid
} from './disk'
import { libraryRoot, PART } from './layout'
import type { FormerRoot } from '../database'
export type { FormerRoot } from '../database'
export interface Place {
  readonly base: string
  readonly former?: FormerRoot
}
export type Former = Place
export type FormerPlaces = readonly (string | FormerRoot)[]
export const folderOf = (entry: FormerRoot) =>
  path.resolve(entry.root, entry.partial?.folder ?? PART)
export const folderKey = (base: string) =>
  process.platform === 'win32' ? path.resolve(base).toLowerCase() : path.resolve(base)
export function plainParents(base: string, file: string) {
  const relative = path.relative(base, file)
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return false
  let dir = base
  try {
    if (!lstatSync(base).isDirectory()) return false
    for (const part of relative.split(path.sep).slice(0, -1)) {
      dir = path.join(dir, part)
      if (!lstatSync(dir).isDirectory()) return false
    }
    return true
  } catch (error) {
    return dir !== base && (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

export function sameFolder(dir: string, number: string) {
  const info = lstatSync(dir, { bigint: true })
  return info.isDirectory() && info.dev + ':' + info.ino === number
}
export async function numberOf(base: string) {
  const info = await lstat(base, { bigint: true })
  if (!info.isDirectory() || !info.ino) throw Error('No folder identity')
  return info.dev + ':' + info.ino
}
export function locations(root: string, former: FormerPlaces, library: string) {
  if (!uuid.test(library)) throw Error('Invalid library')
  const live = libraryRoot(path.resolve(root))
  const seen = new Set([folderKey(live)])
  const places: Place[] = [{ base: live }]
  for (const entry of former) {
    const prior = typeof entry === 'string' ? { root: entry, library } : entry
    const base = folderOf(prior)
    const key = folderKey(base)
    if (prior.library !== library || seen.has(key)) continue
    seen.add(key)
    places.push({ base, former: prior })
  }
  return places
}
export async function formerState(files: FolderFiles, place: Place) {
  const prior = place.former!
  try {
    if (prior.blocked || (await olderLibrary(prior.root))) return 'older'
    if (prior.partial) {
      if ((await numberOf(place.base)) !== prior.partial.place) return 'other'
    } else {
      const info = await lstat(place.base)
      if (!info.isDirectory()) return 'unreadable'
    }
    const state = await inspectFolder(files, place.base, prior.library)
    if (prior.partial && !sameFolder(place.base, prior.partial.place)) return 'other'
    if (state.kind === 'arriving') {
      const entries = await files.list(place.base)
      if (entries && !entries.some((e) => e.name === 'vault.json')) return 'none'
    }
    return state.kind
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
  }
}
export function readableFormer(state: Awaited<ReturnType<typeof formerState>>) {
  return state === 'ours' || state === 'none'
}
export async function placesOf(
  root: string,
  former: FormerPlaces,
  library: string,
  unavailable?: () => void
): Promise<readonly Place[]> {
  const files = createDiskFiles()
  const places: Place[] = []
  for (const place of locations(root, former, library)) {
    const state = place.former
      ? await formerState(files, place)
      : (await inspectVault(files, root, library)).kind
    if (state === 'ours') places.push(place.former ? place : { base: place.base })
    else if (!place.former) return []
    else if (state === 'unreadable') unavailable?.()
  }
  return places
}
export function contentFolder(
  place: Place,
  home: 'images' | 'recordings' | 'read-aloud' | 'dictionaries'
) {
  return path.join(place.base, home)
}

// A junction or an alias of the live library must never be treated as a
// second tree whose files can be taken.
export async function separate(former: string, current: string) {
  try {
    const a = await lstat(former, { bigint: true })
    const b = await lstat(current, { bigint: true })
    return (
      a.isDirectory() &&
      b.isDirectory() &&
      !!a.ino &&
      !!b.ino &&
      (a.dev !== b.dev || a.ino !== b.ino)
    )
  } catch {
    return false
  }
}

// A negative lookup can authorize a purchase. It needs the same complete
// set of locations before and after looking for the bytes.
export async function contentPlaces(root: string, former: FormerPlaces, library: string) {
  let complete = true
  const read = () =>
    placesOf(root, former, library, () => {
      complete = false
    })
  const locations = await read()
  return {
    locations,
    async unchanged() {
      if (!locations.length || !complete) return false
      const now = await read()
      return (
        complete &&
        locations.length === now.length &&
        locations.every((place, i) => place.base === now[i].base)
      )
    }
  }
}
