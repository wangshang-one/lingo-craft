import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { claimSingleInstance, startDesktop } from '../../src/main/bootstrap'
import { recordClosingQuestions } from './ui'

// Single-instance and local-database smoke (0075). The primary opens the real
// database thread, waits for a second launch, then quits normally so the
// runner can check the database was closed cleanly. Test-only entry.
const target = process.env.LINGO_CRAFT_TEST_DATA
const role = process.env.LINGO_CRAFT_TEST_ROLE
if (!target || (role !== 'primary' && role !== 'secondary'))
  throw new Error('Instance smoke requires isolated userData and a role')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
const write = (name: string, value: unknown): void =>
  writeFileSync(path.join(target, name), JSON.stringify(value))

if (!claimSingleInstance()) {
  write(`${role}.json`, { claimed: false })
  app.exit(0)
} else {
  let signalled = false
  app.on('second-instance', () => {
    signalled = true
  })
  app
    .whenReady()
    .then(async () => {
      const window = await startDesktop({ show: false })
      // It is shown below: where nobody sees it.
      window.setPosition(-20_000, -20_000)
      // The runner hides launched windows; Windows ignores a process's first
      // ShowWindow request in that case. Consume it so the next show() is real.
      window.show()
      window.hide()
      const hiddenBefore = !window.isVisible()
      write('primary-ready.json', { title: window.getTitle() })
      const deadline = Date.now() + 30_000
      while (!signalled && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50))
      write(`${role}.json`, {
        claimed: true,
        signalled,
        hiddenBefore,
        visible: window.isVisible()
      })
      app.quit()
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
}
