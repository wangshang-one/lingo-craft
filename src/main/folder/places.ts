import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { createDiskFiles, inspectVault, uuid } from './disk'
import { libraryRoot } from './layout'
export interface Place {
  readonly base: string
  readonly layout: 1 | 2
}
export type Former = Place
export function locations(root: string, former: readonly string[], library: string) {
  if (!uuid.test(library)) throw Error('Invalid library')
  const seen = new Set<string>()
  return [root, ...former].flatMap((dir) => {
    const base = libraryRoot(path.resolve(dir))
    const key = process.platform === 'win32' ? base.toLowerCase() : base
    if (seen.has(key)) return []
    seen.add(key)
    return [
      {
        root: dir,
        current: { base, layout: 2 as const },
        legacy: { base: path.join(base, library), layout: 1 as const }
      }
    ]
  })
}
export async function placesOf(
  root: string,
  former: readonly string[],
  library: string,
  unavailable?: () => void
): Promise<readonly Place[]> {
  const files = createDiskFiles()
  const places: Place[] = []
  for (const place of locations(root, former, library)) {
    const state = await inspectVault(files, place.root, library)
    if (state.kind === 'ours' || state.kind === 'older') places.push(place.current, place.legacy)
    else if (place.root === root) return []
    else if (state.kind === 'unreadable') unavailable?.()
  }
  return places
}
export function contentFolder(
  place: Place,
  home: 'images' | 'recordings' | 'read-aloud' | 'dictionaries'
) {
  return path.join(place.base, place.layout === 1 && home === 'read-aloud' ? 'speech' : home)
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
export async function contentPlaces(root: string, former: readonly string[], library: string) {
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
        locations.every((place, i) => place.base === now[i].base && place.layout === now[i].layout)
      )
    }
  }
}
