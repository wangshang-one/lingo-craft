import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import type { BrowserWindow } from 'electron'
import type { FolderApp } from '../src/main/folder-app'
import type { FolderApi, MoveOffer } from '../src/shared/contracts/folder'

type Listener = (event: unknown, ...args: unknown[]) => unknown
const channels = new Map<string, Listener>()
const exposed = new Map<string, unknown>()
const frame = {}
const page = { mainFrame: frame }
const sender = { sender: page, senderFrame: frame }
const invocation: unknown[][] = []
const fakeElectron = {
  ipcMain: {
    handle: (channel: string, listener: Listener) => void channels.set(channel, listener),
    removeHandler: (channel: string) => void channels.delete(channel)
  },
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => void exposed.set(name, api)
  },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      invocation.push([channel, ...args])
      return raw(channel, sender, ...args)
    }
  }
}
const modulePath = require.resolve('electron')
require.cache[modulePath] = { exports: fakeElectron } as unknown as NodeJS.Module

async function raw(channel: string, event: unknown, ...args: unknown[]) {
  const receive = channels.get(channel)
  assert.ok(receive, 'registered channel ' + channel)
  return receive(event, ...args)
}

test('M8 IPC and preload: three move calls, stale or changed offer, and invalid requests', async () => {
  const { registerFolderIpc } = await import('../src/main/ipc/folder')
  // The preload targets Electron's DOM environment, separate from the Node test build.
  require('../src/preload/index')
  const folder = exposed.get('folder') as FolderApi
  assert.ok(folder)
  const first: MoveOffer = {
    kind: 'move',
    path: path.resolve('to'),
    way: 'rename',
    files: 1,
    bytes: 42,
    enters: null,
    leaves: null,
    online: 0
  }
  const second = { ...first, bytes: 43 }
  let finishOld!: (offer: MoveOffer) => void
  const oldLook = new Promise<MoveOffer>((resolve) => {
    finishOld = resolve
  })
  let calls = 0
  const moves: unknown[][] = []
  const answers: unknown[] = []
  const service = {
    lookMove: () => (calls++ === 0 ? oldLook : Promise.resolve(second)),
    async move(offer, synced) {
      moves.push([offer, synced])
      return 'done'
    },
    async moveAnswer(answer) {
      answers.push(answer)
    }
  } satisfies Pick<FolderApp, 'lookMove' | 'move' | 'moveAnswer'>
  const binding = registerFolderIpc(
    () => ({ webContents: page }) as unknown as BrowserWindow,
    service as FolderApp,
    () => {}
  )
  try {
    const stale = folder.lookMove()
    assert.deepEqual(await folder.lookMove(), second)
    finishOld(first)
    assert.equal(await stale, null)
    assert.equal(await folder.move(first, true), 'refused')
    assert.equal(await folder.move({ ...second, path: path.resolve('changed') }, false), 'refused')
    assert.deepEqual(moves, [])
    assert.equal(await folder.move(second, false), 'done')
    await folder.moveAnswer({ root: second.path })
    await folder.moveAnswer('again')
    assert.deepEqual(moves, [[second, false]])
    assert.deepEqual(answers, [{ root: second.path }, 'again'])
    assert.deepEqual(invocation, [
      ['folder:look-move'],
      ['folder:look-move'],
      ['folder:move', first, true],
      ['folder:move', { ...second, path: path.resolve('changed') }, false],
      ['folder:move', second, false],
      ['folder:move-answer', { root: second.path }],
      ['folder:move-answer', 'again']
    ])

    for (const [channel, ...args] of [
      ['folder:look-move', true],
      ['folder:move', second],
      ['folder:move', second, 'yes'],
      ['folder:move', second, false, true],
      ['folder:move-answer'],
      ['folder:move-answer', 'invalid'],
      ['folder:move-answer', { root: 1 }],
      ['folder:move-answer', null],
      ['folder:move-answer', 'cancel', true]
    ] as [string, ...unknown[]][]) {
      await assert.rejects(raw(channel, sender, ...args), /Invalid folder request/)
    }
    for (const [channel, ...args] of [
      ['folder:look-move'],
      ['folder:move', second, false],
      ['folder:move-answer', 'cancel']
    ] as [string, ...unknown[]][]) {
      await assert.rejects(raw(channel, { ...sender, senderFrame: {} }, ...args), /Invalid sender/)
    }
    assert.equal(calls, 2)
    assert.deepEqual(moves, [[second, false]])
    assert.deepEqual(answers, [{ root: second.path }, 'again'])
  } finally {
    binding.unregister()
  }
  assert.equal(channels.size, 0)
})
