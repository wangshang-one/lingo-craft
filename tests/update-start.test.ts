import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { profileFolder } from '../src/main/profile'
import { start, type StartParts } from '../src/main/start'
import { setupCall } from '../src/main/update/setup-call'
import { inTemp, inventory, putFiles } from './update-fixture'

const setupCalls = {
  install: 'make',
  updated: 'make',
  uninstall: 'remove',
  obsolete: null
} as const

const executable = 'Lingo Craft.exe'

for (const [call, operation] of Object.entries(setupCalls)) {
  test('5 setupCall recognizes --squirrel-' + call, () => {
    assert.equal(setupCall([executable, '--squirrel-' + call, '1.10.0']), call)
  })

  for (const fail of operation === null ? [false] : [false, true]) {
    test(
      '5 ' +
        call +
        (fail ? ' exits after failed shortcuts' : ' exits') +
        ' without profile, lock or desktop',
      () =>
        inTemp(async (root) => {
          const profile = path.join(root, 'trial profile')
          await putFiles(root, { 'trial profile/saved-note.txt': 'unique work' })
          const before = await inventory(root)
          const actions: string[] = []
          const parts: StartParts = {
            argv: [executable, '--squirrel-' + call, '1.10.0', '--user-data-dir=' + profile],
            appData: root,
            async shortcuts(what: 'make' | 'remove') {
              actions.push(what)
              if (fail) throw new Error('Windows refused the shortcut')
            },
            useProfile: () => {
              actions.push('profile')
            },
            claim: () => {
              actions.push('lock')
              return true
            },
            desktop: async () => {
              actions.push('desktop')
            },
            exit: () => {
              actions.push('exit')
            }
          }
          const ending = start(parts)
          if (fail) await ending.catch(() => undefined)
          else await ending
          assert.deepEqual(actions, operation === null ? ['exit'] : [operation, 'exit'])
          assert.deepEqual(await inventory(root), before, 'the existing profile was untouched')
        })
    )
  }
}

test('5 setupCall leaves firstrun, ordinary launches and near-matches to normal startup', () => {
  for (const argv of [
    [executable],
    [executable, '--squirrel-firstrun'],
    [executable, '--squirrel-installation'],
    [executable, '--some-option=--squirrel-uninstall']
  ])
    assert.equal(setupCall(argv), null, JSON.stringify(argv))
})

test('5 profileFolder chooses the absolute switch or the usual profile', () =>
  inTemp(async (root) => {
    const appData = path.join(root, 'roaming')
    const profile = path.join(root, 'trial profile 桜')
    const usual = path.join(appData, 'lingo-craft')
    assert.equal(profileFolder([executable, '--user-data-dir=' + profile], appData), profile)
    assert.equal(profileFolder([executable], appData), usual)
    assert.equal(profileFolder([executable, '--user-data-dir=relative'], appData), usual)
    assert.deepEqual(
      await inventory(root),
      new Map(),
      'choosing the path does not create a profile'
    )
  }))

for (const firstrun of [false, true]) {
  test(
    '5 ' +
      (firstrun ? 'firstrun' : 'ordinary start') +
      ' uses the switched profile before the lock and the desktop',
    () =>
      inTemp(async (root) => {
        const profile = path.join(root, 'trial profile')
        await putFiles(root, {
          'lingo-craft/existing-note.txt': 'the ordinary profile is untouched'
        })
        const before = await inventory(root)
        const actions: string[] = []
        const parts: StartParts = {
          argv: [
            executable,
            ...(firstrun ? ['--squirrel-firstrun'] : []),
            '--user-data-dir=' + profile
          ],
          appData: root,
          shortcuts: async () => {
            actions.push('shortcuts')
          },
          useProfile: (folder: string) => {
            assert.equal(folder, profile)
            actions.push('profile')
          },
          claim: () => {
            actions.push('lock')
            return true
          },
          desktop: async () => {
            assert.deepEqual(
              actions,
              ['profile', 'lock'],
              'startup has the trial profile and owns the lock'
            )
            actions.push('desktop')
            await mkdir(profile)
          },
          exit: () => {
            actions.push('exit')
          }
        }
        await start(parts)
        assert.deepEqual(actions, ['profile', 'lock', 'desktop'])
        before.set(path.basename(profile), 'directory')
        assert.deepEqual(await inventory(root), before)
      })
  )
}
