import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  dictionaryChannels,
  type DictionaryApi,
  type DictionaryChangeRequest,
  type DictionaryStyle
} from '../../shared/contracts/dictionary'

function isChangeRequest(value: unknown): value is DictionaryChangeRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const request = value as Record<string, unknown>
  if (typeof request.id !== 'string' || request.id.length > 64) return false
  switch (request.kind) {
    case 'rename':
      return typeof request.title === 'string' && request.title.length <= 1000
    case 'enable':
      return typeof request.enabled === 'boolean'
    case 'move':
      return request.direction === 'up' || request.direction === 'down'
    case 'trash':
    case 'restore':
      return true
    default:
      return false
  }
}

// Thin bridge: checks the sender and the argument shape, then forwards (0084).
export function registerDictionaryIpc(
  getWindow: () => BrowserWindow | null,
  api: DictionaryApi
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const untrusted = { canInstall: false, pack: null, task: null }
  ipcMain.handle(dictionaryChannels.analyze, (event, text: unknown) =>
    trusted(event) && typeof text === 'string' && text.length <= 4000
      ? api.analyze(text)
      : { ok: false, code: 'invalid_text' }
  )
  ipcMain.handle(dictionaryChannels.status, (event) => (trusted(event) ? api.status() : untrusted))
  ipcMain.handle(dictionaryChannels.install, (event) =>
    trusted(event) ? api.install() : untrusted
  )
  ipcMain.handle(dictionaryChannels.lookup, (event, query: unknown) =>
    trusted(event) && typeof query === 'string' && query.length <= 256
      ? api.lookup(query)
      : { ok: false, code: 'invalid_query' }
  )
  ipcMain.handle(dictionaryChannels.imported, (event) =>
    trusted(event) ? api.imported() : { ok: false, code: 'database_unavailable' }
  )
  ipcMain.handle(dictionaryChannels.proposeImport, (event) =>
    trusted(event) ? api.proposeImport() : { ok: false, code: 'cancelled' }
  )
  ipcMain.handle(dictionaryChannels.confirmImport, (event, token: unknown, include: unknown) =>
    trusted(event) &&
    typeof token === 'string' &&
    token.length <= 64 &&
    Array.isArray(include) &&
    include.length <= 30 &&
    include.every((name) => typeof name === 'string' && name.length <= 255)
      ? api.confirmImport(token, include as string[])
      : { ok: false, code: 'expired' }
  )
  // 0108: the shape is checked here; values (title, ID) again in the use case.
  ipcMain.handle(dictionaryChannels.change, (event, request: unknown) =>
    trusted(event) && isChangeRequest(request)
      ? api.change(request)
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(dictionaryChannels.purge, (event, id: unknown) =>
    trusted(event) && typeof id === 'string' && id.length <= 64
      ? api.purge(id)
      : { ok: false, code: 'invalid_request' }
  )
  // 0108 styles: shapes here; every value is checked again in the use case.
  const id = (value: unknown) => typeof value === 'string' && value.length <= 64
  ipcMain.handle(dictionaryChannels.style, (event, value: unknown) =>
    trusted(event) && id(value)
      ? api.style(value as string)
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(dictionaryChannels.styleVersion, (event, value: unknown, revision: unknown) =>
    trusted(event) && id(value) && id(revision)
      ? api.styleVersion(value as string, revision as string)
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(
    dictionaryChannels.saveStyle,
    (event, value: unknown, style: unknown, expected: unknown) =>
      trusted(event) &&
      id(value) &&
      !!style &&
      typeof style === 'object' &&
      (expected === null || id(expected))
        ? api.saveStyle(value as string, style as DictionaryStyle, expected as string | null)
        : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(dictionaryChannels.previewEntry, (event, value: unknown, word: unknown) =>
    trusted(event) && id(value) && typeof word === 'string' && word.length <= 256
      ? api.previewEntry(value as string, word)
      : { ok: false, code: 'not_found' }
  )
  ipcMain.handle(dictionaryChannels.importCss, (event) =>
    trusted(event) ? api.importCss() : { ok: false, code: 'cancelled' }
  )
  return () => {
    for (const channel of Object.values(dictionaryChannels)) ipcMain.removeHandler(channel)
  }
}
