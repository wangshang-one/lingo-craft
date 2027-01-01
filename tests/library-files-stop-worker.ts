import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import type { ImportStep } from '../src/main/folder/imports'
import { Computer, World } from './folder-support'
import { quietProgress, streamedDigest, usingFiles } from './library-files-support'

export interface ImportWork {
  directory: string
  root: string
  device: string
  source: string
  stop?: ImportStep
  resume?: boolean
  expectedDigest?: string
}

async function run() {
  const work = JSON.parse(await readFile(process.argv[2], 'utf8')) as ImportWork
  const world = new World(work.directory, 4189)
  const computer = new Computer(world, 'worker', work.directory, work.device, work.root)
  await computer.open()
  try {
    await usingFiles(
      computer,
      async ({ imports }) => {
        const peakBefore = process.resourceUsage().maxRSS
        const report = work.resume
          ? await imports.resume()
          : await imports.start([{ source: work.source }], quietProgress)
        assert.equal(
          work.stop,
          undefined,
          'the import never reached the point where it had to be killed'
        )
        assert.equal(report.done.length, 1, JSON.stringify(report))
        assert.deepEqual(report.problems, [])
        const asset = computer.resources.find(report.done[0].assetId)
        assert.ok(asset)
        const published = computer.part(asset.relativePath)
        assert.equal(asset.fingerprint, work.expectedDigest)
        assert.equal(await streamedDigest(published), work.expectedDigest)
        assert.equal(await streamedDigest(work.source), work.expectedDigest)
        assert.equal((await stat(published)).size, (await stat(work.source)).size)
        assert.ok(
          process.resourceUsage().maxRSS - peakBefore < 96 * 1024,
          'less than 96 MiB additional peak RSS for a 128 MiB file'
        )
      },
      {
        async step(step, source) {
          if (step !== work.stop) return
          assert.equal(source, work.source)
          process.stdout.write(JSON.stringify({ stop: step }) + '\n')
          // Keep this process and the real handles alive until the parent kills it.
          await new Promise<void>(() => {
            setInterval(() => {}, 60_000)
          })
        }
      }
    )
  } finally {
    computer.close()
  }
}

void run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
