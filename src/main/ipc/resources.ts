import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  resourcesChannels,
  type ResourceActionResult,
  type ResourcesApi
} from '../../shared/contracts/resources'

const MAX_PATHS = 100_000
const MAX_TEXT = 1024

// Thin bridge: checks the sender and the shape of the arguments, then forwards.
export function registerResourcesIpc(
  getWindow: () => BrowserWindow | null,
  api: ResourcesApi
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const text = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT
  const invalid: ResourceActionResult = { ok: false, code: 'invalid_request' }
  ipcMain.handle(resourcesChannels.status, (event) =>
    trusted(event) ? api.status() : { available: false, reason: 'no_library' }
  )
  ipcMain.handle(resourcesChannels.register, (event, paths: unknown) =>
    trusted(event) && Array.isArray(paths) && paths.length <= MAX_PATHS && paths.every(text)
      ? api.register(paths)
      : invalid
  )
  ipcMain.handle(resourcesChannels.relocate, (event, assetId: unknown, path: unknown) =>
    trusted(event) && text(assetId) && text(path) ? api.relocate(assetId, path) : invalid
  )
  ipcMain.handle(resourcesChannels.importFiles, (event) =>
    trusted(event) ? api.importFiles() : invalid
  )
  return () => {
    for (const channel of Object.values(resourcesChannels)) ipcMain.removeHandler(channel)
  }
}
