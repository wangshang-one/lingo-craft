import { app, BrowserWindow, nativeTheme } from 'electron'
import path from 'node:path'

export function createMainWindow(show = true): BrowserWindow {
  const window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 860,
    minHeight: 600,
    title: 'Lingo Craft',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // The first body paint already has the renderer's saved theme applied.
  // Hidden test windows stay hidden; don't show the native system-colored blank frame.
  if (show) window.once('ready-to-show', () => window.show())
  window.setMenuBarVisibility(false)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const previewUrl =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? new URL(process.env.ELECTRON_RENDERER_URL).href
      : undefined
  window.webContents.on('will-navigate', (event) => {
    // Vite's full reload (including preload updates) navigates to this exact URL.
    // Only the active development document may reload; other navigation stays denied.
    if (!previewUrl || event.url !== previewUrl || event.url !== window.webContents.getURL())
      event.preventDefault()
  })
  // 0085: frames inside the page (dictionary entries) never navigate anywhere.
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !/^about:(srcdoc|blank)(#.*)?$/.test(event.url))
      event.preventDefault()
  })
  return window
}

// `search`: what the window is for before the program has opened (the move of the library).
export async function loadMainWindow(window: BrowserWindow, search = ''): Promise<void> {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    await window.loadURL(process.env.ELECTRON_RENDERER_URL + (search && '?' + search))
  else await window.loadFile(path.join(__dirname, '../renderer/index.html'), { search })
}
