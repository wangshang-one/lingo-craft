import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { openChatFiles, type StoredAttachment } from './chat-files'
import type { SaveChatInput } from '../use-cases/chats'
import type { ChatRetention } from '../../shared/contracts/chats'

// The chat thread (0110): the only owner of chats.sqlite. Commands run one at a
// time, in the order they arrive. Inputs were checked by the host.
if (!isMainThread && workerData?.tag === 'chats') {
  const ready = openChatFiles(workerData.root as string)
  void ready.catch(() => undefined)
  // A late save cannot undo an explicit deletion during this session.
  const deleted = new Set<string>()
  let queue: Promise<unknown> = Promise.resolve()
  parentPort!.on(
    'message',
    (message: { id: number; command: string; input: Record<string, unknown> }) => {
      queue = queue.then(async () => {
        try {
          const files = await ready
          let value: unknown = null
          switch (message.command) {
            case 'list':
              value = files.list()
              break
            case 'open':
              value = files.open(message.input.id as string)
              break
            case 'save': {
              const chat = message.input.chat as SaveChatInput
              if (deleted.has(chat.id)) throw Error('not_found')
              value = files.save(
                chat,
                (message.input.files as StoredAttachment[] | undefined) ?? []
              )
              break
            }
            case 'files':
              value = files.files(message.input.ids as string[])
              break
            case 'remove':
              value = files.remove(message.input.id as string)
              break
            case 'clear':
              value = files.clear(message.input.ids as string[])
              break
            case 'retention':
              value = files.retention()
              break
            case 'previewRetention':
              value = files.previewRetention(message.input.retention as ChatRetention)
              break
            case 'setRetention':
              value = files.setRetention(
                message.input.retention as ChatRetention,
                message.input.ids as string[]
              )
              break
            case 'prune':
              value = files.prune()
              break
            case 'close':
              files.close()
              parentPort!.postMessage({ id: message.id, ok: true, value: null })
              parentPort!.close()
              return
            default:
              throw new Error('invalid_request')
          }
          if (message.command === 'remove') deleted.add(message.input.id as string)
          if (message.command === 'clear' || message.command === 'setRetention')
            for (const id of message.input.ids as string[]) deleted.add(id)
          parentPort!.postMessage({ id: message.id, ok: true, value })
        } catch (error) {
          parentPort!.postMessage({
            id: message.id,
            ok: false,
            code: error instanceof Error ? error.message : 'failed'
          })
        }
      })
    }
  )
}
