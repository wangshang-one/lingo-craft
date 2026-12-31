import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  AI_ATTACHMENT_LIMITS,
  AI_PROVIDERS,
  AI_PROPOSAL_STATUSES,
  aiChannels,
  isChatgptRegistrationId,
  type AiApi,
  type AiProvider,
  type AiProposalStatus,
  type AiTarget
} from '../../shared/contracts/ai'
import { validChatRequest } from '../modules/ai'

// Thin bridge (0091, 0093): checks the sender and the rough shape; the host
// checks every value again. A key only travels from the page to here, never back.
export function registerAiIpc(
  getWindow: () => BrowserWindow | null,
  api: AiApi,
  allowGenerationTest = false
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const invalid = { ok: false, code: 'invalid_request' } as const
  const text = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= limit
  const provider = (value: unknown): value is AiProvider =>
    AI_PROVIDERS.includes(value as AiProvider)
  const target = (value: unknown): value is AiTarget => value === 'chatgpt' || provider(value)
  const unsubscribe = api.onChatEvent((message) => {
    const window = getWindow()
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(aiChannels.chatEvent, message)
  })
  ipcMain.handle(aiChannels.chatStart, (event, request: unknown) =>
    trusted(event) && validChatRequest(request) ? api.chatStart(request) : invalid
  )
  // 0117: files for the assistant. Dropped or pasted bytes are checked again there.
  ipcMain.handle(aiChannels.attachPick, async (event, batch?: unknown) => {
    if (!trusted(event)) return invalid
    if (batch === undefined) return api.attachPick()
    if (!text(batch, 64)) return invalid
    const frame = event.senderFrame
    let sent = 0
    const result = await api.attachPick((file) => {
      if (!frame || frame.detached) {
        if ('result' in file && file.result.ok)
          void api.attachRelease(file.result.added.map((item) => item.id))
        return
      }
      frame.send(aiChannels.attachPick, batch, file)
      sent++
    })
    // A streamed choice has already sent its answers, including the list of names.
    return result.ok && sent ? sent : result
  })
  ipcMain.handle(aiChannels.saveReplyFile, (event, name: unknown, content: unknown) =>
    trusted(event) && text(name, 220) && typeof content === 'string' && content.length <= 98_304
      ? api.saveReplyFile(name, content)
      : 'failed'
  )
  ipcMain.handle(aiChannels.attachAdd, (event, name: unknown, bytes: unknown) =>
    trusted(event) && text(name, 1000) && bytes instanceof Uint8Array
      ? api.attachAdd(name, bytes)
      : invalid
  )
  const fileIds = (ids: unknown): ids is string[] =>
    Array.isArray(ids) &&
    ids.length <= 400 &&
    Array.from(ids).every((id) => typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id))
  ipcMain.handle(aiChannels.attachRelease, (event, ids: unknown) =>
    trusted(event) && fileIds(ids) ? api.attachRelease(ids) : undefined
  )
  ipcMain.handle(aiChannels.attachTake, (event, ids: unknown) =>
    trusted(event) && fileIds(ids) && ids.length <= AI_ATTACHMENT_LIMITS.perMessage
      ? api.attachTake(ids)
      : { ok: false, code: 'failed', missing: [] }
  )
  ipcMain.handle(aiChannels.chatCancel, (event, turnId: unknown) =>
    trusted(event) && text(turnId, 100) ? api.chatCancel(turnId) : undefined
  )
  ipcMain.handle(
    aiChannels.readerPageResponse,
    (
      event,
      turnId: unknown,
      requestId: unknown,
      page: Parameters<AiApi['readerPageResponse']>[2]
    ) =>
      trusted(event) && text(turnId, 100) && text(requestId, 100)
        ? api.readerPageResponse(turnId, requestId, page)
        : undefined
  )
  ipcMain.handle(
    aiChannels.proposalResponse,
    (event, turnId: unknown, proposalId: unknown, status: unknown) =>
      trusted(event) &&
      text(turnId, 100) &&
      text(proposalId, 108) &&
      AI_PROPOSAL_STATUSES.includes(status as AiProposalStatus)
        ? api.proposalResponse(turnId, proposalId, status as AiProposalStatus)
        : undefined
  )
  ipcMain.handle(aiChannels.status, (event) =>
    trusted(event) ? api.status() : { ok: false, code: 'failed' }
  )
  ipcMain.handle(aiChannels.signIn, (event, options: unknown) => {
    const supplied = options as {
      otherAccount?: unknown
      enablePlan?: unknown
      registrationId?: unknown
    } | null
    const id = supplied?.registrationId
    if (!trusted(event) || (id !== undefined && !isChatgptRegistrationId(id))) return invalid
    return api.signIn({
      otherAccount: supplied?.otherAccount === true,
      enablePlan: supplied?.enablePlan === true,
      ...(typeof id === 'string' ? { registrationId: id } : {})
    })
  })
  ipcMain.handle(aiChannels.cancelSignIn, (event) =>
    trusted(event) ? api.cancelSignIn() : undefined
  )
  ipcMain.handle(aiChannels.signOut, (event, id: unknown) =>
    trusted(event) && (id === undefined || isChatgptRegistrationId(id)) ? api.signOut(id) : invalid
  )
  ipcMain.handle(aiChannels.selectChatgpt, (event, id: unknown) =>
    trusted(event) && isChatgptRegistrationId(id) ? api.selectChatgpt(id) : invalid
  )
  ipcMain.handle(aiChannels.setChatgptEnabled, (event, id: unknown, enabled: unknown) =>
    trusted(event) && isChatgptRegistrationId(id) && typeof enabled === 'boolean'
      ? api.setChatgptEnabled(id, enabled)
      : invalid
  )
  ipcMain.handle(aiChannels.forgetChatgpt, (event, id: unknown) =>
    trusted(event) && isChatgptRegistrationId(id) ? api.forgetChatgpt(id) : invalid
  )
  ipcMain.handle(aiChannels.setMode, (event, mode: unknown) =>
    trusted(event) && (mode === 'chatgpt' || mode === 'api') ? api.setMode(mode) : invalid
  )
  ipcMain.handle(aiChannels.saveKey, (event, which: unknown, key: unknown) =>
    trusted(event) && provider(which) && text(key, 400) ? api.saveKey(which, key) : invalid
  )
  ipcMain.handle(aiChannels.clearKey, (event, which: unknown) =>
    trusted(event) && provider(which) ? api.clearKey(which) : invalid
  )
  ipcMain.handle(aiChannels.useProvider, (event, which: unknown) =>
    trusted(event) && provider(which) ? api.useProvider(which) : invalid
  )
  ipcMain.handle(aiChannels.setApiEnabled, (event, which: unknown, enabled: unknown) =>
    trusted(event) && provider(which) && typeof enabled === 'boolean'
      ? api.setApiEnabled(which, enabled)
      : invalid
  )
  ipcMain.handle(aiChannels.models, (event, which: unknown, id: unknown) =>
    trusted(event) && target(which) && (id === undefined || isChatgptRegistrationId(id))
      ? api.models(which, id)
      : invalid
  )
  ipcMain.handle(
    aiChannels.setModel,
    (event, which: unknown, model: unknown, effort: unknown, id: unknown) =>
      trusted(event) &&
      target(which) &&
      text(model, 100) &&
      (effort === null || text(effort, 16)) &&
      (id === undefined || isChatgptRegistrationId(id))
        ? api.setModel(which, model, effort, id)
        : invalid
  )
  ipcMain.handle(aiChannels.test, (event, which: unknown) =>
    allowGenerationTest && trusted(event) && target(which)
      ? api.test(which)
      : { ...invalid, detail: null }
  )
  // 0109: the address is checked again (http/https only) before the browser opens.
  ipcMain.handle(aiChannels.openSource, (event, url: unknown) =>
    trusted(event) && typeof url === 'string' && url.length <= 2048
      ? api.openSource(url)
      : undefined
  )
  ipcMain.handle(aiChannels.setAutoApply, (event, on: unknown) =>
    trusted(event) && typeof on === 'boolean'
      ? api.setAutoApply(on)
      : { ok: false, code: 'invalid_request' }
  )
  return () => {
    unsubscribe()
    for (const channel of Object.values(aiChannels)) ipcMain.removeHandler(channel)
  }
}
