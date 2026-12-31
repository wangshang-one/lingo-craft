// Test host only; never imported by the production application.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const data = process.env.LINGO_CRAFT_EDITOR_TEST_DATA
if (!data) throw new Error('An isolated editor test directory is required')
app.setPath('userData', data)
app.setPath('sessionData', data)
app.disableHardwareAcceleration()
let window
app.whenReady().then(async () => {
  try {
    window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 800,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    await window.loadFile(path.join(__dirname, 'index.html'))
    const deadline = Date.now() + 20000
    let report
    while (!report) {
      report = await window.webContents.executeJavaScript('window.editorProbeResult || null')
      if (Date.now() > deadline) throw new Error('Editor renderer did not finish')
      if (!report) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    report.versions = process.versions
    report.paths = { userData: app.getPath('userData'), sessionData: app.getPath('sessionData') }
    fs.writeFileSync(path.join(data, 'checks.json'), JSON.stringify(report, null, 2))
    if (report.error) process.exitCode = 1
  } catch (error) {
    process.exitCode = 1
    fs.writeFileSync(path.join(data, 'checks.json'), JSON.stringify({ error: error.stack }))
  } finally {
    window?.destroy()
    app.quit()
  }
})
