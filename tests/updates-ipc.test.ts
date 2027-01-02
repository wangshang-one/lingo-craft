import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import type { BrowserWindow } from 'electron'
import type { UpdatesHost } from '../src/main/ipc/updates'
import { updatesChannels, type LookAnswer } from '../src/shared/contracts/updates'

// The bridge of the updates (docs/architecture/release.md, "The pages"). Only Electron is
// replaced; what would open a browser or a folder is written down.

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

const project = path.resolve(__dirname, '..')
const repository = 'https://github.com/wangshang-one/lingo-craft'
const answer: LookAnswer = { kind: 'ready', version: '1.10.0' }

async function bridge(changes: Partial<UpdatesHost> = {}) {
  const { registerUpdatesIpc } = await import('../src/main/ipc/updates')
  const sent: unknown[][] = []
  const frame = {}
  const contents = { mainFrame: frame, send: (...args: unknown[]) => void sent.push(args) }
  let window: unknown = { webContents: contents }
  const done: string[] = []
  const listeners = new Set<() => void>()
  let ready: string | null = null
  const unregister = registerUpdatesIpc(() => window as BrowserWindow | null, {
    installed: true,
    version: () => '1.9.0',
    async look() {
      done.push('look')
      return answer
    },
    ready: () => ready,
    restart: () => void done.push('restart'),
    watch(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    resources: null,
    project,
    openAddress: async (address) => void done.push('address ' + address),
    openFolder: async (folder) => void done.push('folder ' + folder),
    ...changes
  })
  const page = { sender: contents, senderFrame: frame }
  return {
    page,
    contents,
    frame,
    sent,
    done,
    listeners,
    unregister,
    closeWindow: () => (window = null),
    tell(version: string) {
      ready = version
      for (const listener of listeners) listener()
    },
    async call(channel: string, event: unknown, ...args: unknown[]) {
      const listener = channels.get(channel)
      assert.ok(listener, channel + ' has a listener')
      return listener(event, ...args)
    }
  }
}

const calls: [string, ...unknown[]][] = [
  [updatesChannels.state],
  [updatesChannels.look],
  [updatesChannels.restart],
  [updatesChannels.open, 'source'],
  [updatesChannels.open, 'notices']
]

test('only the main frame of the window is answered', async () => {
  const { call, page, contents, frame, done, closeWindow, tell } = await bridge()
  tell('1.10.0') // so that a restart is refused for its caller alone
  for (const [channel, ...args] of calls) {
    await assert.rejects(call(channel, { sender: contents, senderFrame: {} }, ...args), channel)
    await assert.rejects(call(channel, { sender: contents, senderFrame: null }, ...args), channel)
    await assert.rejects(
      call(channel, { sender: { mainFrame: frame }, senderFrame: frame }, ...args),
      channel
    )
  }
  closeWindow()
  for (const [channel, ...args] of calls) await assert.rejects(call(channel, page, ...args))
  assert.deepEqual(done, [])
})

test('the page gets the version, whether it is installed, what is ready, and the answer of a look', async () => {
  const { call, page, tell, sent } = await bridge()
  const { state, look, ready } = updatesChannels
  assert.deepEqual(await call(state, page), { version: '1.9.0', installed: true, ready: null })
  assert.deepEqual(await call(look, page), answer)
  assert.deepEqual(sent, [])
  tell('1.10.0')
  assert.deepEqual(sent, [[ready]])
  assert.deepEqual(await call(state, page), { version: '1.9.0', installed: true, ready: '1.10.0' })
  const preview = await bridge({ installed: false })
  assert.deepEqual(await preview.call(state, preview.page), {
    version: '1.9.0',
    installed: false,
    ready: null
  })
})

test('a restart is made only into a version that is ready', async () => {
  const { call, page, tell, done } = await bridge()
  await assert.rejects(call(updatesChannels.restart, page))
  assert.deepEqual(done, [])
  tell('1.10.0')
  await call(updatesChannels.restart, page)
  assert.deepEqual(done, ['restart'])
})

test('open takes the two words alone', async () => {
  const { call, page, done } = await bridge()
  for (const args of [
    [],
    [undefined],
    [null],
    [0],
    ['Source'],
    ['constructor'],
    ['__proto__'],
    [['source']],
    ['source', 'notices'],
    ['https://example.org/'],
    [project]
  ])
    await assert.rejects(call(updatesChannels.open, page, ...args), JSON.stringify(args))
  assert.deepEqual(done, [])
})

test('installed, the source is that of the running version and the licences are in the resources', async () => {
  const resources = path.join(project, 'installed', 'resources')
  const { call, page, done } = await bridge({ resources })
  await call(updatesChannels.open, page, 'source')
  await call(updatesChannels.open, page, 'notices')
  assert.deepEqual(done, [
    'address ' + repository + '/tree/v1.9.0',
    'folder ' + path.join(resources, 'licenses')
  ])
})

test('in the preview, the source is the repository and the licences are in its docs', async () => {
  const { call, page, done } = await bridge({ installed: false })
  await call(updatesChannels.open, page, 'source')
  await call(updatesChannels.open, page, 'notices')
  assert.deepEqual(done, [
    'address ' + repository,
    'folder ' + path.join(project, 'docs', 'licenses')
  ])
})

test('the page hears when a place cannot be opened', async () => {
  const refuse = () => Promise.reject(new Error('Windows opens nothing'))
  const { call, page } = await bridge({ openAddress: refuse, openFolder: refuse })
  for (const what of ['source', 'notices'])
    await assert.rejects(call(updatesChannels.open, page, what), /Windows opens nothing/)
})

test('a version that is ready while there is no window harms nothing; the end takes all away', async () => {
  const { closeWindow, tell, sent, unregister, listeners } = await bridge()
  closeWindow()
  tell('1.10.0')
  assert.deepEqual(sent, [])
  unregister()
  assert.equal(listeners.size, 0)
  assert.equal(channels.size, 0)
})
