const fs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const path = require('node:path')
const { parentPort, threadId } = require('node:worker_threads')

const stat = fs.statSync
let active
fs.statSync = (file, options) => {
  if (active && file === active.part) {
    const question = ++active.questions
    active.record('identity ' + question)
    if (question === active.hold)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
  }
  return stat(file, options)
}
syncBuiltinESMExports()
const { look } = require('../../src/main/drive/look.ts')

parentPort.on('message', ({ root, library, only }) => {
  const record = (step) =>
    fs.appendFileSync(path.join(root, 'probe-events'), JSON.stringify({ threadId, step }) + '\n')
  const hold = path.join(root, 'probe-hold')
  active = {
    part: path.join(root, 'Lingo Craft'),
    hold: fs.existsSync(hold) ? Number(fs.readFileSync(hold, 'utf8')) : 0,
    questions: 0,
    record
  }
  try {
    const result = look(
      {
        drive: () => ({ name: 'Fixture' }),
        ask(file) {
          fs.readFileSync(file)
          record('file')
          return 'confirmed'
        }
      },
      root,
      library,
      only
    )
    parentPort.postMessage(result)
  } finally {
    active = undefined
  }
})
