import { readMarker } from './windows'
import { LAYOUT, PART, isWritten, isHome, libraryRoot } from '../folder/layout'
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { entryOfSync } from '../cloud-entry'

// What Windows says of the files in the program's part (0136, package 4b). It runs in a thread
// of its own, opens only the marker and changes nothing.
export type Answer = 'confirmed' | 'unconfirmed' | 'gone' | 'unknown'
export interface System {
  drive(root: string): { name: string | null; place?: string } | null // null: in no cloud drive, or Windows does not say
  online?(file: string): boolean
  ask(file: string): Answer // absolute path; opens no content
}
export interface Finding {
  name: string | null
  files: string[] // unconfirmed, relative to the root, with "/"
  place: string // the directory of the part that was read, the same before and after
}

// Which directory lies at the path of the program's part now. Throws when it is not there.
export function placeOf(root: string): string {
  const { dev, ino } = statSync(libraryRoot(root), { bigint: true })
  return dev + ':' + ino
}

const MARKER = 'vault.json'

class Stop extends Error {
  constructor(readonly result: 'again' | null) {
    super('The look ends')
  }
}

// 'again': something went away or the part became another directory during the look; null: unknown.
export function look(
  system: System,
  root: string,
  library: string,
  only?: readonly string[]
): Finding | 'again' | null {
  const files: string[] = []
  function ask(name: string) {
    const answer = system.ask(path.join(root, name))
    if (answer === 'gone') throw new Stop('again')
    if (answer === 'unknown') throw new Stop(null)
    if (answer === 'unconfirmed') files.push(name)
  }
  // Its parent has just named it. The root itself was named by nobody.
  const failed = (error: unknown, named: boolean) =>
    new Stop(named && (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'again' : null)
  function walk(directory: string) {
    let entries
    try {
      entries = readdirSync(path.join(root, directory), { withFileTypes: true })
    } catch (error) {
      throw failed(error, !!directory)
    }
    for (const entry of entries) {
      const name = directory + '/' + entry.name
      const relative = name.slice(PART.length + 1)
      const written = isWritten(relative)
      const deeper = isHome(relative)
      if (!written && !deeper) continue
      let found
      try {
        found = entryOfSync(path.join(root, directory), entry)
      } catch (error) {
        throw failed(error, true)
      }
      // A real link or something else under a name of ours: the list is not complete.
      if (!found.isFile() && !found.isDirectory()) throw new Stop(null)
      if (found.isFile() && written) ask(name)
      if (found.isDirectory() && deeper) walk(name)
    }
  }
  function stands(named: boolean) {
    try {
      return placeOf(root)
    } catch (error) {
      throw failed(error, named)
    }
  }

  try {
    const place = stands(false)
    const drive = system.drive(root)
    if (!drive) return null
    if (only) for (const name of only) ask(name)
    else {
      if (!lstatSync(libraryRoot(root)).isDirectory()) return null
      const marker = path.join(libraryRoot(root), MARKER)
      let matches = false
      try {
        if (!lstatSync(marker).isFile()) return null
        const vault = JSON.parse(
          process.platform === 'win32' ? readMarker(marker) : readFileSync(marker, 'utf8')
        )
        matches = vault?.layout === LAYOUT && vault.library === library
      } catch {
        return null
      }
      if (matches) walk(PART)
      ask(PART + '/' + MARKER)
      if (!matches) return null
    }
    if (stands(true) !== place) return 'again'
    return { name: drive.name, files, place }
  } catch (error) {
    if (error instanceof Stop) return error.result
    throw error
  }
}
