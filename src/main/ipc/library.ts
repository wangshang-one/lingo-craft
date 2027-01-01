import { ipcMain, type BrowserWindow } from 'electron'
import {
  libraryChannels,
  type LibraryApi,
  type LibraryResult
} from '../../shared/contracts/library'

export function registerLibraryIpc(
  getWindow: () => BrowserWindow | null,
  service: LibraryApi
): () => void {
  ipcMain.handle(libraryChannels.current, (event): Promise<LibraryResult> | LibraryResult => {
    const window = getWindow()
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      return { ok: false }
    return service.current()
  })
  return () => ipcMain.removeHandler(libraryChannels.current)
}
