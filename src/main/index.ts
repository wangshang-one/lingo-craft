import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { claimSingleInstance, startDesktop } from './bootstrap'
import { start } from './start'
import { shortcuts } from './update/shortcuts'

// Production entry: test orchestration belongs in tests/desktop.
void start({
  argv: process.argv,
  appData: app.getPath('appData'),
  shortcuts,
  useProfile(userData) {
    // Keep the displayed name and profile directory stable in development and packaged builds.
    app.setName('Lingo Craft')
    mkdirSync(userData, { recursive: true })
    app.setPath('userData', userData)
    app.setPath('sessionData', userData)
    for (const name of ['userData', 'sessionData'] as const)
      if (path.relative(app.getPath(name), userData)) throw Error('Not the chosen profile: ' + name)
  },
  claim: claimSingleInstance,
  async desktop() {
    await app.whenReady().then(() => startDesktop())
  },
  exit: (code) => app.exit(code)
})
