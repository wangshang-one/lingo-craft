import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { settingsChannels, type SetSettingResult } from '../../shared/contracts/settings'
import type { DatabaseClient } from '../database'

export function registerSettingsIpc(
  getWindow: () => BrowserWindow | null,
  db: DatabaseClient | null
) {
  const trusted = (event: IpcMainInvokeEvent) => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  ipcMain.handle(settingsChannels.all, (event) =>
    trusted(event) && db ? db.call('settings.all', null) : {}
  )
  ipcMain.handle(
    settingsChannels.set,
    async (event, key: unknown, value: unknown): Promise<SetSettingResult> => {
      if (
        !trusted(event) ||
        typeof key !== 'string' ||
        key.length > 100 ||
        typeof value !== 'string' ||
        value.length > 128
      )
        return { ok: false, code: 'invalid_request' }
      if (!db) return { ok: false, code: 'no_library' }
      const result = await db
        .call('settings.set', { key, value })
        .catch(() => ({ ok: false, code: 'failed' }) as const)
      if (result.ok) getWindow()?.webContents.send(settingsChannels.changed)
      return result
    }
  )
  return () => {
    ipcMain.removeHandler(settingsChannels.all)
    ipcMain.removeHandler(settingsChannels.set)
  }
}
