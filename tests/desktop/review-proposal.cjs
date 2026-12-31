// Render the R2 design drawing only. No product bootstrap, preload or services.
const { app, BrowserWindow } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const output = path.join(root, '.test-output/review-proposal')
mkdirSync(output, { recursive: true })
app.disableHardwareAcceleration()
app.setPath('userData', path.join(output, 'profile'))
app.whenReady().then(async () => {
  try {
    const window = new BrowserWindow({
      width: 1400,
      height: 1050,
      useContentSize: true,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
    })
    await window.loadFile(path.join(root, 'docs/architecture/review-proposal.svg'))
    await window.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
    await window.webContents.executeJavaScript(`
      document.documentElement.setAttribute('width', String(innerWidth));
      document.documentElement.setAttribute('height', String(innerHeight));
      document.documentElement.style.overflow = 'hidden';
    `)
    await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const picture = await window.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: true
    })
    writeFileSync(path.join(output, 'review-proposal.png'), picture.toPNG())
    console.log(`R2 design drawing: ${path.join(output, 'review-proposal.png')}`)
    app.quit()
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
