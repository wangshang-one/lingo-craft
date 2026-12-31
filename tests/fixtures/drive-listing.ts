import assert from 'node:assert/strict'
import fs, { type Dirent } from 'node:fs'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { registerTestDrive } from './drive-cloud-root'

// Reproduce just the Dirent/Stats disagreement measured on Windows. File contents,
// identity, directory layout, reads and writes all remain those of the real temp disk.
export async function fixtureLinks(root: string, files: readonly string[], native: boolean) {
  if (native) {
    const drive = await registerTestDrive(root)
    try {
      for (const file of files) {
        drive.mark(file)
        const entry = fs
          .readdirSync(path.dirname(file), { withFileTypes: true })
          .find(({ name }) => name === path.basename(file))
        assert.ok(
          entry?.isSymbolicLink(),
          'the native fixture must reproduce the misleading Dirent: ' + file
        )
        assert.ok(fs.lstatSync(file).isFile())
      }
      return () => drive.dispose()
    } catch (error) {
      drive.dispose()
      throw error
    }
  }
  const selected = new Set(files.map((file) => path.resolve(file).toLowerCase()))
  const decorate = (directory: unknown, entry: string | Buffer | Dirent<string | Buffer>) => {
    if (
      typeof directory !== 'string' ||
      typeof entry === 'string' ||
      Buffer.isBuffer(entry) ||
      typeof entry.name !== 'string' ||
      !selected.has(path.resolve(directory, entry.name).toLowerCase())
    )
      return entry
    return Object.assign(Object.create(entry) as Dirent, {
      isFile: () => false,
      isDirectory: () => false,
      isSymbolicLink: () => true
    })
  }
  const { readdirSync } = fs
  const { readdir, opendir } = disk
  fs.readdirSync = new Proxy(readdirSync, {
    apply(target, receiver, args) {
      const entries = Reflect.apply(target, receiver, args) as (
        string | Buffer | Dirent<string | Buffer>
      )[]
      return entries.map((entry) => decorate(args[0], entry))
    }
  })
  disk.readdir = new Proxy(readdir, {
    async apply(target, receiver, args) {
      const entries = (await Reflect.apply(target, receiver, args)) as (
        string | Buffer | Dirent<string | Buffer>
      )[]
      return entries.map((entry) => decorate(args[0], entry))
    }
  })
  disk.opendir = async (...args) => {
    const dir = await opendir(...args)
    const original = dir[Symbol.asyncIterator].bind(dir)
    dir[Symbol.asyncIterator] = async function* () {
      for await (const entry of { [Symbol.asyncIterator]: original })
        yield decorate(args[0], entry) as Dirent
      return undefined
    }
    return dir
  }
  syncBuiltinESMExports()
  return () => {
    fs.readdirSync = readdirSync
    disk.readdir = readdir
    disk.opendir = opendir
    syncBuiltinESMExports()
  }
}
