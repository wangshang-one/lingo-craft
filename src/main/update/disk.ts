import * as node from 'node:fs'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

// To node:fs in Electron an archive (app.asar) is a folder. Here it is the file that it is: it is
// flushed and deleted. original-fs has the functions as Node made them.
const files: typeof node = process.versions.electron
  ? createRequire(__filename)('original-fs')
  : node

export const { lstatSync, readdirSync } = files
export const lstat = promisify(files.lstat)
export const readdir = promisify(files.readdir)
export const readlink = promisify(files.readlink)
export const mkdir = promisify(files.mkdir)
export const rename = promisify(files.rename)
export const unlink = promisify(files.unlink)
export const rmdir = promisify(files.rmdir)
export const read = promisify(files.read)
export const writeFile = promisify(files.writeFile)
export const fsync = promisify(files.fsync)
const open = promisify(files.open)
const close = promisify(files.close)

const byLinks = promisify(files.realpath)
export function realpath(file: string): Promise<string> {
  return new Promise<string>((resolve, reject) =>
    files.realpath.native(file, (error, found) => (error ? reject(error) : resolve(found)))
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw error
    return byLinks(file) // some drives cannot say the final name of a path
  })
}

// Once the program ends nothing is begun any more, not even the closing of this file: the closing
// of the program takes a request to the disk for one that hangs. Windows closes what is open.
export async function useFile<T>(
  file: string,
  flags: string,
  ended: AbortSignal,
  use: (opened: number) => Promise<T>
): Promise<T> {
  ended.throwIfAborted()
  const opened = await open(file, flags)
  try {
    ended.throwIfAborted()
    return await use(opened)
  } finally {
    if (!ended.aborted) await close(opened)
  }
}
