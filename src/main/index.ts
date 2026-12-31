import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { claimSingleInstance, startDesktop } from './bootstrap'

// Keep the displayed name and profile directory stable in development and packaged builds.
app.setName('Lingo Craft')
const userData = path.join(app.getPath('appData'), 'lingo-craft')
mkdirSync(userData, { recursive: true })
app.setPath('userData', userData)
app.setPath('sessionData', userData)

// Production entry: test orchestration belongs in tests/desktop.
// A second launch hands focus to the running app and exits (0075 single writer).
if (!claimSingleInstance()) app.exit(0)
else
  app
    .whenReady()
    .then(() => startDesktop())
    .catch((error) => {
      console.error('Desktop startup failed', error)
      app.exit(1)
    })
