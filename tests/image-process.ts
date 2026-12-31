import assert from 'node:assert/strict'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setEnvironmentData } from 'node:worker_threads'
import { Program, type Task } from './folder-app-support'
import { commandsOf, imagesOf } from './folder-app-images'
import { bodyOf } from './folder-support'
import { freeze } from './image-steps'

export const localSteps = [
  'local bytes',
  'local flush',
  'local rename',
  'prepared',
  'preview',
  'before record',
  'record',
  'adopted',
  'note'
]
export const driveSteps = [
  'before replace',
  'temporary-written',
  'flushed',
  'renamed',
  'destination-flushed',
  'verified',
  'after replace',
  'before removal',
  'removed'
]

export async function runImage(
  task: Extract<Task, { do: 'image' }>,
  stand: (step: string) => Promise<never>
) {
  const { stopAt, userData, request, note } = task
  const p = new Program(path.dirname(userData), userData)
  p.clock.tick(task.time - p.board.time)
  if (driveSteps.includes(stopAt)) {
    const arrival = task.arrival === undefined ? undefined : Buffer.from(task.arrival, 'base64')
    p.imageStep(stopAt, 'stop', undefined, arrival)
    await p.open()
    throw Error('No interruption at ' + stopAt)
  }
  await p.open()
  const point = async (at: string) => {
    if (stopAt === at) await stand(at)
  }
  const { client } = commandsOf(
    p.db,
    async (command) => {
      if (command === 'attachments.register') await point('record')
    },
    async (command) => {
      if (command === 'attachments.register') await point('before record')
    }
  )
  const refuse = stopAt.startsWith('refuse ')
  const hit = new Int32Array(new SharedArrayBuffer(4))
  setEnvironmentData('paste', { step: stopAt.replace('refuse ', ''), refuse, hit })
  const { service } = imagesOf(p, {
    database: Promise.resolve(client),
    workerFile: path.join(__dirname, 'folder-app-image-worker.ts')
  })
  const pasted = await service.api.prepare(request, Buffer.from(task.picture, 'base64'))
  if (refuse) {
    assert.ok(Atomics.load(hit, 0) > 0, stopAt + ' was never reached')
    assert.equal(pasted.ok, false, 'the disk refused the paste')
    freeze(stopAt)
  }
  assert.ok(pasted.ok, JSON.stringify(pasted))
  await point('prepared')
  assert.equal((await service.serve(new Request(pasted.url))).status, 200)
  await point('preview')
  const taken = await service.api.adopt(request)
  assert.ok(taken.ok, JSON.stringify(taken))
  await point('adopted')
  const libraryId = p.db.status.libraryId
  const bodyJson = bodyOf('図', 'p1', [
    {
      type: 'managedMedia',
      attrs: {
        blockId: randomUUID(),
        mediaKind: 'image',
        asset: taken.reference,
        alt: '図',
        title: ''
      }
    }
  ])
  const saved = await p.db.call('notes.submit', {
    source: 'ui',
    request: {
      contractVersion: 1,
      libraryId,
      requestId: randomUUID(),
      useCase: 'notes.create',
      useCaseVersion: 1,
      input: { contractVersion: 1, libraryId, title: note, bodyJson }
    }
  })
  assert.equal(saved.kind, 'committed')
  await point('note')
}
