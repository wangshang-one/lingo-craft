import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { reviewChannels, type ReviewApi } from '../../shared/contracts/review'

// Thin bridge (0087): checks the sender and the shape; the database thread checks
// every field again.
export function registerReviewIpc(
  getWindow: () => BrowserWindow | null,
  api: ReviewApi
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
  ipcMain.handle(reviewChannels.queue, (event, options) =>
    trusted(event) ? api.queue(options) : { ok: false, code: 'failed' }
  )
  ipcMain.handle(reviewChannels.begin, (event) =>
    trusted(event) ? api.begin() : { ok: false, code: 'failed' }
  )
  ipcMain.handle(reviewChannels.end, (event, sessionId) =>
    trusted(event) && id(sessionId) ? api.end(sessionId) : undefined
  )
  ipcMain.handle(reviewChannels.submit, (event, input) =>
    trusted(event) ? api.submit(input) : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(reviewChannels.undo, (event, sessionId, requestId) =>
    trusted(event) && id(sessionId) && id(requestId)
      ? api.undo(sessionId, requestId)
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(reviewChannels.settings, (event, limit) =>
    trusted(event) ? api.settings(limit) : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(reviewChannels.stats, (event, kind) =>
    trusted(event) ? api.stats(kind) : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(
    reviewChannels.answer,
    (event, requestId: unknown, entryId: unknown, rating: unknown) =>
      trusted(event) && id(requestId) && id(entryId) && [1, 2, 3, 4].includes(rating as number)
        ? api.answer(requestId, entryId, rating as 1 | 2 | 3 | 4)
        : { ok: false, code: 'invalid_request' }
  )
  return () => {
    for (const channel of Object.values(reviewChannels)) ipcMain.removeHandler(channel)
  }
}
