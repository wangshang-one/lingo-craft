import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { attachmentChannels } from '../../shared/contracts/attachments'
import type { AttachmentsApi } from '../../shared/contracts/attachments'
export function registerAttachments(getWindow: () => BrowserWindow | null, api: AttachmentsApi) {
  const trusted = (event: IpcMainInvokeEvent) => {
    const w = getWindow()
    return !!w && event.sender === w.webContents && event.senderFrame === w.webContents.mainFrame
  }
  ipcMain.handle(attachmentChannels.prepare, (e, id, bytes) =>
    trusted(e) ? api.prepare(id, bytes) : { ok: false, code: 'failed' }
  )
  ipcMain.handle(attachmentChannels.adopt, (e, id) =>
    trusted(e) ? api.adopt(id) : { ok: false, code: 'failed' }
  )
  ipcMain.handle(attachmentChannels.cancel, (e, id) => (trusted(e) ? api.cancel(id) : undefined))
  return () => {
    for (const channel of Object.values(attachmentChannels)) ipcMain.removeHandler(channel)
  }
}
