import { lstatSync, type Dirent, type Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import path from 'node:path'

// Node lists a file that the cloud drive has taken over, in a directory that it has not, as a
// link, but lstat calls it a file. Whoever lists a folder that a drive can hold asks here what
// a listed link is. A real link stays one.
export async function entryOf(directory: string, entry: Dirent): Promise<Dirent | Stats> {
  return entry.isSymbolicLink() ? lstat(path.join(directory, entry.name)) : entry
}
export function entryOfSync(directory: string, entry: Dirent): Dirent | Stats {
  return entry.isSymbolicLink() ? lstatSync(path.join(directory, entry.name)) : entry
}
