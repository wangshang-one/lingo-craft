import threads, { type Worker, type WorkerOptions } from 'node:worker_threads'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createChatService } from '../src/main/chats/chat-service'
import type { AttachmentHost } from '../src/main/ai/attachments'

// One folder (0136), F13: the real store of the conversations (the service, its thread, SQLite on
// the disk), with a gate in front of the thread. Each command of the service waits at the gate until
// the test lets the store do it, and its answer waits until the test lets it come. So "is late" is
// an event of its own, before the store has done it and after. The store fails for real: its file
// refuses the write. Beside it a connection of the test looks at what the file has.

export interface StoreSetting {
  // Of CHAT_LIMITS, in the thread only.
  readonly limits: Readonly<Record<string, number>>
  // How many days have passed, for the clock of the thread.
  readonly days: SharedArrayBuffer
}
interface Reply {
  readonly id: number
  readonly ok: boolean
  readonly value?: unknown
  readonly code?: string
}
export interface Command {
  readonly id: number
  readonly command: string
  readonly input: Record<string, unknown>
  reply?: Reply
}
// What the file has: the conversations with the files that they name, and the contents.
export interface OnDisk {
  readonly chats: ReadonlyMap<string, readonly string[]>
  readonly files: ReadonlyMap<string, ReadonlyMap<string, Buffer>>
}

const WRITES = ['save', 'remove', 'clear', 'setRetention', 'prune']
const RealWorker = threads.Worker

export async function openGatedStore(limits: Readonly<Record<string, number>>) {
  const root = await mkdtemp(path.join(tmpdir(), 'lingo-craft-assistant-files-'))
  const days = new SharedArrayBuffer(4)
  const passed = new Int32Array(days)
  // The commands that the service has given and whose answers have not come, in their order.
  const queue: Command[] = []
  let open = true
  let answered: (reply: Reply) => void = () => {}
  const replies = new Map<number, (reply: Reply) => void>()
  let post: (message: unknown) => void = () => {}
  const run = (command: Command) =>
    new Promise<Reply>((resolve) => {
      replies.set(command.id, resolve)
      post(command)
    })
  class GatedWorker extends RealWorker {
    constructor(file: string | URL, options: WorkerOptions = {}) {
      super(file, { ...options, workerData: { ...options.workerData, setting: { limits, days } } })
      post = (message) => super.postMessage(message)
      super.on('message', (reply: Reply) => {
        replies.get(reply.id)?.(reply)
        replies.delete(reply.id)
      })
    }
    override postMessage(message: Command) {
      if (open) void run(message).then((reply) => answered(reply))
      else queue.push({ id: message.id, command: message.command, input: message.input })
    }
    override on(event: string, listener: (value: never) => void): this {
      if (event !== 'message') return super.on(event, listener as () => void)
      answered = listener as (reply: Reply) => void
      return this
    }
  }
  // The service makes its thread itself.
  threads.Worker = GatedWorker as unknown as typeof Worker
  syncBuiltinESMExports()
  let host: AttachmentHost | null = null
  let service: ReturnType<typeof createChatService>
  try {
    service = createChatService({
      root,
      workerFile: path.resolve('tests/assistant-files-worker.ts'),
      attachments: {
        held: (id) => host?.held(id) ?? null,
        saved: (items) => host?.saved(items)
      }
    })
  } finally {
    threads.Worker = RealWorker
    syncBuiltinESMExports()
  }
  await service.api.list()
  const db = new DatabaseSync(path.join(root, 'chats.sqlite'))
  db.exec(`PRAGMA synchronous = OFF; CREATE TABLE test_refuses (now INTEGER);
    CREATE TRIGGER test_refuses_new BEFORE INSERT ON chats WHEN EXISTS (SELECT 1 FROM test_refuses)
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;
    CREATE TRIGGER test_refuses_gone BEFORE DELETE ON chats WHEN EXISTS (SELECT 1 FROM test_refuses)
      BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END;`)
  const chatsNow = db.prepare('SELECT id, items_json FROM chats ORDER BY id')
  const filesNow = db.prepare('SELECT chat_id, id, content FROM attachments ORDER BY rowid')
  const waiting = () => queue.find(({ reply }) => !reply)
  let cleaning = 0

  return {
    service,
    holds(next: AttachmentHost | null) {
      host = next
    },
    // While it is open, each command goes through and is answered at once.
    async through<T>(work: () => Promise<T>): Promise<T> {
      const before = open
      open = true
      try {
        return await work()
      } finally {
        open = before
      }
    },
    shut() {
      open = false
    },
    // The first command that the store has not done, and the first answer that has not come.
    waiting,
    first: (): Command | undefined => queue[0],
    async does(): Promise<Command> {
      const command = waiting()!
      command.reply = await run(command)
      return command
    },
    async fails(): Promise<Command> {
      const command = waiting()!
      if (!WRITES.includes(command.command)) {
        // A reading that fails: SQLite cannot be made to do that here, so the gate says it.
        command.reply = { id: command.id, ok: false, code: 'disk I/O error' }
        return command
      }
      db.exec('INSERT INTO test_refuses VALUES (1)')
      try {
        command.reply = await run(command)
      } finally {
        db.exec('DELETE FROM test_refuses')
      }
      return command
    },
    answers(): Command {
      const command = queue.shift()!
      answered(command.reply!)
      return command
    },
    // The clearing by age that the service starts each day: the same command.
    cleans() {
      queue.push({ id: --cleaning, command: 'prune', input: {} })
    },
    passes(count: number) {
      Atomics.add(passed, 0, count)
    },
    onDisk(): OnDisk {
      const files = new Map<string, Map<string, Buffer>>()
      for (const row of filesNow.all()) {
        const chat = String(row.chat_id)
        if (!files.has(chat)) files.set(chat, new Map())
        files.get(chat)!.set(String(row.id), Buffer.from(row.content as Uint8Array))
      }
      const chats = new Map(
        chatsNow.all().map((row) => {
          const items = JSON.parse(String(row.items_json)) as { attachments?: { id: string }[] }[]
          const named = items.flatMap(({ attachments = [] }) => attachments.map(({ id }) => id))
          return [String(row.id), [...new Set(named)]]
        })
      )
      return { chats, files }
    },
    // Between two orders: what an order has left open (it broke a rule) comes to its end.
    async empty() {
      open = false
      while (queue.length) {
        const command = queue.shift()!
        answered(command.reply ?? { id: command.id, ok: false, code: 'the order is over' })
        await new Promise((resolve) => setImmediate(resolve))
      }
      open = true
      host = null
      Atomics.store(passed, 0, 0)
      db.exec('DELETE FROM chats; DELETE FROM attachments; DELETE FROM settings')
    },
    async close() {
      open = true
      db.close()
      await service.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}

export type GatedStore = Awaited<ReturnType<typeof openGatedStore>>
