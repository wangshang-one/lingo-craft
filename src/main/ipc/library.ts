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
  for (const operation of Object.keys(libraryChannels) as (keyof LibraryApi)[]) {
    ipcMain.handle(
      libraryChannels[operation],
      (event, locale?: unknown): Promise<LibraryResult> | LibraryResult => {
        const window = getWindow()
        if (
          !window ||
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame ||
          (locale !== undefined &&
            (operation !== 'choose' || !['zh-CN', 'en', 'ja'].includes(locale as string)))
        ) {
          return { ok: false, code: 'invalid-request', message: '无效的资料库请求。' }
        }
        return operation === 'choose'
          ? service.choose(locale as 'zh-CN' | 'en' | 'ja' | undefined)
          : service[operation]()
      }
    )
  }
  return () => {
    for (const channel of Object.values(libraryChannels)) ipcMain.removeHandler(channel)
  }
}
