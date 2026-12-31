import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { wordsChannels, type WordsApi } from '../../shared/contracts/words'

// Thin bridge (0086): checks the sender and the rough shape; the database thread
// checks every field.
export function registerWordsIpc(getWindow: () => BrowserWindow | null, api: WordsApi): () => void {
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
  const object = (value: unknown): value is object => !!value && typeof value === 'object'
  const invalid = { ok: false, code: 'invalid_request' } as const
  ipcMain.handle(wordsChannels.exampleTarget, (event, target: unknown) =>
    trusted(event) && object(target)
      ? api.exampleTarget(target as Parameters<WordsApi['exampleTarget']>[0])
      : invalid
  )
  ipcMain.handle(wordsChannels.saveExamples, (event, request: unknown) =>
    trusted(event) && object(request)
      ? api.saveExamples(request as Parameters<WordsApi['saveExamples']>[0])
      : invalid
  )
  ipcMain.handle(wordsChannels.deleteExample, (event, exampleId: unknown) =>
    trusted(event) && id(exampleId) ? api.deleteExample(exampleId) : invalid
  )
  ipcMain.handle(wordsChannels.requestOutcome, (event, lookup: unknown) =>
    trusted(event) && object(lookup)
      ? api.requestOutcome(lookup as Parameters<WordsApi['requestOutcome']>[0])
      : invalid
  )
  ipcMain.handle(wordsChannels.list, (event, query?: unknown) =>
    trusted(event) && (query === undefined || (typeof query === 'string' && query.length <= 200))
      ? api.list(query)
      : invalid
  )
  ipcMain.handle(wordsChannels.save, (event, request: unknown) =>
    trusted(event) && object(request)
      ? api.save(request as Parameters<WordsApi['save']>[0])
      : invalid
  )
  ipcMain.handle(wordsChannels.unsave, (event, entryId: unknown) =>
    trusted(event) && id(entryId) ? api.unsave(entryId) : invalid
  )
  ipcMain.handle(wordsChannels.restore, (event, entryId: unknown) =>
    trusted(event) && id(entryId) ? api.restore(entryId) : invalid
  )
  ipcMain.handle(wordsChannels.detail, (event, entryId: unknown) =>
    trusted(event) && id(entryId) ? api.detail(entryId) : invalid
  )
  ipcMain.handle(wordsChannels.saveExcerpt, (event, requestId: unknown, excerpt: unknown) =>
    trusted(event) && id(requestId) && object(excerpt)
      ? api.saveExcerpt(requestId, excerpt as Parameters<WordsApi['saveExcerpt']>[1])
      : invalid
  )
  ipcMain.handle(wordsChannels.excerpts, (event) => (trusted(event) ? api.excerpts() : invalid))
  ipcMain.handle(wordsChannels.savedSources, (event, sourceIds: unknown) =>
    trusted(event) && Array.isArray(sourceIds) && sourceIds.length <= 200
      ? api.savedSources(sourceIds as number[])
      : []
  )
  return () => {
    for (const channel of Object.values(wordsChannels)) ipcMain.removeHandler(channel)
  }
}
