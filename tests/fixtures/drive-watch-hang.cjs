const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { workerData } = require('node:worker_threads')

if (workerData.lingoCraft !== 'drive-watch') throw Error('unexpected worker kind')
writeFileSync(join(workerData.root, 'entered'), '')
// Bounded even if the implementation forgets to terminate the worker.
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000)
