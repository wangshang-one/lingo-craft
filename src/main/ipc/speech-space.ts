import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { speechSpaceChannels, type SpeechSpaceApi } from '../../shared/contracts/speech-space'

export function registerSpeechSpaceIpc(getWindow: () => BrowserWindow | null, api: SpeechSpaceApi) {
  const trusted = (event: IpcMainInvokeEvent) => {
    const w = getWindow()
    return !!w && event.sender === w.webContents && event.senderFrame === w.webContents.mainFrame
  }
  const denied = { ok: false, code: 'invalid_request' } as const
  ipcMain.handle(speechSpaceChannels.list, (e, after) => (trusted(e) ? api.list(after) : denied))
  ipcMain.handle(speechSpaceChannels.keep, (e, id, kept, change) =>
    trusted(e) ? api.keep(id, kept, change) : denied
  )
  ipcMain.handle(speechSpaceChannels.remove, (e, id, confirmation) =>
    trusted(e) ? api.remove(id, confirmation) : denied
  )
  return () => {
    for (const c of Object.values(speechSpaceChannels)) ipcMain.removeHandler(c)
  }
}
