import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { System } from '../src/main/drive/look'
import { createFolderStore } from '../src/main/database/folder-store'
import { createDiskFiles, createFolder, type FolderFiles } from '../src/main/folder'
import {
  PART,
  lineText,
  noteFileText,
  put,
  type Computer,
  type LineInput,
  type NoteFileInput
} from './folder-support'

export const digestOfBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const folderPath = (root: string, ...names: string[]) => path.join(root, PART, ...names)
export const legacyPath = (root: string, library: string, file = '') =>
  folderPath(root, library, file)
export const marker = (root: string, library: string, layout: 1 | 2) =>
  put(folderPath(root, 'vault.json'), JSON.stringify({ layout, library }))

// The old envelope does not carry the UUID of its library. Its checksum is made anew
// by the fixture writer from one-folder-interface.md, never by the code being tested.
export const legacyLine = (line: LineInput) => lineText({ ...line, library: undefined })
export const legacyNote = (note: NoteFileInput) => noteFileText({ ...note, library: undefined })

export const confirmedDrive: System = {
  drive: () => ({ name: 'Fixture Drive' }),
  ask: () => 'confirmed'
}

export function libraryAt(
  computer: Computer,
  former: readonly string[] = [],
  drive?: System | null,
  files: FolderFiles = createDiskFiles(),
  understood?: Readonly<Record<string, number>>
) {
  return createFolder({
    root: computer.root,
    former,
    ...(drive === undefined ? {} : { drive }),
    files,
    store: createFolderStore(computer.engine, {
      now: computer.now,
      newId: computer.world.newId,
      understood
    }),
    now: computer.now,
    images: path.join(computer.directory, 'objects'),
    speech: path.join(computer.directory, 'speech')
  })
}

export async function bytesAt(file: string): Promise<Buffer | null> {
  return readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

export async function unchanged(file: string, bytes: string | Uint8Array) {
  assert.deepEqual(await bytesAt(file), Buffer.from(bytes), file)
}
