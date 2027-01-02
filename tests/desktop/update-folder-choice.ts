import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rmdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import type { Offer } from '../../src/shared/contracts/folder'
import { installedIn, inTemp, inventory, partsFor, putFiles, serve, until } from '../update-fixture'
import { launchDesktop, runTrial, stageDesktop, trialApp } from './update-desktop-fixture'

async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { claimSingleInstance, startDesktop } = await import('../../src/main/bootstrap')
  const { recordClosingQuestions } = await import('./ui')
  recordClosingQuestions(settings.profile)
  assert.ok(claimSingleInstance())
  await app.whenReady()
  const picks: string[] = settings.picks
  const window = await startDesktop({
    show: false,
    ...(settings.useDefaults ? {} : { programFolders: [settings.program as string] }),
    ...(settings.transition
      ? {
          update: partsFor(settings.program, settings.feed),
          relaunch: () => writeFileSync(settings.restart, 'restart requested')
        }
      : { relaunch: () => assert.fail('a refused choice must not restart the desktop') }),
    pickDirectory: async () => picks.shift() ?? null
  })
  window.webContents.setBackgroundThrottling(false)
  const look = (): Promise<Offer | null> =>
    window.webContents.executeJavaScript('window.folder.look()')
  if (settings.transition) {
    window.setPosition(-20_000, -20_000)
    window.show()
    const changing = settings.transition === 'choose'
    const current = changing ? settings.previous : settings.selected
    const recorded = JSON.parse(await readFile(path.join(settings.profile, 'folder.json'), 'utf8'))
    assert.equal(recorded.root, current)
    assert.ok(recorded.library, 'the selected folder has a library ID')
    await until('the desktop did not open the recorded library', () =>
      window.webContents.executeJavaScript(
        `Promise.all([window.folder.status(), window.notes.status()]).then(([folder, notes]) =>
          folder.root === ${JSON.stringify(current)} &&
          folder.library === ${JSON.stringify(recorded.library)} &&
          !folder.failed && notes.available && notes.libraryId === folder.library)`
      )
    )
    const notes = await window.webContents.executeJavaScript('window.notes.list()')
    assert.equal(notes.kind, 'found', 'the opened database answers a notes query')
    if (changing) {
      const offer = await look()
      assert.equal(offer?.kind, 'start-or-wait')
      await window.webContents
        .executeJavaScript(`window.folder.choose(${JSON.stringify(offer)}, 'start')`)
        .then(
          (answer: unknown) => assert.equal(answer, 'done'),
          (error: unknown) => {
            if (!window.isDestroyed()) throw error
          }
        )
      return // The normal choice closes this desktop and requests the second launch.
    }
    await until(
      'cleanup after restart did not remove the ordinary old program',
      () => !existsSync(settings.disposableOldVersion)
    )
  } else if (settings.useDefaults) {
    // A missing folder is normally reported as missing; the reserved path must be refused
    // even before the installer makes it. LOCALAPPDATA is a disposable directory in this child.
    const expected = path.join(settings.local, 'LingoCraftProgram')
    assert.equal(settings.local, path.join(settings.home, 'Local'))
    assert.equal(process.env.LOCALAPPDATA, settings.local)
    assert.deepEqual(await look(), { kind: 'refused', state: 'program', path: expected })
    // Repeat after making an empty stand-in for the reserved folder under this trial's root.
    await putFiles(expected, { 'only-copy.txt': 'untouched contents' })
    const before = await inventory(expected)
    assert.deepEqual(await look(), { kind: 'refused', state: 'program', path: expected })
    assert.deepEqual(await inventory(expected), before)
    console.log('B1 the default reserved program folder is refused before and after it exists')
  } else {
    const before = await inventory(settings.fixture)
    for (const description of [
      'the program folder',
      'a child of the program folder',
      'a junction into the program folder'
    ]) {
      const offer = await look()
      assert.ok(offer?.kind === 'refused', JSON.stringify(offer))
      assert.equal(offer.state, 'program')
      const answer = await window.webContents.executeJavaScript(
        `window.folder.choose(${JSON.stringify(offer)}, 'start')`
      )
      assert.equal(answer, 'refused')
      assert.deepEqual(await inventory(settings.fixture), before)
      console.log('B1 choosing ' + description + ' is refused without writing')
    }
    const offer = await look()
    assert.ok(offer?.kind === 'start-or-wait', JSON.stringify(offer))
    assert.equal(offer.path, settings.neighbour)
    assert.deepEqual(await inventory(settings.fixture), before)
    console.log('B1 a similarly named neighbour is offered normally')
    await rmdir(offer.path)
    await symlink(settings.nested, offer.path, 'junction')
    const redirected = await inventory(settings.fixture)
    const choice = path.join(settings.profile, 'folder.json')
    assert.equal(existsSync(choice), false, 'the old offer is still unaccepted')
    const answer = await window.webContents.executeJavaScript(
      `window.folder.choose(${JSON.stringify(offer)}, 'start')`
    )
    assert.equal(answer, 'refused', 'choosing the stale offer checks where the path now leads')
    assert.equal(existsSync(choice), false, 'the refused offer does not record a choice')
    assert.deepEqual(await inventory(settings.fixture), redirected)
    console.log(
      'B1 a formerly valid offer is refused after its path becomes a junction into the program'
    )
  }
  assert.equal(picks.length, 0)
  writeFileSync(settings.completed, '', { flag: 'wx' })
  window.close()
}

async function recordedChoiceSurvives(root: string, entry: string) {
  const program = await installedIn(root)
  const home = path.join(root, 'recorded-choice')
  const previousVersion = path.join(program, 'app-1.0.0')
  const previous = path.join(previousVersion, 'Study')
  const selected = path.join(root, 'replacement library')
  const restart = path.join(home, 'restart-requested')
  const completed = path.join(home, 'completed.txt')
  const library = randomUUID()
  const recording = 'Lingo Craft/recordings/' + randomUUID() + '.wav'
  const disposableOldVersion = path.join(program, 'app-1.8.99')
  await putFiles(previous, {
    'Lingo Craft/vault.json': JSON.stringify({ layout: 2, library }),
    [recording]: 'the old library has the only copy of this recording'
  })
  await putFiles(path.join(home, 'profile'), {
    'folder.json': JSON.stringify({ format: 2, root: previous, library, former: [] })
  })
  await mkdir(selected)
  await serve(
    (_url, response) => response.writeHead(404).end(),
    async (feed) => {
      const start = async (transition: 'choose' | 'reopen', picks: string[]) => {
        const child = await launchDesktop(home, entry, {
          transition,
          program,
          previous,
          selected,
          restart,
          completed,
          feed,
          disposableOldVersion,
          picks
        })
        try {
          await child.finish('the recorded-choice desktop did not end: ' + transition)
        } finally {
          await child.dispose()
        }
      }
      await start('choose', [selected])
      assert.equal(await readFile(restart, 'utf8'), 'restart requested')
      assert.equal(
        JSON.parse(await readFile(path.join(home, 'profile', 'folder.json'), 'utf8')).root,
        selected
      )
      assert.equal(
        await readFile(path.join(previous, recording), 'utf8'),
        'the old library has the only copy of this recording'
      )
      const before = await inventory(previousVersion)
      await putFiles(disposableOldVersion, { 'resources/app.asar': 'ordinary old program' })
      await start('reopen', [])
      assert.ok(existsSync(completed), 'Electron ended before the checks after the restart')
      assert.deepEqual(await inventory(previousVersion), before)
      console.log(
        'R1 changing the recorded library and restarting keeps the entire previous program folder'
      )
    }
  )
}

// Build first, then npm exec -- tsx tests/desktop/update-folder-choice.ts
async function runner() {
  await inTemp(async (root) => {
    const entry = await stageDesktop(root, 'update-folder-choice.ts', true)
    await recordedChoiceSurvives(root, entry)
    const fixture = path.join(root, 'choices')
    const program = path.join(fixture, 'Program')
    const nested = path.join(program, 'Study')
    const alias = path.join(fixture, 'Other location')
    const neighbour = program + '-neighbour'
    await putFiles(nested, { 'only-copy.txt': 'untouched' })
    await mkdir(neighbour)
    for (const useDefaults of [true, false]) {
      const home = path.join(root, useDefaults ? 'default' : 'injected')
      const reserved = path.join(home, 'Local', 'LingoCraftProgram')
      const completed = path.join(root, path.basename(home) + '-completed.txt')
      if (!useDefaults) await symlink(nested, alias, 'junction')
      const child = await launchDesktop(home, entry, {
        useDefaults,
        fixture,
        program,
        neighbour,
        nested,
        completed,
        picks: useDefaults ? [reserved, reserved] : [program, nested, alias, neighbour]
      })
      try {
        await child.finish('the folder-choice trial did not end')
        assert.ok(existsSync(completed), 'Electron ended before the checks: ' + child.output())
        process.stdout.write(child.output())
      } finally {
        await child.dispose()
      }
    }
  })
}

runTrial(inElectron, runner)
