const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const path = require('node:path')
const { workerData } = require('node:worker_threads')

const part = path.join(workerData.root, 'Lingo Craft')
fs.watch = (directory) => {
  if (directory === part) {
    // Move the real directory between the two checks, with no rename report
    // from the parent. This isolates the identity check during watch setup.
    fs.renameSync(part, path.join(workerData.root, 'previous'))
    fs.mkdirSync(part)
  }
  const watcher = new EventEmitter()
  watcher.close = () => watcher.emit('close')
  return watcher
}
syncBuiltinESMExports()
require('../../src/main/drive/worker.ts')
