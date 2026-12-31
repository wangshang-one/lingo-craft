import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readdir, symlink, unlink } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createUpdater, liesIn, programOf } from '../src/main/update'
import {
  childRun,
  executable,
  installedIn,
  inTemp,
  inventory,
  githubRelease,
  holdWindowsPath,
  partsFor,
  putFiles,
  running,
  serve,
  until,
  zipIn
} from './update-fixture'

function without(before: Map<string, string>, removed: string[]) {
  return new Map(
    [...before].filter(
      ([entry]) => !removed.some((name) => entry === name || entry.startsWith(name + '/'))
    )
  )
}

async function withProgram(
  check: (root: string, program: string, feed: string, requests: string[]) => Promise<void>
) {
  await inTemp(async (root) => {
    const program = await installedIn(root)
    await putFiles(root, {
      'profile beside program/settings.json': 'profile settings',
      'profile beside program/libraries/first/library.sqlite': 'user library',
      'data beside program/recordings/voice.wav': 'user recording'
    })
    await serve(
      (_url, response) => response.writeHead(404).end(),
      (feed, requests) => check(root, program, feed, requests)
    )
  })
}

async function clean(program: string, feed: string) {
  const updater = createUpdater(partsFor(program, feed))
  try {
    await updater.cleanUp()
  } finally {
    updater.stop()
  }
}

for (const journal of ['real folder', 'junction', 'regular file'] as const) {
  test(
    'U4 cleanup with a ' + journal + ' update entry removes exactly the eligible real folders',
    () =>
      withProgram(async (root, program, feed, requests) => {
        await putFiles(program, {
          'app-1.0.0/old.exe': 'old program',
          'app-1.8.99/resources/old.asar': 'another old program',
          'app-1.8.99/resources/update/leftover': 'inside an old program',
          'app-1.10.0/new.exe': 'newer program',
          'app-1.10.0/app-1.0.0/keep': 'old-looking name inside a newer program',
          'app-1.10.0/update/keep': 'scratch-looking name inside a newer program',
          'app-x/keep': 'not a version',
          'app-1.0.0-copy/keep': 'has a suffix',
          'copies/app-1.0.0/keep': 'not a direct child',
          'app-1.2.0': 'regular file with an old version name',
          'update-copy/keep': 'different name',
          'log.txt': 'program log'
        })
        await symlink(
          path.join(root, 'profile beside program'),
          path.join(program, 'app-1.1.0'),
          'junction'
        )
        await symlink(
          path.join(root, 'data beside program'),
          path.join(program, 'app-1.0.0', 'linked data'),
          'junction'
        )
        const removed = ['program/app-1.0.0', 'program/app-1.8.99']
        if (journal === 'real folder') {
          await putFiles(program, { 'update/abandoned/part.zip': 'previous download' })
          await symlink(
            path.join(root, 'profile beside program'),
            path.join(program, 'update', 'linked profile'),
            'junction'
          )
          removed.push('program/update')
        } else if (journal === 'junction') {
          await symlink(
            path.join(root, 'data beside program'),
            path.join(program, 'update'),
            'junction'
          )
        } else {
          await putFiles(program, { update: 'regular file named update' })
        }

        const before = await inventory(root)
        assert.equal(programOf(path.join(program, 'app-' + running, executable)), program)
        await clean(program, feed)
        assert.deepEqual(
          await inventory(root),
          without(before, removed),
          'the two neighbours and all junction targets still contain exactly the same entries and bytes'
        )
        assert.deepEqual(requests, [], 'cleanup makes no network requests')
      })
  )
}

test('U4 a folder in use survives cleanup and is removed at the next start after it is released', () =>
  withProgram(async (root, program, feed) => {
    const locked = 'app-1.0.0'
    await putFiles(program, { [locked + '/held.exe']: 'in use', 'app-1.8.99/old.exe': 'unused' })
    // A real Windows handle permits reads for the inventory, but denies deletion.
    const holder = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference = 'Stop'
      $file = [IO.File]::Open($env:LINGO_CRAFT_TEST_HELD, 'Open', 'Read', 'ReadWrite')
      try { [Console]::WriteLine('held'); $null = [Console]::ReadLine() }
      finally { $file.Dispose() }
    `
      ],
      {
        env: { ...process.env, LINGO_CRAFT_TEST_HELD: path.join(program, locked, 'held.exe') },
        stdio: 'pipe',
        windowsHide: true
      }
    )
    const lock = childRun(holder)
    holder.stdin.on('error', () => {})
    try {
      await until('the Windows handle was not opened', () => {
        assert.ok(lock.alive(), lock.output())
        return lock.output().split(/\r?\n/).includes('held')
      })
      const before = await inventory(root)
      await clean(program, feed)
      assert.deepEqual(await inventory(root), without(before, ['program/app-1.8.99']))
      holder.stdin.end('\n')
      await until('the file holder did not release the handle', () => !lock.alive())
      await lock.success()
      await clean(program, feed)
      assert.deepEqual(
        await inventory(root),
        without(before, ['program/app-1.8.99', 'program/' + locked])
      )
    } finally {
      await lock.kill()
    }
  }))

test('U4 without Update.exe nothing is fetched or cleaned, even next to old-looking folders', () =>
  withProgram(async (root, program, feed, requests) => {
    await unlink(path.join(program, 'Update.exe'))
    await putFiles(program, {
      'app-1.0.0/keep': 'unrelated folder',
      'update/keep': 'also unrelated'
    })
    const before = await inventory(root)
    assert.equal(programOf(path.join(program, 'app-' + running, executable)), null)
    const updater = createUpdater(partsFor(program, feed))
    try {
      assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'not-installed' })
      await updater.cleanUp()
      assert.deepEqual(requests, [], 'the development preview made no requests')
      assert.deepEqual(await inventory(root), before)
    } finally {
      updater.stop()
    }
  }))

for (const retained of ['app-1.0.0', 'update']) {
  for (const depth of ['', 'Study/Archive/']) {
    for (const marker of [false, true]) {
      test(`U4 ${retained} stays whole with ${depth ? 'nested' : 'direct'} data ${marker ? 'with' : 'without'} vault.json`, () =>
        withProgram(async (root, program, feed) => {
          const part = retained + '/' + depth + 'Lingo Craft/'
          const library = 'c54e412c-6a36-426a-bc27-8fc946278479'
          await putFiles(program, {
            [retained + '/resources/app.asar']: 'other files in the preserved folder',
            [part + library + '/recordings/only-copy.wav']: 'unique recording',
            'app-1.8.99/resources/app.asar': 'old application',
            'app-1.8.99/Lingo Craft.exe': 'old executable',
            ...(retained === 'update'
              ? { 'app-1.0.0/resources/app.asar': 'older application' }
              : { 'update/abandoned/download.zip': 'ordinary scratch ZIP' })
          })
          if (marker)
            await putFiles(program, {
              [part + 'vault.json']: JSON.stringify({ layout: 1, library })
            })
          const before = await inventory(root)
          await clean(program, feed)
          const removed = retained === 'update' ? 'app-1.0.0' : 'update'
          assert.deepEqual(
            await inventory(root),
            without(before, ['program/app-1.8.99', 'program/' + removed])
          )
        }))
    }
  }
}

test('U4 files and links with data-like names do not preserve an old program', () =>
  withProgram(async (root, program, feed) => {
    await putFiles(root, {
      'data beside program/Lingo Craft/recordings/only-copy.wav': 'outside the old versions',
      'program/app-1.0.0/Lingo Craft': 'regular file',
      'program/app-1.0.0/Lingo Craft.exe': 'old executable',
      'program/app-1.8.99/resources/app.asar': 'old program'
    })
    for (const name of ['Lingo Craft', 'Lingo Craft.exe']) {
      await symlink(
        path.join(root, 'data beside program', 'Lingo Craft'),
        path.join(program, 'app-1.8.99', name),
        'junction'
      )
    }
    const before = await inventory(root)
    await clean(program, feed)
    assert.deepEqual(
      await inventory(root),
      without(before, ['program/app-1.0.0', 'program/app-1.8.99'])
    )
  }))

for (const retained of ['app-1.0.0', 'update']) {
  test(`U4 an unreadable Windows directory leaves all of ${retained} untouched`, () =>
    withProgram(async (root, program, feed) => {
      await putFiles(program, {
        [retained + '/resources/app.asar']: 'ordinary resources',
        [retained + '/resources/hidden/manifest.json']:
          'ordinary resource in a locked subdirectory',
        'app-1.8.99/resources/app.asar': 'other old program'
      })
      const before = await inventory(root)
      const hidden = path.join(program, retained, 'resources', 'hidden')
      // Hold an exclusive Windows directory handle. This denies enumeration without changing ACLs.
      const genericRead = 0x80000000
      const close = holdWindowsPath(hidden, genericRead, 0)
      try {
        await assert.rejects(readdir(hidden), { code: 'EBUSY' })
        await clean(program, feed)
      } finally {
        close()
      }
      assert.deepEqual(await inventory(root), without(before, ['program/app-1.8.99']))
    }))
}

test('U4 liesIn includes the program folder itself', () =>
  inTemp(async (root) => {
    const program = await installedIn(root)
    assert.equal(await liesIn(program, program), true)
    assert.equal(await liesIn(program + '-neighbour', program), false)
  }))

test('U4 look refuses an update junction and leaves its data target untouched', () =>
  inTemp(async (root) => {
    const program = await installedIn(root)
    await putFiles(root, { 'user library/only-copy.wav': 'unique recording' })
    await symlink(path.join(root, 'user library'), path.join(program, 'update'), 'junction')
    const bytes = await zipIn(root)
    const before = await inventory(root)
    await serve(githubRelease(bytes), async (feed) => {
      const updater = createUpdater(partsFor(program, feed))
      try {
        assert.deepEqual(await updater.look(), { kind: 'failed', reason: 'disk' })
        assert.equal(updater.ready(), null)
        assert.deepEqual(await inventory(root), before)
      } finally {
        updater.stop()
      }
    })
  }))
