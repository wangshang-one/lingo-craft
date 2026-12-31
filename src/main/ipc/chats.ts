import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  CHAT_LIMITS,
  CHAT_RETENTION_PRESETS,
  chatChannels,
  type ChatRetention,
  type ChatsApi
} from '../../shared/contracts/chats'

// Saved assistant conversations (0110): main window's main frame only. Shapes are
// checked here; every value is checked again by the chat service.
export function registerChatsIpc(getWindow: () => BrowserWindow | null, api: ChatsApi) {
  const trusted = (event: IpcMainInvokeEvent) => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const invalid = { ok: false, code: 'invalid_request' }
  const id = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value)
  const validIds = (ids: unknown): ids is string[] =>
    Array.isArray(ids) && ids.length <= CHAT_LIMITS.conversations && Array.from(ids).every(id)
  const retention = (value: unknown): value is ChatRetention =>
    value === null || (CHAT_RETENTION_PRESETS as readonly unknown[]).includes(value)
  ipcMain.handle(chatChannels.list, (event) => (trusted(event) ? api.list() : invalid))
  ipcMain.handle(chatChannels.open, (event, value: unknown) =>
    trusted(event) && id(value) ? api.open(value) : invalid
  )
  ipcMain.handle(chatChannels.save, (event, value: unknown) =>
    trusted(event) && !!value && typeof value === 'object'
      ? api.save(value as Parameters<ChatsApi['save']>[0])
      : invalid
  )
  ipcMain.handle(chatChannels.remove, (event, value: unknown) =>
    trusted(event) && id(value) ? api.remove(value) : invalid
  )
  ipcMain.handle(chatChannels.clear, (event, ids: unknown) =>
    trusted(event) && validIds(ids) ? api.clear(ids) : invalid
  )
  ipcMain.handle(chatChannels.settings, (event) => (trusted(event) ? api.settings() : invalid))
  ipcMain.handle(chatChannels.previewRetention, (event, value: unknown) =>
    trusted(event) && retention(value) ? api.previewRetention(value) : invalid
  )
  ipcMain.handle(chatChannels.setRetention, (event, value: unknown, ids: unknown) =>
    trusted(event) && retention(value) && validIds(ids) ? api.setRetention(value, ids) : invalid
  )
  return () => {
    for (const channel of Object.values(chatChannels)) ipcMain.removeHandler(channel)
  }
}
