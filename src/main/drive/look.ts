import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { entryOfSync } from '../cloud-entry'

// What Windows says of the files in the program's part (0136, package 4b). It runs in a thread
// of its own, opens no content and changes nothing.
export type Answer = 'confirmed' | 'unconfirmed' | 'gone' | 'unknown'
export interface System {
  drive(root: string): { name: string | null } | null // null: in no cloud drive, or Windows does not say
  ask(file: string): Answer // absolute path; opens no content
}
export interface Finding {
  name: string | null
  files: string[] // unconfirmed, relative to the root, with "/"
  place: string // the directory of the part that was read, the same before and after
}

const PART = 'Lingo Craft'
// Which directory lies at the path of the program's part now. Throws when it is not there.
export function placeOf(root: string): string {
  const { dev, ino } = statSync(path.join(root, PART), { bigint: true })
  return dev + ':' + ino
}

const exactly = (name: string) => ({ test: (other: string) => other === name })
type Name = Pick<RegExp, 'test'>
// The program reads and writes on ids in capital letters too.
const ID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
const DIGEST = '[0-9a-f]{64}'
const id = RegExp(`^${ID}$`)
// The finished files that the program writes, by place and name. Everything else is the
// user's, the drive's or not finished, and gives no lasting warning.
const WRITTEN: readonly (readonly Name[])[] = [
  [exactly('records'), id, /^\d{4}-\d{2}\.jsonl$/],
  [exactly('notes'), id, RegExp(`^${ID}\\.json$`)],
  [exactly('recordings'), RegExp(`^${ID}(?:\\.${ID})?\\.wav$`)],
  [exactly('recordings'), exactly('kept'), RegExp(`^${ID}\\.${ID}\\.wav$`)],
  [exactly('speech'), RegExp(`^${DIGEST}\\.${DIGEST}\\.mp3$`)],
  [exactly('images'), RegExp(`^${DIGEST}\\.(?:png|jpg|webp)$`)],
  [exactly('dictionaries'), /^[A-Za-z0-9-]{1,64}$/, RegExp(`^${DIGEST}\\.(?:mdx|mdd|css)$`)]
]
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
  function walk(directory: string, written: readonly (readonly Name[])[]) {
    let entries
    try {
      entries = readdirSync(path.join(root, directory), { withFileTypes: true })
    } catch (error) {
      throw failed(error, !!directory)
    }
    for (const entry of entries) {
      const below = written
        .filter(([name]) => name!.test(entry.name))
        .map((names) => names.slice(1))
      if (!below.length) continue
      let found
      try {
        found = entryOfSync(path.join(root, directory), entry)
      } catch (error) {
        throw failed(error, true)
      }
      // A real link or something else under a name of ours: the list is not complete.
      if (!found.isFile() && !found.isDirectory()) throw new Stop(null)
      const name = directory ? directory + '/' + entry.name : entry.name
      if (found.isFile() && below.some((names) => !names.length)) {
        ask(name)
      }
      const deeper = below.filter((names) => names.length)
      if (found.isDirectory() && deeper.length) {
        if (entry.name === library) here = true
        walk(name, deeper)
      }
    }
  }
  function stands(named: boolean) {
    try {
      return placeOf(root)
    } catch (error) {
      throw failed(error, named)
    }
  }
  let here = false
  try {
    const place = stands(false)
    const drive = system.drive(root)
    if (!drive) return null
    if (only) for (const name of only) ask(name)
    else {
      const part = exactly(PART)
      const own = exactly(library)
      walk('', [[part, exactly(MARKER)], ...WRITTEN.map((names) => [part, own, ...names])])
      // Nothing can be said of a library that is not here.
      if (!here) return null
    }
    if (stands(true) !== place) return 'again'
    return { name: drive.name, files, place }
  } catch (error) {
    if (error instanceof Stop) return error.result
    throw error
  }
}
