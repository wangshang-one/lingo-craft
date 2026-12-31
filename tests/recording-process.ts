import assert from 'node:assert/strict'
import path from 'node:path'
import { writeSync } from 'node:fs'
import { Program, type Task } from './folder-app-support'
import { commandsOf } from './folder-app-images'
import { freeze } from './image-steps'
import {
  configure,
  inDrive,
  initial,
  sample,
  sha,
  speechDirectory,
  speechOf,
  wish
} from './recording-support'
import { observeRecordingDisk, refused } from './recording-disk'

export async function runRecording(task: Extract<Task, { do: 'recording' }>) {
  const p = new Program(path.dirname(task.userData), task.userData)
  p.clock.tick(task.time - p.board.time)
  if (task.work === 'pass') {
    p.recordingStep(task.stopAt, 'stop')
    await p.open()
    throw new Error(`The pass never reached ${task.stopAt}`)
  }
  await p.open()
  if (task.work === 'remove') {
    const { root } = await p.app.status()
    assert.ok(root)
    const file = inDrive(p, root, initial(task.request))
    const confirmation = { digest: sha(sample(task.sound).audio), change: null }
    const undo = observeRecordingDisk(
      (candidate) => path.normalize(candidate) === file,
      (step) => {
        if (step === 'unlinked') freeze(task.stopAt)
      }
    )
    try {
      const answer = await speechOf(p).space.remove(task.request, confirmation)
      assert.fail(`The deletion never reached ${task.stopAt}: ${JSON.stringify(answer)}`)
    } finally {
      undo()
      await p.clean()
    }
  }
  let hit = false
  const stop = (at: string) => {
    if (at !== task.stopAt.replace(/^refuse /, '')) return
    hit = true
    if (task.stopAt === 'refuse before record') return // SQLite itself refuses the insert.
    if (task.stopAt.startsWith('refuse ')) throw refused()
    freeze(at)
  }
  const { client } = commandsOf(
    p.db,
    async (command) => {
      if (command === 'speaking.begin') stop('record saved')
    },
    async (command) => {
      if (command === 'speaking.begin') stop('before record')
    }
  )
  const speech = speechOf(p, {
    database: client,
    fetch: async () => {
      writeSync(1, 'Azure was called\n')
      throw new Error('Unexpected Azure call')
    }
  })
  await configure(speech)
  const directory = speechDirectory(p)
  const undo = observeRecordingDisk(
    (file) => path.relative(directory, file).startsWith('recordings' + path.sep),
    stop
  )
  try {
    const result = await speech.api.assess(sample(task.sound, task.request))
    assert.ok(hit, `The save never reached ${task.stopAt}`)
    assert.ok(!result.ok, 'a refused save returned success')
    assert.equal(speech.calls.length, 0)
    freeze(task.stopAt)
  } finally {
    undo()
    await p.clean()
  }
}

export async function endWish(task: Extract<Task, { do: 'recording-wish' }>) {
  const p = new Program(path.dirname(task.userData), task.userData)
  p.clock.tick(task.time - p.board.time)
  const order = { id: task.request, prior: task.prior, phase: task.stopAt, armed: false }
  p.standInWish(order)
  await p.open()
  try {
    p.standInWish({ ...order, armed: true })
    await wish(p, task.request, task.prior === null, task.prior)
    assert.fail('the wish transaction passed its requested stopping point')
  } finally {
    await p.clean()
  }
}
