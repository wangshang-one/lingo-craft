import { app, ipcMain, type BrowserWindow } from 'electron'
import { preferencesChannel } from '../../shared/contracts/preferences'

export function registerPreferencesIpc(getWindow: () => BrowserWindow | null): () => void {
  ipcMain.handle(preferencesChannel, (event): string[] => {
    const window = getWindow()
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Invalid preferences request')
    return app.getPreferredSystemLanguages()
  })
  return () => ipcMain.removeHandler(preferencesChannel)
}
