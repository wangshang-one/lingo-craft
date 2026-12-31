const { basename } = require('node:path')
const { parentPort, workerData } = require('node:worker_threads')

if (workerData.lingoCraft !== 'drive-watch') throw Error('unexpected worker kind')
parentPort.postMessage('began')
if (basename(workerData.root).startsWith('lingo-drive-throw-')) throw Error('fixture watcher threw')
