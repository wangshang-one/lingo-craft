import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { readerChannels, type ReaderApi, type ReaderAnchor } from '../../shared/contracts/reader'

// Thin bridge: checks the sender and the shape of the arguments, then forwards.
// The position itself is validated on the database thread.
export function registerReaderIpc(
  getWindow: () => BrowserWindow | null,
  api: ReaderApi
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const id = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 64
  ipcMain.handle(readerChannels.open, (event, assetId: unknown) =>
    trusted(event) && id(assetId) ? api.open(assetId) : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(readerChannels.place, (event, ref) =>
    trusted(event) ? api.place(ref) : { kind: 'gone' }
  )
  ipcMain.handle(
    readerChannels.savePosition,
    (event, resourceId: unknown, position: unknown, edition: unknown) =>
      trusted(event) &&
      typeof edition === 'string' &&
      id(resourceId) &&
      !!position &&
      typeof position === 'object'
        ? api.savePosition(resourceId, position as ReaderAnchor, edition)
        : { ok: false, code: 'invalid_request' }
  )
  return () => {
    for (const channel of Object.values(readerChannels)) ipcMain.removeHandler(channel)
  }
}
