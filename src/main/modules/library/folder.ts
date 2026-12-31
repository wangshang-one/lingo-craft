import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// The app's own hidden folder inside the source folder (0074). The scanner skips
// dot-folders, so nothing in here is ever offered for registration.
export const APP_FOLDER = '.lingo-craft'

export type FolderBinding = 'bound' | 'other_library' | 'invalid_marker'

// Binds a source folder to one library: the first library to use it writes a marker;
// a folder already bound to another library is refused, so two accounts never mix.
// User files are never touched; only <folder>/.lingo-craft/library.json is written.
export async function bindLibraryFolder(root: string, libraryId: string): Promise<FolderBinding> {
  const marker = path.join(root, APP_FOLDER, 'library.json')
  let text: string | null = null
  try {
    text = await readFile(marker, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (text !== null) {
    try {
      const value: unknown = JSON.parse(text)
      if (value && typeof value === 'object' && 'libraryId' in value)
        return value.libraryId === libraryId ? 'bound' : 'other_library'
    } catch {
      // Fall through.
    }
    return 'invalid_marker'
  }
  await mkdir(path.dirname(marker), { recursive: true })
  const temporary = `${marker}.${randomUUID()}.tmp`
  try {
    await writeFile(
      temporary,
      JSON.stringify({ app: 'Lingo Craft', markerVersion: 1, libraryId }, null, 2),
      { encoding: 'utf8', flag: 'wx' }
    )
    await rename(temporary, marker)
  } finally {
    await rm(temporary, { force: true })
  }
  return 'bound'
}
