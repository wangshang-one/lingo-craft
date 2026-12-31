import path from 'node:path'
import { part } from '../folder'
import {
  fsync,
  lstat,
  lstatSync,
  readdir,
  readlink,
  realpath,
  rmdir,
  unlink,
  useFile
} from './disk'

const number = '(?:0|[1-9][0-9]{0,8})'
const version = new RegExp(`^${number}\\.${number}\\.${number}$`)
export const isVersion = (text: string) => version.test(text)

export function isHigher(one: string, other: string): boolean {
  const [a, b] = [one, other].map((text) => text.split('.').map(Number))
  const at = a.findIndex((value, index) => value !== b[index])
  return at >= 0 && a[at] > b[at]
}

// The version of a folder app-<version>.
export function versionOf(name: string): string | null {
  return name.startsWith('app-') && isVersion(name.slice(4)) ? name.slice(4) : null
}

export function programOf(executable: string): string | null {
  const folder = path.dirname(executable)
  const program = path.dirname(folder)
  if (path.extname(executable).toLowerCase() !== '.exe' || !versionOf(path.basename(folder)))
    return null
  try {
    return lstatSync(path.join(program, 'Update.exe')).isFile() ? program : null
  } catch {
    return null
  }
}

async function realPath(file: string, links = 0): Promise<string> {
  const at = path.resolve(file)
  try {
    return await realpath(at)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  // A link can lead to a place where nothing is yet.
  const target = links < 40 ? await readlink(at).catch(() => null) : null
  if (target !== null) return realPath(path.resolve(path.dirname(at), target), links + 1)
  const above = path.dirname(at)
  return above === at ? at : path.join(await realPath(above, links), path.basename(at))
}

export async function liesIn(folder: string, program: string): Promise<boolean> {
  const inside = path.relative(await realPath(program), await realPath(folder))
  return !path.isAbsolute(inside) && inside.split(path.sep)[0] !== '..'
}

// Rejects when a part cannot be read. A link is no folder to lstat, so none is followed.
async function holdsData(folder: string, ended: AbortSignal): Promise<boolean> {
  for (const name of await readdir(folder)) {
    ended.throwIfAborted()
    const file = path.join(folder, name)
    if (!(await lstat(file)).isDirectory()) continue
    if (name.toLowerCase() === part.toLowerCase() || (await holdsData(file, ended))) return true
  }
  return false
}
async function erase(file: string, ended: AbortSignal): Promise<void> {
  if (ended.aborted) return
  try {
    if (!(await lstat(file)).isDirectory()) return await unlink(file)
    for (const name of await readdir(file)) await erase(path.join(file, name), ended)
    if (!ended.aborted) await rmdir(file)
  } catch {
    // In use: it stays until the next start.
  }
}
// The only deletion of an update. A folder in which data of the user lies, or that cannot be read
// to its end, is left whole; a link in its place is no folder. Never rejects.
export async function deleteFolder(folder: string, ended: AbortSignal): Promise<void> {
  if (ended.aborted) return
  try {
    if (!(await lstat(folder)).isDirectory() || (await holdsData(folder, ended))) return
  } catch {
    return
  }
  await erase(folder, ended)
}

export async function flushFolder(
  folder: string,
  ended: AbortSignal,
  flushed: () => Promise<void> // after each file
): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    ended.throwIfAborted()
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) await flushFolder(file, ended, flushed)
    else if (entry.isFile()) {
      await useFile(file, 'r+', ended, (opened) => fsync(opened))
      await flushed()
    }
  }
  // Windows does not let every folder be flushed.
  await useFile(folder, 'r+', ended, (opened) => fsync(opened)).catch(() => ended.throwIfAborted())
}
