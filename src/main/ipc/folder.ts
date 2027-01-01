import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import type { FolderApp, Offer } from '../folder-app'

export function registerFolderIpc(
  window: () => BrowserWindow | null,
  folder: FolderApp,
  closeNow: () => void
) {
  let offered: Offer | null = null
  let move: import('../../shared/contracts/folder').MoveOffer | null = null
  let latestLook = 0
  let pending: { id: string; resolve: (ok: boolean) => void } | null = null
  const channels: string[] = []
  function handle(name: string, run: (...args: unknown[]) => unknown) {
    const channel = 'folder:' + name
    channels.push(channel)
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const page = window()?.webContents
      if (!page || event.sender !== page || event.senderFrame !== page.mainFrame)
        throw Error('Invalid sender')
      return run(...args)
    })
  }
  function requireInput(valid: boolean): asserts valid {
    if (!valid) throw Error('Invalid folder request')
  }
  let locale: import('../../shared/contracts/preferences').UiLocale = 'zh-CN'
  handle('language', (...args) => {
    const [value] = args
    if (args.length !== 1 || (value !== 'en' && value !== 'ja' && value !== 'zh-CN'))
      throw Error('Invalid language')
    locale = value
  })
  handle('status', (...args) => {
    requireInput(!args.length)
    return folder.status()
  })
  handle('noted', (...args) => {
    const [upTo] = args
    requireInput(
      args.length === 1 && typeof upTo === 'number' && Number.isSafeInteger(upTo) && upTo > 0
    )
    return folder.noted(upTo)
  })
  handle('look', async (...args) => {
    const [waiting, find] = args
    requireInput(
      args.length <= 2 &&
        (waiting === true || waiting === undefined) &&
        (find === true || find === undefined) &&
        !(waiting && find)
    )
    const token = ++latestLook
    offered = null
    move = null
    try {
      const offer = await folder.look(waiting, find)
      if (token !== latestLook) return null
      offered = offer
      return offer
    } catch (error) {
      if (token !== latestLook) return null
      throw error
    }
  })
  handle('cancel', (...args) => {
    requireInput(!args.length)
    if (!folder.cancel()) return false
    latestLook++
    offered = null
    move = null
    return true
  })
  handle('look-move', async (...args) => {
    requireInput(!args.length)
    const token = ++latestLook
    offered = null
    move = null
    const result = await folder.lookMove()
    if (token !== latestLook) return null
    return (move = result)
  })
  handle('move', (...args) => {
    const [offer, synced] = args
    requireInput(args.length === 2 && typeof synced === 'boolean')
    if (!move || JSON.stringify(offer) !== JSON.stringify(move)) return 'refused'
    return folder.move(move, synced)
  })
  handle('move-answer', (...args) => {
    const answer = args[0]
    requireInput(args.length === 1)
    if (
      answer === 'again' ||
      answer === 'without' ||
      answer === 'cancel' ||
      answer === 'out' ||
      answer === 'back'
    )
      return folder.moveAnswer(answer)
    requireInput(
      !!answer && typeof answer === 'object' && 'root' in answer && typeof answer.root === 'string'
    )
    return folder.moveAnswer({ root: answer.root })
  })
  handle('choose', (...args) => {
    const [offer, answer, lose] = args
    requireInput(args.length <= 3 && (lose === undefined || lose === true))
    if (
      !offered ||
      JSON.stringify(offer) !== JSON.stringify(offered) ||
      !(answer === 'open' || answer === 'start' || answer === 'wait')
    )
      return 'refused'
    return folder.choose(offered, answer, lose)
  })
  handle('release', (...args) => {
    requireInput(args.length === 1 && Number.isSafeInteger(args[0]))
    return folder.release(Number(args[0]))
  })
  handle('putBack', (...args) => {
    requireInput(!args.length)
    return folder.putBack()
  })
  handle('request', (...args) => {
    const moment = args[0]
    if (args.length !== 1 || !(moment === 'full' || moment === 'saved-note' || moment === 'leave'))
      throw Error('Invalid moment')
    folder.request(moment)
  })
  handle('close-now', (...args) => {
    requireInput(!args.length)
    closeNow()
  })
  handle('saved', (...args) => {
    const [id, ok] = args
    if (args.length !== 2 || typeof id !== 'string' || typeof ok !== 'boolean')
      throw Error('Invalid reply')
    if (pending?.id === id) {
      pending.resolve(ok)
      pending = null
    }
  })
  return {
    language: () => locale,
    savePages() {
      const page = window()?.webContents
      if (!page || page.isDestroyed()) return Promise.resolve(true)
      const id = randomUUID()
      return new Promise<boolean>((resolve) => {
        pending = { id, resolve }
        page.send('folder:save', id)
      })
    },
    resumePages() {
      pending = null
      window()?.webContents.send('folder:resume')
    },
    unregister() {
      for (const channel of channels) ipcMain.removeHandler(channel)
    }
  }
}
