import { ipcMain, type BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { updatesChannels, type LookAnswer, type UpdatesState } from '../../shared/contracts/updates'

export interface UpdatesHost {
  installed: boolean
  version(): string
  look(): Promise<LookAnswer>
  ready(): string | null
  restart(): void
  watch(listener: () => void): () => void
  resources: string | null // of the packed program
  project: string // where the package.json of the program is
  openAddress(address: string): Promise<void>
  openFolder(folder: string): Promise<void>
}

export function registerUpdatesIpc(
  getWindow: () => BrowserWindow | null,
  host: UpdatesHost
): () => void {
  const channels: string[] = []
  function handle(channel: string, run: (...args: unknown[]) => unknown) {
    channels.push(channel)
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const page = getWindow()?.webContents
      if (!page || event.sender !== page || event.senderFrame !== page.mainFrame)
        throw new Error('Invalid updates request')
      return run(...args)
    })
  }
  const places = {
    // The AGPL asks for the source of the very version that runs.
    async source() {
      const text = await readFile(path.join(host.project, 'package.json'), 'utf8')
      const { repository } = JSON.parse(text)
      await host.openAddress(repository + (host.installed ? '/tree/v' + host.version() : ''))
    },
    notices: () =>
      host.openFolder(
        host.resources
          ? path.join(host.resources, 'licenses')
          : path.join(host.project, 'docs', 'licenses')
      )
  }
  handle(updatesChannels.state, (): UpdatesState => ({
    version: host.version(),
    installed: host.installed,
    ready: host.ready()
  }))
  handle(updatesChannels.look, () => host.look())
  handle(updatesChannels.restart, () => {
    if (!host.ready()) throw new Error('There is no version to restart into')
    host.restart()
  })
  handle(updatesChannels.open, (...args) => {
    const [what] = args
    if (args.length !== 1 || (what !== 'source' && what !== 'notices'))
      throw new Error('Invalid updates request')
    return places[what]()
  })
  const unwatch = host.watch(() => getWindow()?.webContents.send(updatesChannels.ready))
  return () => {
    unwatch()
    for (const channel of channels) ipcMain.removeHandler(channel)
  }
}
