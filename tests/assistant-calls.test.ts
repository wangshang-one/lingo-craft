import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import type { BrowserWindow } from 'electron'
import { AI_ATTACHMENT_LIMITS, aiChannels, type AiApi } from '../src/shared/contracts/ai'
import { CHAT_LIMITS, chatChannels, type ChatsApi } from '../src/shared/contracts/chats'

// One folder (0136), F13: "The calls of the page for these (taking, letting go, the three deletions,
// the look at a shorter time) refuse what is malformed, too many or not from the page of the program,
// and change nothing then." Only Electron itself is replaced; what a call would do is written down.

type Listener = (event: unknown, ...args: unknown[]) => unknown
const channels = new Map<string, Listener>()
const require = createRequire(__filename)
const file = require.resolve('electron')
require.cache[file] = {
  id: file,
  filename: file,
  path: path.dirname(file),
  loaded: true,
  children: [],
  paths: [],
  exports: {
    ipcMain: {
      handle: (channel: string, listener: Listener) => void channels.set(channel, listener),
      removeHandler: (channel: string) => void channels.delete(channel)
    }
  }
} as unknown as NodeJS.Module

const done: { name: string; args: unknown[] }[] = []
// Whatever is called on it is written down.
const api = new Proxy(
  {},
  {
    get:
      (_, name) =>
      (...args: unknown[]) => {
        if (name === 'onChatEvent') return () => {}
        done.push({ name: String(name), args })
        return { ok: true }
      }
  }
)
const frame = {}
const contents = { id: 1, mainFrame: frame, isDestroyed: () => false }
const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow
const page = { sender: contents, senderFrame: frame }

async function registered() {
  const { registerAiIpc } = await import('../src/main/ipc/ai')
  const { registerChatsIpc } = await import('../src/main/ipc/chats')
  registerAiIpc(() => window, api as unknown as AiApi)
  registerChatsIpc(() => window, api as unknown as ChatsApi)
}
const call = (channel: string, event: unknown, args: readonly unknown[]) => {
  const listener = channels.get(channel)
  assert.ok(listener, `${channel} has a listener`)
  return listener(event, ...args)
}

const some = (count: number) => Array.from({ length: count }, (_, index) => `id-${index}`)
// An array can have places without anything in them, which most walks through it pass over.
const holes = Object.assign(new Array<string>(2), { 1: 'id-1' })
const NO_IDS: readonly unknown[] = [
  undefined,
  null,
  'id-1',
  { 0: 'id-1', length: 1 },
  [1],
  [null],
  holes
]
const LONG = 'x'.repeat(65)
const tooMany = some(CHAT_LIMITS.conversations + 1)
const CALLS: Record<
  string,
  { channel: string; good: readonly unknown[]; bad: readonly (readonly unknown[])[] }
> = {
  attachTake: {
    channel: aiChannels.attachTake,
    good: [some(2)],
    bad: [
      ...[...NO_IDS, [LONG], ['../id'], some(AI_ATTACHMENT_LIMITS.perMessage + 1)].map((ids) => [
        ids
      ])
    ]
  },
  attachRelease: {
    channel: aiChannels.attachRelease,
    good: [some(2)],
    bad: [...NO_IDS, [LONG], ['../id'], some(401)].map((ids) => [ids])
  },
  remove: {
    channel: chatChannels.remove,
    good: ['id-1'],
    bad: [[], [null], [1], [['id-1']], [LONG]]
  },
  clear: {
    channel: chatChannels.clear,
    good: [some(2)],
    bad: [...NO_IDS, [LONG], tooMany].map((ids) => [ids])
  },
  previewRetention: {
    channel: chatChannels.previewRetention,
    good: [7],
    bad: [[], ['7'], [7.5], [Number.NaN], [[7]]]
  },
  setRetention: {
    channel: chatChannels.setRetention,
    good: [7, some(2)],
    bad: [
      ...[...NO_IDS, [LONG], tooMany].map((ids) => [7, ids]),
      ...[undefined, '7', 7.5, Number.NaN].map((days) => [days, some(2)])
    ]
  }
}

for (const [name, { channel, good, bad }] of Object.entries(CALLS))
  test(`F13: the call "${name}" takes what is well formed from the page alone`, async () => {
    if (!channels.size) await registered()
    done.length = 0
    await call(channel, page, good)
    assert.deepEqual(done, [{ name, args: good }], 'it is handed on as it is')
    done.length = 0
    for (const args of bad) {
      const reply = (await call(channel, page, args)) as { ok: boolean } | undefined
      const what = JSON.stringify(args).slice(0, 80)
      assert.deepEqual(done, [], `nothing is done with ${what}`)
      assert.ok(!reply?.ok, `and it is refused: ${what}`)
    }
    const strangers = {
      'another window': { sender: { ...contents }, senderFrame: frame },
      'a frame in the page': { sender: contents, senderFrame: {} },
      'a frame that is gone': { sender: contents, senderFrame: null }
    }
    for (const [who, event] of Object.entries(strangers)) {
      const reply = (await call(channel, event, good)) as { ok: boolean } | undefined
      assert.deepEqual(done, [], `nothing is done for ${who}`)
      assert.ok(!reply?.ok, `${who} is refused`)
    }
  })
