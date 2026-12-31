import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createUpdater, unpackWithTar, type UpdateParts, type UpdateStep } from '../src/main/update'
import {
  assetAddress,
  ask,
  beginPackage,
  childRun,
  digest,
  executable,
  githubRelease,
  hasPartialPackage,
  holdWindowsPath,
  installedIn,
  inTemp,
  inventory,
  latestPath,
  newest,
  packageFile,
  partsFor,
  putFiles,
  running,
  serve,
  systemTar,
  tagged,
  until,
  updatedFiles,
  zipIn
} from './update-fixture'

async function withRelease(
  check: (
    root: string,
    program: string,
    feed: string,
    before: Map<string, string>,
    whole: Map<string, string>,
    requests: string[]
  ) => Promise<void>,
  files: Readonly<Record<string, string | Buffer>> = updatedFiles,
  store = false
) {
  await inTemp(async (root) => {
    const program = await installedIn(root)
    const before = await inventory(path.join(program, 'app-' + running))
    const bytes = await zipIn(root, files, store)
    const whole = await inventory(path.join(root, 'package-source'))
    const list = JSON.stringify({
      version: newest,
      size: bytes.length,
      sha512: digest(bytes),
      extra: true
    })
    await serve(githubRelease(bytes, { list }), (feed, requests) =>
      check(root, program, feed, before, whole, requests)
    )
  })
}

async function highest(program: string, version: string, contents: Map<string, string>) {
  const versions = (await readdir(program, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^app-\d+\.\d+\.\d+$/.test(entry.name))
    .map((entry) => entry.name.slice(4).split('.').map(Number))
    .sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])
  assert.equal(versions[0]?.join('.'), version, 'the starter still selects a known version')
  assert.deepEqual(
    await inventory(path.join(program, 'app-' + version)),
    contents,
    'the selected version contains the whole program'
  )
}

async function nextLook(
  program: string,
  feed: string,
  whole: Map<string, string>,
  hooks: Partial<Pick<UpdateParts, 'ask' | 'unpack'>> = {}
) {
  const updater = createUpdater({ ...partsFor(program, feed), ...hooks })
  try {
    assert.deepEqual(await updater.look(), { kind: 'ready', version: newest })
    assert.equal(updater.ready(), newest)
    await highest(program, newest, whole)
  } finally {
    updater.stop()
  }
}

function stopAt(
  program: string,
  feed: string,
  step: UpdateStep | 'live-tar' | 'receiving' | `flush:${string}`
) {
  const child = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(require.resolve('tsx')).href,
      path.join(__dirname, 'update-process.ts'),
      program,
      feed,
      step
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const run = childRun(child)
  return {
    ...run,
    async reached() {
      let place: { at: string; archive?: string; folder?: string } | undefined
      await until('the update did not reach ' + step, () => {
        const line = run
          .stdout()
          .split(/\r?\n/)
          .slice(0, -1)
          .find((line) => line.startsWith('{"at":'))
        if (line) {
          place = JSON.parse(line)
          return true
        }
        assert.ok(run.alive(), run.output())
        return false
      })
      assert.equal(place?.at, step)
      assert.ok(run.alive(), 'the update is held at the requested step')
      return place
    }
  }
}

for (const fault of ['ok', 'omitted', '1', 'last'] as const) {
  test('U2 real file flush before publishing: ' + fault, () =>
    withRelease(
      async (_root, program, feed, before, whole) => {
        const files = [...whole].filter(([, kind]) => kind !== 'directory').map(([name]) => name)
        const run = stopAt(program, feed, `flush:${fault === 'last' ? files.length : fault}`)
        try {
          await until('the flush probe did not finish', () => !run.alive())
          if (fault === 'omitted') {
            await assert.rejects(run.success(), /no real fsync before publishing/)
          } else {
            await run.success()
          }
          const report = JSON.parse(run.stdout().trim()) as {
            attempts: string[]
            publishing?: string[]
          }
          if (fault === 'ok') {
            assert.deepEqual(report.publishing?.sort(), files.sort())
            await highest(program, newest, whole)
          } else {
            const attempts = fault === '1' ? 1 : files.length
            assert.equal(report.attempts.length, attempts, 'the selected file flush was reached')
            if (attempts === files.length)
              assert.deepEqual(
                report.attempts.sort(),
                files.map((name) => path.basename(name)).sort()
              )
            await highest(program, running, before)
            await assert.rejects(lstat(path.join(program, 'app-' + newest)), { code: 'ENOENT' })
            await nextLook(program, feed, whole)
          }
        } finally {
          await run.kill()
        }
      },
      {
        ...updatedFiles,
        'resources/worker.js': 'worker code',
        'resources/schemas/version.json': '{}'
      }
    )
  )
}

test('U3 the recorded GitHub redirects are followed byte for byte and publish the complete new version', () =>
  withRelease(async (_root, program, feed, _before, whole, requests) => {
    const asked: string[] = []
    const locations: string[] = []
    await nextLook(program, feed, whole, {
      ask: async (address: string, signal: AbortSignal) => {
        asked.push(address)
        const response = await ask(address, signal)
        if (response.location) locations.push(response.location)
        return response
      }
    })
    assert.deepEqual(requests, [
      latestPath,
      tagged('v' + newest, 'latest.json'),
      assetAddress('latest.json'),
      tagged('v' + newest, packageFile(newest)),
      assetAddress(packageFile(newest))
    ])
    assert.equal(locations.length, 3, 'the recorded redirect chain was used')
    assert.equal(asked.at(-1), locations.at(-1), 'the asset URL is passed through verbatim')
    assert.ok(
      locations.at(-1)?.endsWith(requests.at(-1)!),
      'the raw HTTP request target matches Location'
    )
  }))

for (const defect of ['bad CRC after the executable', 'no executable'] as const) {
  test('U3 real tar package with ' + defect + ' is refused and a good package still works', () =>
    withRelease(async (root, program, goodFeed, before, whole) => {
      const fixture = path.join(root, 'bad-package')
      const late = 'these stored bytes belong to the second file'
      const bad =
        defect === 'no executable'
          ? await zipIn(fixture, { 'resources/app.asar': 'whole resources' })
          : await zipIn(
              fixture,
              { [executable]: 'first executable extracted by tar', 'later.bin': late },
              true
            )
      if (defect === 'bad CRC after the executable') {
        const offset = bad.indexOf(late)
        assert.ok(offset >= 0, 'the second ZIP entry is stored verbatim')
        bad[offset] ^= 1
        // Prove the fixture reaches a real extraction failure after writing the program.
        const archive = path.join(fixture, 'corrupt.zip')
        const witness = path.join(fixture, 'witness')
        await writeFile(archive, bad)
        await mkdir(witness)
        await assert.rejects(
          promisify(execFile)(systemTar(), ['-x', '-f', archive, '-C', witness], {
            windowsHide: true,
            timeout: 15_000
          }),
          (error: unknown) => typeof (error as { code?: unknown }).code === 'number'
        )
        assert.equal(
          await readFile(path.join(witness, executable), 'utf8'),
          'first executable extracted by tar'
        )
      }
      await serve(githubRelease(bad), async (feed) => {
        let compared = false
        const updater = createUpdater({
          ...partsFor(program, feed),
          step: async (at: UpdateStep) => {
            if (at === 'compared') compared = true
          }
        })
        try {
          assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'damaged' })
          assert.ok(compared, 'the exact size and SHA-512 passed before extraction')
          assert.equal(updater.ready(), null)
          await highest(program, running, before)
          await assert.rejects(lstat(path.join(program, 'app-' + newest)), { code: 'ENOENT' })
        } finally {
          updater.stop()
        }
      })
      await nextLook(program, goodFeed, whole)
    })
  )
}

test('U2 forced end with part of the ZIP on disk leaves a whole program and the next look works', () => {
  const files = { ...updatedFiles, 'download-data.bin': randomBytes(512 * 1024) }
  return withRelease(async (root, program, goodFeed, before, whole) => {
    const bytes = await readFile(path.join(root, 'test.zip'))
    await serve(
      githubRelease(bytes, {
        packageAtTag: (response) => beginPackage(response, bytes)
      }),
      async (feed) => {
        const updater = stopAt(program, feed, 'receiving')
        try {
          await until('the stalled response did not write ZIP bytes to disk', async () => {
            assert.ok(updater.alive(), updater.output())
            return hasPartialPackage(path.join(program, 'update'), bytes)
          })
          await highest(program, running, before)
          assert.equal((await updater.kill()).signal, 'SIGKILL')
          await highest(program, running, before)
          await nextLook(program, goodFeed, whole)
        } finally {
          await updater.kill()
        }
      }
    )
  }, files)
})

const steps: readonly UpdateStep[] = [
  'before-fetch',
  'fetched',
  'compared',
  'unpacked',
  'flushing',
  'flushed',
  'renamed'
]
for (const step of steps) {
  test('U2 forced end at ' + step + ' leaves a whole program and the next look works', () =>
    withRelease(async (_root, program, feed, before, whole) => {
      const process = stopAt(program, feed, step)
      try {
        await process.reached()
        const version = step === 'renamed' ? newest : running
        const contents = step === 'renamed' ? whole : before
        await highest(program, version, contents)
        assert.equal((await process.kill()).signal, 'SIGKILL')
        await highest(program, version, contents)
        await nextLook(program, feed, whole)
      } finally {
        await process.kill()
      }
    })
  )
}

test('U2 a file in the way of publishing leaves the running version and a retry works', () =>
  withRelease(async (_root, program, feed, before, whole) => {
    // The final name is occupied by a real regular file. The starter ignores files.
    const name = 'app-' + newest
    const obstruction = path.join(program, name)
    let reachedRename = false
    const updater = createUpdater({
      ...partsFor(program, feed),
      step: async (step: UpdateStep) => {
        if (step !== 'flushed') return
        await putFiles(program, { [name]: 'leave this file alone' })
        reachedRename = true
      }
    })
    try {
      assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'disk' })
      assert.ok(reachedRename, 'the obstruction was placed before publishing the package')
      assert.equal(await readFile(obstruction, 'utf8'), 'leave this file alone')
      await highest(program, running, before)
      await unlink(obstruction)
      await nextLook(program, feed, whole)
    } finally {
      updater.stop()
    }
  }))

const diskFull = () =>
  Object.assign(new Error('There is not enough space on the disk'), { code: 'ENOSPC' })
for (const when of ['flushing', 'extracting']) {
  test('U2 a full disk while ' + when + ' leaves a whole program and a retry works', () =>
    withRelease(async (_root, program, feed, before, whole) => {
      // Inject ENOSPC at the public test hooks. Do not fill the host disk.
      let injected = false
      const parts: UpdateParts = {
        ...partsFor(program, feed),
        step: async (step: UpdateStep) => {
          if (when !== 'flushing' || step !== 'flushing') return
          injected = true
          throw diskFull()
        }
      }
      if (when === 'extracting') {
        parts.unpack = async (_archive: string, folder: string) => {
          await putFiles(folder, { [executable]: 'part of the executable' })
          injected = true
          throw diskFull()
        }
      }
      const updater = createUpdater(parts)
      try {
        assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'disk' })
        assert.ok(injected, 'the simulated write failure occurred')
        await highest(program, running, before)
        await nextLook(program, feed, whole)
      } finally {
        updater.stop()
      }
    })
  )
}

test('U2 abandoned tar writes to its own folder while a different whole package is published', () => {
  // Use large stored entries so the Windows tar stream reaches a partially written
  // entry before waiting for the rest of stdin. The test owns tar and can wait for it.
  const tailName = 'second.bin'
  const tail = randomBytes(512 * 1024)
  const abandoned = {
    [executable]: 'old attempt executable',
    'first.bin': randomBytes(256 * 1024),
    [tailName]: tail
  }
  const replacement = {
    [executable]: 'replacement executable',
    'first.bin': 'replacement first resource',
    [tailName]: 'replacement contents under the same name'
  }
  return withRelease(async (root, program, feed, before, whole) => {
    const bytes = await zipIn(path.join(root, 'abandoned-package'), abandoned, true)
    await serve(githubRelease(bytes), async (abandonedFeed) => {
      const updater = stopAt(program, abandonedFeed, 'live-tar')
      try {
        const place = await updater.reached()
        assert.ok(place?.archive && place.folder)
        const folder = place.folder
        const scratch = path.relative(path.join(program, 'update'), folder)
        assert.ok(scratch && !path.isAbsolute(scratch) && scratch.split(path.sep)[0] !== '..')
        await mkdir(folder, { recursive: true })
        const archive = await readFile(place.archive)
        const tar = spawn(systemTar(), ['-x', '-f', '-', '-C', folder], {
          windowsHide: true,
          stdio: 'pipe'
        })
        const extraction = childRun(tar)
        tar.stdin.on('error', () => {}) // The child's stderr and exit status explain a failed extraction.
        try {
          const half = Math.floor(archive.length / 2)
          tar.stdin.write(archive.subarray(0, half))
          const tailPath = path.join(folder, tailName)
          await until('tar did not begin writing the second file', async () => {
            assert.ok(extraction.alive(), extraction.output())
            const written = await lstat(tailPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error
              return undefined
            })
            return written !== undefined && written.size > 0 && written.size < tail.length
          })
          // Allow tar to keep writing but hold the pathname open against deletion, so the
          // test can positively observe old bytes reaching disk after the replacement.
          const shareReadAndWrite = 3
          const releaseTail = holdWindowsPath(tailPath, 0, shareReadAndWrite)
          try {
            await highest(program, running, before)
            assert.equal((await updater.kill()).signal, 'SIGKILL')
            assert.ok(extraction.alive(), 'tar is still extracting after the updater was ended')
            await highest(program, running, before)
            const oldDestination = await realpath(folder)
            const second: string[] = []
            await nextLook(program, feed, whole, {
              ask,
              unpack: async (zip: string, destination: string, signal: AbortSignal) => {
                await mkdir(destination, { recursive: true })
                const newDestination = await realpath(destination)
                second.push(newDestination)
                assert.notEqual(newDestination.toLowerCase(), oldDestination.toLowerCase())
                return unpackWithTar(zip, destination, signal)
              }
            })
            assert.equal(second.length, 1, 'the replacement had one independent extraction')
            assert.ok((await lstat(tailPath)).size < tail.length, 'the old ZIP is still incomplete')
            tar.stdin.end(archive.subarray(half))
            await until(
              'tar did not finish writing the abandoned contents',
              () => !extraction.alive()
            )
            await extraction.success()
            assert.deepEqual(
              await readFile(tailPath),
              tail,
              'the abandoned tar wrote its own distinct bytes'
            )
            await highest(program, newest, whole)
          } finally {
            releaseTail()
          }
        } finally {
          await extraction.kill()
        }
      } finally {
        await updater.kill()
      }
    })
  }, replacement)
})
