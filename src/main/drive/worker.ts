import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import {
  DRIVE_WATCH_TAG,
  DRIVE_WORKER_TAG,
  watchFolder,
  type DriveQuestion,
  type WatchMessage
} from '.'
import { look } from './look'
import { windowsDrive } from './windows'

if (!isMainThread && parentPort && workerData?.lingoCraft === DRIVE_WORKER_TAG) {
  const system = windowsDrive()
  parentPort.on('message', ({ root, library, only }: DriveQuestion) => {
    let result: ReturnType<typeof look> = null
    try {
      if (system) result = look(system, root, library, only)
    } catch (error) {
      console.error('The look at the cloud drive failed', error)
    }
    parentPort!.postMessage(result)
  })
}

if (!isMainThread && parentPort && workerData?.lingoCraft === DRIVE_WATCH_TAG) {
  const port = parentPort
  const tell = (what: WatchMessage) => port.postMessage(what)
  try {
    let lost = false
    const { place } = watchFolder(workerData.root, {
      changed: () => tell('changed'),
      lost: () => {
        lost = true
        tell('lost')
      }
    })
    if (!lost) tell({ began: place })
  } catch {
    // The folder or the program's part in it is not there.
    tell('lost')
  }
}
