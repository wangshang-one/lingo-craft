const { appendFileSync } = require('node:fs')
const { threadId } = require('node:worker_threads')

// A stuck native call does not cooperate with a message asking it to stop.
appendFileSync(__filename + '.started', String(threadId) + '\n')
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
