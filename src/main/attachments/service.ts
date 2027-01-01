import { folderRead } from '../folder-read'
import { writeAtomic } from '../json-file'
import { Worker } from 'node:worker_threads'
import { lstat, readFile } from 'node:fs/promises'
import { contentFolder, contentPlaces } from '../folder/places'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { DatabaseClient } from '../database'
import type { ImageAsset, ImageResult, AttachmentsApi } from '../../shared/contracts/attachments'
import { fileHash, hash } from './files'
import { imageName, IMAGE_BYTES } from '../modules/resources'
type ImportLog = {
  requestId: string
  assetId: string
  state: 'preparing' | 'prepared' | 'ready' | 'failed' | 'cancelled'
  asset?: ImageAsset
  intent: string
}
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{8,100}$/.test(id)

const validAssetId = (id: unknown): id is string =>
  typeof id === 'string' && /^[\w-]{1,100}$/.test(id)

const reply = (status: number, data?: Buffer, mime?: string) =>
  new Response(data ? new Uint8Array(data) : null, {
    status,
    headers: {
      ...(mime ? { 'content-type': mime } : {}),
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store'
    }
  })
async function readPicture(file: string, asset: ImageAsset, current = () => true) {
  try {
    const info = await lstat(file)
    if (!current() || !info.isFile()) return reply(503)
    if (info.size > IMAGE_BYTES) return reply(422)
    const bytes = await readFile(file)
    return hash(bytes) === asset.revision ? reply(200, bytes, asset.mime) : reply(422)
  } catch (error) {
    return reply((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 503)
  }
}

export function createAttachments(deps: {
  database: Promise<DatabaseClient | null>
  dataDirectory: string
  workerFile: string
  pickImage: () => Promise<string | null>
  former?: () => Promise<readonly string[]>
  root: () => Promise<string | null>
}) {
  const jobs = new Map<string, { worker: Worker; reject: (e: Error) => void }>()
  const cancelled = new Set<string>()
  const imports = new Map<string, Promise<ImageResult>>()
  const intents = new Map<string, string>()
  function fromFolder(library: string, name: string, asset: ImageAsset, deadline: number) {
    return folderRead(
      async (current) => {
        const root = await deps.root()
        if (!root || !current()) return reply(503)
        const former = (await deps.former?.()) ?? []
        let status = 404
        const places = await contentPlaces(root, former, library)
        for (const place of places.locations) {
          if (!current()) return reply(503)
          const result = await readPicture(
            path.join(contentFolder(place, 'images'), name),
            asset,
            current
          )
          if (result.ok) return result
          status = Math.max(status, result.status)
        }
        return reply(current() && (await places.unchanged()) ? status : 503)
      },
      reply(503),
      deadline
    )
  }
  let stopped = false
  async function context() {
    const client = await deps.database
    if (!client) throw new Error('Database unavailable')
    const root = path.join(deps.dataDirectory, 'attachments', client.status.libraryId)
    return { client, root, libraryId: client.status.libraryId }
  }
  const logFile = (root: string, id: string) => path.join(root, 'imports', id + '.json')
  async function readLog(root: string, id: string): Promise<ImportLog | null> {
    try {
      const log: ImportLog = JSON.parse(await readFile(logFile(root, id), 'utf8'))
      if (
        log.requestId !== id ||
        !validAssetId(log.assetId) ||
        !['preparing', 'prepared', 'ready', 'failed', 'cancelled'].includes(log.state) ||
        (log.asset &&
          (log.asset.assetId !== log.assetId || !imageName(log.asset.revision, log.asset.mime)))
      )
        throw Error('Invalid import log')
      return log
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  async function wholeObject(root: string, asset: ImageAsset) {
    const file = path.join(root, 'objects', asset.revision + '.' + asset.assetId)
    return (await fileHash(file, IMAGE_BYTES).catch(() => null)) === asset.revision
  }
  async function saveLog(root: string, log: ImportLog) {
    await writeAtomic(logFile(root, log.requestId), JSON.stringify(log))
  }
  const terminating = new Set<Promise<number>>()
  function terminate(worker: Worker) {
    const done = worker.terminate()
    terminating.add(done)
    void done.finally(() => terminating.delete(done))
    return done
  }
  function run<T>(id: string, input: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      if (stopped || cancelled.has(id)) return reject(new Error('cancelled'))
      const worker = new Worker(deps.workerFile, {
        workerData: { tag: 'note-attachments', input }
      })
      jobs.set(id, { worker, reject })
      const finish = () => {
        jobs.delete(id)
        void terminate(worker)
      }
      worker.once('message', (r: { ok: boolean; value: T; code?: string }) => {
        finish()
        if (r.ok) resolve(r.value)
        else reject(new Error(r.code ?? 'failed'))
      })
      worker.once('error', (e) => {
        finish()
        reject(e)
      })
      worker.once('exit', () => {
        if (jobs.get(id)?.worker === worker) {
          jobs.delete(id)
          reject(new Error('Worker stopped'))
        }
      })
    })
  }
  const failure = (error: unknown): ImageResult => ({
    ok: false,
    code:
      error instanceof Error && ['too_large', 'invalid_image', 'cancelled'].includes(error.message)
        ? (error.message as 'too_large' | 'invalid_image' | 'cancelled')
        : 'failed'
  })
  const result = (libraryId: string, log: ImportLog): ImageResult => ({
    ok: true,
    requestId: log.requestId,
    asset: log.asset!,
    reference: { libraryId, assetId: log.assetId, revision: log.asset!.revision },
    url: `lingo-asset://${log.state === 'ready' ? 'notes' : 'notes-preview'}/${libraryId}/${log.state === 'ready' ? log.assetId : log.requestId}/${log.asset!.revision}`
  })
  const api: AttachmentsApi = {
    prepare(requestId, bytes) {
      if (
        stopped ||
        !validId(requestId) ||
        (bytes !== undefined && (!(bytes instanceof Uint8Array) || bytes.byteLength > IMAGE_BYTES))
      )
        return Promise.resolve({ ok: false, code: 'too_large' })
      if (cancelled.has(requestId)) return Promise.resolve({ ok: false, code: 'cancelled' })
      const intent = bytes ? 'clipboard:' + hash(bytes) : 'file'
      if (intents.has(requestId) && intents.get(requestId) !== intent)
        return Promise.resolve({ ok: false, code: 'failed' })
      intents.set(requestId, intent)
      if (imports.has(requestId)) return imports.get(requestId)!
      const promise = (async (): Promise<ImageResult> => {
        let pending: { root: string; log: ImportLog } | undefined
        try {
          const { client, root, libraryId } = await context()
          const old = await readLog(root, requestId)
          if (old) {
            if (old.intent !== intent) throw new Error('failed')
            if (old.state === 'ready') return result(libraryId, old)
            if (old.state === 'prepared' && old.asset) {
              if (await wholeObject(root, old.asset)) return result(libraryId, old)
              // A lost reply may mean the pass has already delivered it.
              if (await client.call('attachments.get', { id: old.assetId }))
                return result(libraryId, { ...old, state: 'ready' })
              // Only a failed, unregistered preparation can be rebuilt.
            }
            if (old.state === 'cancelled') throw new Error('cancelled')
          }
          const log: ImportLog = {
            requestId,
            assetId: randomUUID(),
            state: 'preparing',
            intent
          }
          pending = { root, log }
          await saveLog(root, log)
          const file = bytes ? undefined : await deps.pickImage()
          if (!bytes && !file) throw new Error('cancelled')
          if (cancelled.has(requestId)) throw new Error('cancelled')
          const asset = await run<ImageAsset>(requestId, {
            root,
            requestId,
            assetId: log.assetId,
            file,
            bytes
          })
          if (cancelled.has(requestId)) throw new Error('cancelled')
          log.state = 'prepared'
          log.asset = asset
          await saveLog(root, log)
          return result(libraryId, log)
        } catch (error) {
          if (pending) {
            pending.log.state =
              cancelled.has(requestId) || (error instanceof Error && error.message === 'cancelled')
                ? 'cancelled'
                : 'failed'
            await saveLog(pending.root, pending.log).catch(() => undefined)
          }
          return failure(error)
        }
      })()
      imports.set(requestId, promise)
      void promise.finally(() => {
        imports.delete(requestId)
        intents.delete(requestId)
      })
      return promise
    },
    async adopt(requestId) {
      try {
        if (stopped || !validId(requestId) || cancelled.has(requestId)) throw new Error('cancelled')
        const { client, root, libraryId } = await context()
        const log = await readLog(root, requestId)
        if (!log?.asset || !['prepared', 'ready'].includes(log.state)) throw new Error('failed')
        const registered = await client.call('attachments.get', { id: log.assetId })
        if (!registered) {
          if (!(await wholeObject(root, log.asset))) throw Error('invalid_image')
          if (cancelled.has(requestId)) throw Error('cancelled')
        }
        await client.call('attachments.register', log.asset)
        log.state = 'ready'
        await saveLog(root, log)
        return result(libraryId, log)
      } catch (error) {
        return failure(error)
      }
    },
    async cancel(id) {
      if (!validId(id)) return
      cancelled.add(id)
      const job = jobs.get(id)
      if (job) {
        jobs.delete(id)
        await terminate(job.worker)
        job.reject(new Error('cancelled'))
      }
      await imports.get(id)
      const { root } = await context()
      const log = await readLog(root, id)
      if (log && log.state !== 'ready') {
        log.state = 'cancelled'
        await saveLog(root, log)
      }
    }
  }
  const pending = new Set<Promise<ImageResult>>()
  function track(work: Promise<ImageResult>) {
    pending.add(work)
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work)
    )
    return work
  }
  return {
    async settle() {
      return (await Promise.all([...pending])).every((result) => result.ok)
    },
    api: {
      ...api,
      prepare: (...args) => track(api.prepare(...args)),
      adopt: (id) => track(api.adopt(id))
    } satisfies AttachmentsApi,
    async serve(request: Request) {
      const deadline = performance.now() + 10000
      try {
        const url = new URL(request.url)
        const parts = url.pathname.split('/').filter(Boolean)
        const [lib, id, revision] = parts
        const preview = url.hostname === 'notes-preview'
        if (
          (!preview && url.hostname !== 'notes') ||
          parts.length !== 3 ||
          !(preview ? validId(id) : validAssetId(id)) ||
          !/^[a-f0-9]{64}$/.test(revision)
        )
          return reply(404)
        const { client, root, libraryId } = await context()
        if (lib !== libraryId) return reply(404)
        const asset = preview
          ? (await readLog(root, id))?.asset
          : await client.call('attachments.get', { id })
        if (!asset || asset.revision !== revision || !validAssetId(asset.assetId)) return reply(404)
        const name = imageName(revision, asset.mime)
        if (!name) return reply(404)
        const local = await readPicture(
          path.join(root, 'objects', revision + '.' + asset.assetId),
          asset
        )
        if (preview || local.ok) return local
        const legacy = await readPicture(path.join(root, 'objects', revision), asset)
        if (legacy.ok) return legacy
        const folder = await fromFolder(libraryId, name, asset, deadline)
        if (folder.ok) return folder
        if (local.status !== 404) return local
        return legacy.status !== 404 ? legacy : folder
      } catch {
        return reply(503)
      }
    },
    async close() {
      stopped = true
      for (const [id, job] of jobs) {
        cancelled.add(id)
        await terminate(job.worker)
        job.reject(new Error('cancelled'))
      }
      jobs.clear()
      await Promise.all(terminating)
    }
  }
}
