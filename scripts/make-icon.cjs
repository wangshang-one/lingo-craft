// Draws the app mark (the kana "あ" on a dark rounded square, as in the
// sidebar) and writes resources/icon.ico (PNG images at several sizes).
// Run with the project's Electron: node_modules\electron\dist\electron.exe scripts\make-icon.cjs
'use strict'

const { app, BrowserWindow } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const path = require('node:path')

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;width:256px;height:256px;background:transparent;overflow:hidden}
div{width:256px;height:256px;border-radius:56px;background:#171717;color:#fafafa;
display:flex;align-items:center;justify-content:center;
font:700 172px/1 "Yu Gothic UI","Yu Gothic","Meiryo",sans-serif;padding-bottom:10px;box-sizing:border-box}
</style><div lang="ja">あ</div>`

// An .ico file whose images are PNG (Windows Vista and later).
function icoFile(pngs) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(pngs.length, 4)
  const entries = []
  let offset = 6 + 16 * pngs.length
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += data.length
    entries.push(entry)
  }
  return Buffer.concat([header, ...entries, ...pngs.map((png) => png.data)])
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 256,
    height: 256,
    transparent: true,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true }
  })
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((resolve) => setTimeout(resolve, 500))
  const image = await window.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 })
  const full = image.getSize().width === 256 ? image : image.resize({ width: 256, height: 256 })
  const pngs = SIZES.map((size) => ({
    size,
    data: (size === 256
      ? full
      : full.resize({ width: size, height: size, quality: 'best' })
    ).toPNG()
  }))
  const out = path.join(__dirname, '..', 'resources')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, 'icon.ico'), icoFile(pngs))
  writeFileSync(path.join(out, 'icon.png'), full.toPNG())
  app.exit(0)
})
