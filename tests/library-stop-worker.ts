import assert from 'node:assert/strict'
import { readFileSync, writeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  convertVault,
  createDiskFiles,
  startVault,
  type DiskStep,
  type FolderFiles
} from '../src/main/folder'
import { Computer, World, isMovePublication, withDiskFaults } from './folder-support'
import { confirmedDrive, libraryAt } from './library-support'

export type StopPoint = {
  readonly kind: 'marker' | 'marker copy' | 'log' | 'note' | 'content' | 'source' | 'second source'
  readonly step:
    DiskStep | 'before take' | 'partial copy' | 'publication' | 'layout-checked' | 'layout-written'
  readonly noLinks?: true
}

export interface StopWork {
  directory: string
  root: string
  library: string
  device: string
  stop: StopPoint
  note: string
  content: string
  sources: readonly string[]
}

async function run() {
  const work = JSON.parse(await readFile(process.argv[2], 'utf8')) as StopWork
  const world = new World(path.dirname(work.directory), 19249)
  const a = new Computer(world, 'interrupted computer', work.directory, work.device, work.root)
  await a.open(undefined, work.library)
  try {
    const { stop } = work
    const taken: string[] = []
    const interrupt = (step: StopPoint['step'], file: string): never => {
      writeSync(1, JSON.stringify({ step, file, taken }) + '\n')
      // Terminate before promises, finally blocks or the database can acknowledge the call.
      process.exit(73)
    }
    const files = createDiskFiles((step, file) => {
      if (step === 'taken' && work.sources.includes(file) && !taken.includes(file)) taken.push(file)
      if (
        stop.step === 'publication' &&
        ((file === work.content && (step === 'renamed' || isMovePublication(step))) ||
          (stop.kind === 'marker copy' &&
            path.basename(file) === 'vault.json' &&
            isMovePublication(step)))
      )
        interrupt('publication', file)
      if (stop.kind === 'marker' && file === a.part('vault.json')) {
        // For the pre-correction path, stop at the corresponding point in the rename.
        if (stop.step === 'layout-checked' && step === 'flushed') interrupt(stop.step, file)
        if (stop.step === 'layout-written' && step === 'renamed') interrupt(stop.step, file)
      }
      if (step !== stop.step) return
      const matched = {
        marker: file === a.part('vault.json'),
        'marker copy': path.basename(file) === 'vault.json',
        log: path.dirname(file) === a.part('settings') && file.endsWith('.jsonl'),
        note: path.dirname(file) === a.part(`notes/${work.note}`),
        content: file === work.content,
        source: file === work.sources[0],
        'second source': taken.length === 2 && file === taken[1]
      }
      if (matched[stop.kind]) interrupt(step, file)
    })
    const wrapped: FolderFiles = {
      ...files,
      async take(file, may) {
        if (stop.step === 'before take' && file === work.sources[0]) {
          assert.deepEqual(readFileSync(work.content), readFileSync(file))
          interrupt('before take', file)
        }
        return files.take(file, may)
      }
    }
    if (stop.kind === 'marker copy') {
      // An empty second root exercises publication without hard links.
      const empty = path.join(work.directory, 'exclusive marker fallback')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(empty)
      await withDiskFaults({ noLinks: true }, async () => {
        await startVault(wrapped, empty, work.library)
      })
    } else {
      assert.equal(await convertVault(wrapped, work.root, work.library), true)
      const folder = libraryAt(a, [], confirmedDrive, wrapped)
      const cut = stop.step === 'partial copy'
      await withDiskFaults(
        {
          noLinks: stop.noLinks,
          cutTemporary: cut,
          copyIsCut: (file) => {
            const target = work.content.split(path.sep).join('/')
            if (stop.step === 'publication') return file === target
            return (
              cut &&
              path.posix.dirname(file) === path.posix.dirname(target) &&
              path.posix.basename(file).startsWith(`.~${path.posix.basename(target)}.`)
            )
          },
          afterCut: (file) => interrupt(stop.step, file)
        },
        async () => {
          for (let count = 0; count < 4; count++) await folder.pass({ full: true })
        }
      )
    }
    assert.fail(`the worker never reached ${stop.kind}: ${stop.step}`)
  } finally {
    a.close()
  }
}

void run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
