import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { executable, installedIn, inTemp, running } from '../update-fixture'
import { launchDesktop, stageDesktop, trialApp } from './update-desktop-fixture'

async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { claimSingleInstance, startDesktop } = await import('../../src/main/bootstrap')
  assert.ok(claimSingleInstance())
  Object.defineProperty(process, 'execPath', {
    value: path.join(settings.program, 'app-' + running, executable)
  })
  process.argv.push('--folder-parent=41', '--kept-argument=two words')
  const expected = {
    execPath: path.join(settings.program, executable),
    args: [
      ...process.argv.slice(1).filter((arg) => !arg.startsWith('--folder-parent=')),
      '--folder-parent=' + process.pid
    ]
  }
  app.relaunch = (actual) =>
    writeFileSync(settings.report, JSON.stringify({ actual, expected }), { flag: 'wx' })
  await app.whenReady()
  const window = await startDesktop({
    show: false,
    update: null,
    pickDirectory: async () => settings.library
  })
  window.webContents.setBackgroundThrottling(false)
  const offer = await window.webContents.executeJavaScript('window.folder.look()')
  assert.equal(offer?.kind, 'start-or-wait')
  await window.webContents
    .executeJavaScript(`window.folder.choose(${JSON.stringify(offer)}, 'start')`)
    .then(
      (answer: unknown) => assert.equal(answer, 'done'),
      (error: unknown) => {
        if (!window.isDestroyed()) throw error
      }
    )
}

// Build first, then npm exec -- tsx tests/desktop/update-restart.ts
async function runner() {
  await inTemp(async (root) => {
    const program = await installedIn(root)
    const library = path.join(root, 'next library')
    const report = path.join(root, 'relaunch.json')
    await mkdir(library)
    const entry = await stageDesktop(root, 'update-restart.ts', true)
    const child = await launchDesktop(path.join(root, 'electron'), entry, {
      program,
      library,
      report
    })
    try {
      await child.finish('the folder restart did not end')
      const { actual, expected } = JSON.parse(await readFile(report, 'utf8'))
      assert.deepEqual(
        actual,
        expected,
        'the real bootstrap passes the installed starter and preserved arguments to app.relaunch'
      )
      console.log('U2 Electron folder change requests a restart through the installed starter')
    } finally {
      await child.dispose()
    }
  })
}

void (process.versions.electron ? inElectron() : runner()).catch(async (error: unknown) => {
  console.error(error)
  if (process.versions.electron) (await import('electron')).app.exit(1)
  else process.exitCode = 1
})
