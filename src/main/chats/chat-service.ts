import { Worker } from 'node:worker_threads'
import {
  CHAT_LIMITS,
  type ChatRetention,
  type ChatsApi,
  type ChatSummary,
  type SavedChat
} from '../../shared/contracts/chats'
import {
  chatToSave,
  savedAttachmentIds,
  storedRecords,
  validChatId,
  validRetention
} from '../use-cases/chats'
import type { StoredAttachment } from './chat-files'

const DAY_MS = 24 * 60 * 60 * 1000

// Host side of saved conversations (0110): starts the chat thread, checks every
// input, and removes expired conversations at start and once a day.
export function createChatService(deps: {
  readonly root: string
  readonly workerFile: string
  readonly log?: (message: string) => void
  readonly attachments?: {
    held(id: string): StoredAttachment | null
    saved(items: readonly StoredAttachment[]): void
  }
}) {
  const log = deps.log ?? ((message: string) => console.error(message))
  const validIds = (ids: unknown) =>
    Array.isArray(ids) &&
    ids.length <= CHAT_LIMITS.conversations &&
    Array.from(ids).every(validChatId)
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  let sequence = 0
  let failed: Error | null = null
  const fail = (error: Error) => {
    failed ??= error
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  const thread = new Worker(deps.workerFile, { workerData: { tag: 'chats', root: deps.root } })
  thread.on('message', (reply: { id: number; ok: boolean; value: unknown; code?: string }) => {
    const request = pending.get(reply.id)
    if (!request) return
    pending.delete(reply.id)
    if (reply.ok) request.resolve(reply.value)
    else request.reject(new Error(reply.code ?? 'failed'))
  })
  thread.on('error', fail)
  thread.on('exit', () => fail(new Error('Chat thread closed')))

  function call<T>(command: string, input: Record<string, unknown> = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (failed) return reject(failed)
      const id = ++sequence
      pending.set(id, { resolve: (value) => resolve(value as T), reject })
      thread.postMessage({ id, command, input })
    })
  }

  const prune = () =>
    call<number>('prune').catch((error: unknown) => {
      log(`Saved chats: cleanup failed (${error instanceof Error ? error.message : 'failed'})`)
      return 0
    })
  void prune()
  const daily = setInterval(() => void prune(), DAY_MS)
  daily.unref()

  const unavailable = { ok: false as const, code: 'unavailable' as const }
  const api: ChatsApi = {
    async list() {
      try {
        return { ok: true, chats: await call<ChatSummary[]>('list') }
      } catch {
        return unavailable
      }
    },
    async open(id) {
      if (!validChatId(id)) return { ok: false, code: 'invalid_request' }
      try {
        const chat = await call<SavedChat | null>('open', { id })
        return chat ? { ok: true, chat } : { ok: false, code: 'not_found' }
      } catch {
        return unavailable
      }
    },
    async save(input) {
      const checked = chatToSave(input)
      if (checked.kind === 'rejected') return { ok: false, code: checked.reason }
      try {
        const named = savedAttachmentIds(checked.chat.items)
        const held = named
          .map((id) => deps.attachments?.held(id) ?? null)
          .filter((file) => file !== null)
        const stored = await call<{ removed: number; omitted: boolean; missing?: string[] }>(
          'save',
          { chat: checked.chat, files: held }
        )
        deps.attachments?.saved(held)
        const dropped = checked.chat.dropped ?? []
        const records = storedRecords(checked.chat)
        return {
          ok: true,
          removed: stored.removed,
          ...(stored.missing?.length ? { missing: stored.missing } : {}),
          ...(stored.omitted ? { omitted: true as const } : {}),
          ...(dropped.length ? { dropped } : {}),
          ...(records.length ? { records } : {})
        }
      } catch {
        return unavailable
      }
    },
    async remove(id) {
      if (!validChatId(id)) return { ok: false, code: 'invalid_request' }
      try {
        return (await call<boolean>('remove', { id }))
          ? { ok: true }
          : { ok: false, code: 'not_found' }
      } catch {
        return unavailable
      }
    },
    async clear(ids) {
      if (!validIds(ids)) return { ok: false, code: 'invalid_request' }
      try {
        const removedIds = await call<string[]>('clear', { ids })
        return { ok: true, removedIds }
      } catch {
        return unavailable
      }
    },
    async settings() {
      try {
        return { ok: true, retention: await call<ChatRetention>('retention') }
      } catch {
        return unavailable
      }
    },
    async previewRetention(retention) {
      if (!validRetention(retention)) return { ok: false, code: 'invalid_request' }
      try {
        return { ok: true, ids: await call<string[]>('previewRetention', { retention }) }
      } catch {
        return unavailable
      }
    },
    async setRetention(retention, ids) {
      if (!validRetention(retention) || !validIds(ids))
        return { ok: false, code: 'invalid_request' }
      try {
        const removedIds = await call<string[]>('setRetention', { retention, ids })
        return { ok: true, removed: removedIds.length, removedIds }
      } catch {
        return unavailable
      }
    }
  }

  let closing: Promise<void> | null = null
  return {
    api,
    files: (ids: readonly string[]) => call<StoredAttachment[]>('files', { ids }),
    close(): Promise<void> {
      clearInterval(daily)
      closing ??= (async () => {
        try {
          if (!failed) await call('close')
        } catch {
          /* Already closed or broken: terminating below is enough. */
        } finally {
          failed ??= new Error('Chat thread closed')
          await thread.terminate()
        }
      })()
      return closing
    }
  }
}

export type ChatService = ReturnType<typeof createChatService>
