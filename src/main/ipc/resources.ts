import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { resourcesChannels as channels } from '../../shared/contracts/resources'
import type { createResourcesBridge } from '../resources-bridge'

// Thin bridge: checks the sender and the shape of the arguments, then forwards.
export function registerResourcesIpc(
  getWindow: () => BrowserWindow | null,
  api: Awaited<ReturnType<typeof createResourcesBridge>>['api']
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }

  const invalid = { ok: false, code: 'invalid_request' }
  const off = api.onState((state) => getWindow()?.webContents.send(channels.changed, state))
  ipcMain.handle(channels.pick, (event, what) =>
    trusted(event) && (what === 'files' || what === 'folder') ? api.pick(what) : null
  )
  ipcMain.handle(channels.drop, (event, paths) =>
    trusted(event) && Array.isArray(paths) && paths.every((p) => typeof p === 'string')
      ? api.drop(paths)
      : null
  )
  ipcMain.handle(channels.begin, (event, id, picked) =>
    trusted(event) && typeof id === 'string' && Array.isArray(picked)
      ? api.begin(id, picked)
      : invalid
  )
  ipcMain.handle(channels.keep, (event, copy) =>
    trusted(event) && typeof copy === 'string' && copy ? api.keep(copy) : invalid
  )
  for (const method of ['cancel', 'state', 'closeEnd'] as const)
    ipcMain.handle(channels[method], (event) => (trusted(event) ? api[method]() : null))
  return () => {
    off()
    for (const channel of Object.values(channels)) ipcMain.removeHandler(channel)
  }
}
