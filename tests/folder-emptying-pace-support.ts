import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createFolderStore } from '../src/main/database/folder-store'
import type { Answer } from '../src/main/drive/look'
import { createDiskFiles, createFolder, type PassReport } from '../src/main/folder'
import { put, type World } from './folder-support'
import { digestOfBytes, folderPath, marker } from './library-support'
import { mp3 } from './read-aloud-fixture'

export const windows = { skip: process.platform !== 'win32' }
export const order = { full: true, release: true }
export function counts(report: PassReport, old: string) {
  const found = report.former.find(({ place }) => place === folderPath(old))
  return [found?.left ?? 0, found?.waiting ?? 0, found?.returned ?? 0]
}

export function sound(old: string, live: string, seed: number) {
  const bytes = mp3(seed)
  const key = String(seed).padStart(64, '0')
  const relative = `read-aloud/${key}.${digestOfBytes(bytes)}.mp3`
  return { bytes, relative, source: folderPath(old, relative), target: folderPath(live, relative) }
}

export async function emptyingFixture(world: World) {
  const computer = await world.computer('Current')
  const old = path.join(world.directory, 'Former')
  computer.createNote('題', 'A settled note makes unnecessary settling observable.')
  computer.saveWord('先')
  await computer.pass({ full: true })
  const item = (await computer.content()).lines.find(({ kind }) => kind === 'language-entry')
  assert.ok(item)
  const target = computer.part(item.file)
  const bytes = await readFile(target)
  const source = folderPath(old, item.file)
  await marker(old, computer.libraryId, 2)
  await put(source, bytes)

  // Stand in for the monotonic clock to reach deadlines without waiting, and for the
  // drive to control confirmation and races without a running provider.
  const clock = { time: 1_000, settleCost: 0 }
  const calls = { settle: 0, drive: 0, asked: [] as string[], reads: [] as string[] }
  const disk = createDiskFiles()
  const store = createFolderStore(computer.engine, { newId: world.newId, now: computer.now })
  const control = {
    answer: null as Answer | null,
    list: disk.list,
    asked: (_file: string) => {},
    settle: () => {}
  }
  const files = {
    ...disk,
    list: (directory: string) => control.list(directory),
    read(file: string) {
      calls.reads.push(file)
      return disk.read(file)
    }
  }
  const options: Parameters<typeof createFolder>[0] = {
    root: computer.root,
    former: [old],
    now: computer.now,
    elapsed: () => clock.time,
    files,
    store: {
      ...store,
      settle(...args) {
        calls.settle++
        clock.time += clock.settleCost
        clock.settleCost = 0
        control.settle()
        return store.settle(...args)
      }
    },
    drive: {
      drive() {
        calls.drive++
        return control.answer === null ? null : { name: 'Fixture Drive' }
      },
      ask(file) {
        calls.asked.push(file)
        control.asked(file)
        return control.answer ?? 'unknown'
      }
    }
  }
  function clear() {
    calls.settle = 0
    calls.drive = 0
    calls.asked.length = 0
    calls.reads.length = 0
  }
  return { computer, old, source, target, bytes, clock, calls, clear, control, options, disk }
}
