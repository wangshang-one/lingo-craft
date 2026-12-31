import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  notesChannels,
  type NoteListResult,
  type NoteReadResult,
  type NoteReconcileResult,
  type NoteSaveResult,
  type NotesStatus
} from '../../shared/contracts/notes'
import { DatabaseError, type DatabaseClient } from '../database'

const MAX_ID_LENGTH = 200

// Thin bridge (M3): checks the sender, fixes the change source to 'ui' and forwards
// to the database thread. Validation and saving rules live in the note use case.
export interface NotesIpc {
  unregister(): void
  // Resolves once every note request received so far has been answered. Quit waits
  // for this before closing the database, so a page's last save is not refused.
  settle(): Promise<void>
}

export function registerNotesIpc(
  getWindow: () => BrowserWindow | null,
  database: Promise<DatabaseClient | null>,
  saved?: () => void
): NotesIpc {
  const inFlight = new Set<Promise<unknown>>()
  const observed = new Set<number>()
  function trusted(event: IpcMainInvokeEvent): boolean {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const invalid = { kind: 'rejected', reason: 'invalid_request' } as const
  function forward<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const request = (async (): Promise<T> => {
      const client = await database
      if (!client) return { kind: 'unresolved', reason: 'database_unavailable' } as T
      try {
        return await work(client)
      } catch (error) {
        // The thread stopped or refused the message: the save may need reconciling.
        return {
          kind: 'unresolved',
          reason: error instanceof DatabaseError ? error.code : 'database_error'
        } as T
      }
    })()
    inFlight.add(request)
    void request.finally(() => inFlight.delete(request))
    return request
  }
  const id = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
  ipcMain.handle(notesChannels.browse, (event, options) =>
    trusted(event) ? forward((c) => c.call('notes.browse', options ?? {})) : invalid
  )
  ipcMain.handle(notesChannels.details, (event, noteId) =>
    trusted(event) && id(noteId) ? forward((c) => c.call('notes.details', { noteId })) : invalid
  )
  ipcMain.handle(notesChannels.life, (event, input) =>
    trusted(event)
      ? forward((c) => c.call('notes.life', input))
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(notesChannels.lifeOutcome, (event, requestId) =>
    trusted(event) && id(requestId)
      ? forward((c) => c.call('notes.lifeOutcome', { requestId }))
      : invalid
  )
  ipcMain.handle(notesChannels.purge, (event, input) =>
    trusted(event)
      ? forward((c) => c.call('notes.purge', input))
      : { ok: false, code: 'invalid_request' }
  )
  ipcMain.handle(notesChannels.seen, (event, conflictId) =>
    trusted(event) && id(conflictId)
      ? forward((c) => c.call('notes.seen', { conflictId }))
      : undefined
  )

  ipcMain.handle(notesChannels.status, async (event): Promise<NotesStatus> => {
    const client = trusted(event) ? await database : null
    return client
      ? { available: true, libraryId: client.status.libraryId }
      : { available: false, reason: 'database_unavailable' }
  })
  ipcMain.handle(
    notesChannels.list,
    (event, query?: unknown): Promise<NoteListResult> | NoteListResult =>
      trusted(event) && (query === undefined || (typeof query === 'string' && query.length <= 200))
        ? forward((client) =>
            client.call('notes.list', typeof query === 'string' ? { query } : null)
          )
        : invalid
  )
  ipcMain.handle(notesChannels.editing, (event, sessionId: unknown, noteId: unknown) => {
    if (!trusted(event) || !id(sessionId) || !(noteId === null || id(noteId))) return
    if (!observed.has(event.sender.id)) {
      observed.add(event.sender.id)
      const clear = () => {
        void forward((client) => client.call('notes.clearEditors', null))
      }
      event.sender.on('render-process-gone', clear)
      event.sender.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear()
      })
    }
    return forward((client) => client.call('notes.editing', { sessionId, noteId }))
  })
  ipcMain.handle(
    notesChannels.read,
    (event, noteId: unknown, revision?: unknown): Promise<NoteReadResult> | NoteReadResult =>
      trusted(event) && id(noteId) && (revision === undefined || id(revision))
        ? forward((client) =>
            client.call('notes.read', revision === undefined ? { noteId } : { noteId, revision })
          )
        : invalid
  )
  ipcMain.handle(
    notesChannels.save,
    (event, request: unknown): Promise<NoteSaveResult> | NoteSaveResult =>
      trusted(event)
        ? forward(async (client) => {
            const result = await client.call('notes.submit', { source: 'ui', request })
            if (result.kind === 'committed') saved?.()
            return result
          })
        : invalid
  )
  ipcMain.handle(
    notesChannels.requestOutcome,
    (
      event,
      useCase: unknown,
      requestId: unknown
    ): Promise<NoteReconcileResult> | NoteReconcileResult =>
      trusted(event) && typeof useCase === 'string' && id(requestId)
        ? forward((client) =>
            client.call('notes.outcome', { source: 'ui', request: { useCase, requestId } })
          )
        : invalid
  )
  ipcMain.handle(
    notesChannels.reconcile,
    (event, request: unknown): Promise<NoteReconcileResult> | NoteReconcileResult =>
      trusted(event)
        ? forward((client) => client.call('notes.reconcile', { source: 'ui', request }))
        : invalid
  )
  return {
    unregister() {
      for (const channel of Object.values(notesChannels)) ipcMain.removeHandler(channel)
    },
    async settle() {
      while (inFlight.size) await Promise.allSettled([...inFlight])
    }
  }
}
