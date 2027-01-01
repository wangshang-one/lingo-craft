import { libraryRoot } from '../folder/layout'
import { placesOf, contentFolder } from '../folder/places'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  lstat,
  mkdir,
  rmdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink
} from 'node:fs/promises'
import path from 'node:path'
import {
  companionNames,
  resourceKey,
  roleOf,
  storedName,
  type DictionaryFile
} from '../modules/dictionary'
import {
  DICTIONARY_CSS_LIMIT,
  type DictionaryChangeRequest,
  type DictionaryChangeResult,
  type DictionaryCssImport,
  type DictionaryPreviewEntry,
  type DictionaryStyle,
  type DictionaryStyleSaveResult,
  type DictionaryStyleState,
  type DictionaryStyleVersion,
  type DictionaryHits,
  type DictionaryImportProblem,
  type DictionaryImportProposal,
  type DictionaryImportResult,
  type DictionaryPurgeResult,
  type ImportedDictionaries
} from '../../shared/contracts/dictionary'
import type { DatabaseClient } from '../database'
import type { DictionaryRecord } from '../use-cases/dictionaries'
import { serveFolderFile, textResponse } from '../asset-files'
import type { DictionaryResults, DictionaryWorker } from './worker-client'

// Each dictionary owns Lingo Craft/dictionaries/<id>/.
// Only the files named by its record are removed on permanent deletion.
export const IMPORT_TASK_KIND = 'dictionary.import'
export const PURGE_TASK_KIND = 'dictionary.purge'
const PROPOSAL_TTL_MS = 30 * 60 * 1000
const MAX_CSS_BYTES = 2 * 1024 * 1024
const HITS_PER_DICTIONARY = 8
const ID = /^[A-Za-z0-9-]{1,64}$/
const DIGEST = /^[0-9a-f]{64}$/
const MAX_PURGE_ATTEMPTS = 5

type StoredFile = Pick<DictionaryFile, 'digest' | 'role'>

// The file list kept in a deletion task: checked again when the task is resumed.
function storedFiles(value: unknown): StoredFile[] | null {
  if (!Array.isArray(value) || value.length > 64) return null
  const files: StoredFile[] = []
  for (const item of value as unknown[]) {
    const { digest, role } = (item ?? {}) as Record<string, unknown>
    if (typeof digest !== 'string' || !DIGEST.test(digest)) return null
    if (role !== 'mdx' && role !== 'mdd' && role !== 'css') return null
    files.push({ digest, role })
  }
  return files
}

const RESOURCE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

interface Proposal {
  readonly mdx: string
  readonly title: string
  readonly companions: ReadonlyMap<string, string>
  readonly expires: number
}

interface ImportInput {
  readonly digest?: string
  readonly id: string
  readonly title: string
  readonly files: readonly { readonly path: string; readonly name: string }[]
}

class ImportError extends Error {
  constructor(readonly code: DictionaryImportProblem) {
    super(code)
  }
}

// The program is closing: no new file is begun. A task keeps its place and goes on at the next start.
class Closing extends Error {}

class DeletionHeld extends ImportError {
  constructor(readonly remaining: number) {
    super('record_newer')
  }
}

export function createDictionaryLibrary(deps: {
  readonly database: Promise<DatabaseClient | null>
  readonly root?: () => Promise<string | null>
  readonly former?: () => Promise<import('../folder/places').FormerPlaces>
  readonly library: { current(): Promise<{ ok: boolean; library?: { root: string } | null }> }
  readonly worker: DictionaryWorker
  // Asks the user for one .mdx file; null when cancelled.
  readonly pickMdx: () => Promise<string | null>
  // Asks the user for one .css file for a custom style (0108); null when cancelled.
  readonly pickCss?: () => Promise<string | null>
  readonly now?: () => number
}) {
  const now = deps.now ?? (() => Date.now())
  const proposals = new Map<string, Proposal>()

  async function folder(): Promise<string | null> {
    const state = await deps.library.current()
    const client = await deps.database
    return state.ok && state.library && client
      ? path.join(libraryRoot(state.library.root), 'dictionaries')
      : null
  }

  async function records(): Promise<DictionaryRecord[] | null> {
    const client = await deps.database
    return client ? [...(await client.call('dictionaries.list', null))] : null
  }

  async function directories() {
    const client = await deps.database
    if (!client) return []
    const dir = await folder()
    if (!deps.former && !deps.root) return dir ? [dir] : []
    const root = (await deps.root?.()) ?? (dir ? path.dirname(path.dirname(dir)) : null)
    if (!root) return []
    const places = await placesOf(root, (await deps.former?.()) ?? [], client.status.libraryId)
    return places.map((place) => contentFolder(place, 'dictionaries'))
  }
  const checked = new Map<string, string>()
  async function locate(record: DictionaryRecord, dirs: string[], verify = true) {
    if (!ID.test(record.id)) return
    const first = new Map<string, string>()
    for (const dir of dirs) {
      const here = new Map<string, string>()
      for (const file of record.files) {
        const name = storedName(file)
        const full = path.join(dir, record.id, name)
        try {
          const info = await lstat(full, { bigint: true })
          if (!info.isFile() || info.size !== BigInt(file.size)) continue
          const version = [info.dev, info.ino, info.mtimeNs, info.ctimeNs, info.size].join(':')
          if (verify && checked.get(full) !== version) {
            if ((await digestOf(full)).digest !== file.digest) continue
            if (checked.size >= 1024) checked.clear()
            checked.set(full, version)
          }
          here.set(name, full)
          if (!first.has(name)) first.set(name, full)
        } catch {
          continue
        }
      }
      if (record.files.every((file) => here.has(storedName(file)))) return here
    }
    if (record.files.every((file) => first.has(storedName(file)))) return first
  }
  const openedAt = new Map<string, string>()
  // Opens a dictionary in the thread the first time it is needed.
  async function ensureOpen(record: DictionaryRecord, paths: Map<string, string>): Promise<void> {
    // A dictionary being removed or repaired must stay closed (its
    // open files would block deleting them on Windows).
    if (!ID.test(record.id)) throw new ImportError('unsupported')
    if (changingFiles.has(record.id)) throw new Error('Dictionary files are changing')
    const location = JSON.stringify([...paths])
    if (deps.worker.isOpen(record.id)) {
      if (openedAt.get(record.id) === location) return
      await closeInThread(record.id)
    }
    openedAt.set(record.id, location)
    const located = (role: DictionaryFile['role']) =>
      record.files.filter((file) => file.role === role).map((file) => paths.get(storedName(file))!)
    const opened = await deps.worker.call({
      type: 'open',
      spec: { id: record.id, mdx: located('mdx')[0], mdds: located('mdd') }
    })
    if (!opened.ok) throw Error(opened.problem ?? 'unreadable')
  }

  async function digestOf(source: string, target?: Awaited<ReturnType<typeof open>>) {
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of createReadStream(source)) {
      const bytes = chunk as Buffer
      hash.update(bytes)
      size += bytes.length
      if (target) await target.writeFile(bytes)
    }
    if (target) await target.sync()
    return { digest: hash.digest('hex'), size }
  }

  async function store(
    source: string,
    name: string,
    root: string,
    id: string,
    beforeMove?: (file: DictionaryFile) => Promise<void>
  ) {
    const dir = path.join(root, id)
    const role = roleOf(name)
    if (!role || !ID.test(id)) throw new ImportError('unsupported')
    async function check() {
      if ((await folder()) !== root) throw new ImportError('copy_failed')
    }
    await check()
    await mkdir(dir, { recursive: true })
    const temp = path.join(dir, `.${randomUUID()}.part`)
    await check()
    const target = await open(temp, 'wx')
    try {
      const file = { role, name, ...(await digestOf(source, target).finally(() => target.close())) }
      const final = path.join(dir, storedName(file))
      const present = await lstat(final).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (present && !present.isFile()) throw new ImportError('copy_failed')
      if (!present || beforeMove) {
        await check()
        await beforeMove?.(file)
        await rename(temp, final)
        return { file, created: true }
      }
      await check()
      await unlink(temp)
      return { file, created: false }
    } catch (error) {
      await check()
      await rm(temp, { force: true })
      throw error
    }
  }

  // Closes a dictionary in the thread (memory, and file handles that would block
  // deleting its files on Windows).
  async function closeInThread(id: string): Promise<void> {
    openedAt.delete(id)
    if (deps.worker.isOpen(id)) await deps.worker.call({ type: 'close', id }).catch(() => undefined)
  }

  async function removeFiles(
    client: DatabaseClient,
    id: string,
    files: readonly StoredFile[],
    expected: 'deleted' | 'absent' = 'deleted'
  ): Promise<StoredFile[]> {
    const root = await folder()
    if (!root || !ID.test(id)) return [...files]
    const dir = path.join(root, id)
    const left: StoredFile[] = []
    let held = false
    for (const [index, file] of files.entries()) {
      const target = path.join(dir, storedName(file))
      try {
        if ((await lstat(target)).isFile() && !held && (await folder()) === root) {
          const state = await client.call('dictionaries.status', id)
          if (state === 'record_newer') {
            // Count the remaining paths without attempting any more deletions.
            held = true
            left.push(file)
            continue
          }
          if (state !== expected) return [...left, ...files.slice(index)]
          await unlink(target)
        } else left.push(file)
      } catch (error) {
        if (error instanceof ImportError) throw error
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') left.push(file)
      }
    }
    if (held) throw new DeletionHeld(left.length)
    if (!left.length && (await folder()) === root) await rmdir(dir).catch(() => undefined)
    return left
  }

  // Prevent a lookup from reopening handles during deletion or repair.
  const changingFiles = new Set<string>()

  // Imports and permanent deletions run one at a time, so a deletion never
  // removes a file that an import has copied but not registered yet.
  let queue: Promise<unknown> = Promise.resolve()
  let closing = false
  function goesOn() {
    if (closing) throw new Closing()
  }
  function exclusive<T>(late: T, work: () => Promise<T>): Promise<T> {
    const next = async () => (closing ? late : work())
    const run = queue.then(next, next)
    queue = run.catch(() => undefined)
    return run
  }

  // A task owns its whole UUID directory, even when a crash came between
  // publishing a file and recording the next stage.
  async function importCopies(root: string, id: string) {
    const dir = path.join(root, id)
    const files: StoredFile[] = []
    if (!ID.test(id) || (await folder()) !== root) throw new ImportError('copy_failed')
    const names = await readdir(dir).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      const match = /^([a-f0-9]{64})\.(mdx|mdd|css)$/.exec(name)
      if (match) files.push({ digest: match[1], role: match[2] as StoredFile['role'] })
      else if (/^\.[a-f0-9-]{36}\.part$/.test(name)) {
        if ((await folder()) !== root) throw new ImportError('copy_failed')
        await rm(path.join(dir, name), { force: true })
      }
    }
    return files
  }

  // A duplicate owns no task. Only complete files named by the live record
  // may appear in its directory, even when a pass changes it during the copy.
  async function repair(
    client: DatabaseClient,
    root: string,
    record: DictionaryRecord,
    input: ImportInput
  ): Promise<DictionaryImportResult> {
    const { id, files } = record
    async function check() {
      const state = await client.call('dictionaries.status', id)
      if (typeof state === 'string')
        throw new ImportError(state === 'record_newer' ? state : 'copy_failed')
    }
    await check()
    await importCopies(root, id)
    const created: StoredFile[] = []
    try {
      for (const item of input.files) {
        goesOn()
        const role = roleOf(item.name)
        if (!files.some((file) => file.role === role)) continue
        const { digest } = await digestOf(item.path)
        const match = files.find((file) => file.role === role && file.digest === digest)
        if (!match) continue
        const final = path.join(root, id, storedName(match))
        const present = await lstat(final).catch((error) => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (present && !present.isFile()) throw new ImportError('copy_failed')
        if (present && present.size === match.size && (await digestOf(final)).digest === digest)
          continue
        changingFiles.add(id)
        await closeInThread(id)
        await check()
        const copy = await store(item.path, item.name, root, id, async (file) => {
          if (file.digest !== digest) throw new ImportError('copy_failed')
          await check()
        })
        if (copy.created) created.push(copy.file)
        await check()
      }
    } catch (error) {
      const state = await client.call('dictionaries.status', id)
      if (state === 'record_newer') throw new ImportError(state)
      if (created.length && state === 'deleted') await removeFiles(client, id, created)
      throw error
    } finally {
      changingFiles.delete(id)
    }
    return { ok: false, code: record.trashedAt ? 'in_trash' : 'duplicate' }
  }

  // Writes the delete mark, then removes the files. Once the mark is written the
  // task is finished only when no file is left: files that could not be removed
  // (held by another program, or an error on the way) are tried again at the
  // next start, MAX_PURGE_ATTEMPTS times at most. A newer record pauses only
  // a resumed or already marked deletion, without spending an attempt.
  async function purgeWithTask(
    client: DatabaseClient,
    taskId: string,
    id: string,
    files: readonly StoredFile[],
    previousAttempts?: number
  ): Promise<DictionaryPurgeResult> {
    const attempts = previousAttempts ?? 0
    let marked = false
    changingFiles.add(id)
    try {
      if (previousAttempts === undefined) {
        const result = await client.call('dictionaries.purge', { id })
        if (result.kind === 'rejected') {
          await client
            .call('tasks.finish', { id: taskId, outcome: 'failed', detail: result.reason })
            .catch(() => undefined)
          return { ok: false, code: result.reason }
        }
      } else {
        // A task can outlive a refused request. Only a committed mark authorizes cleanup.
        const state = await client.call('dictionaries.status', id)
        if (state === 'record_newer') return { ok: false, code: state }
        if (state !== 'deleted') {
          await client.call('tasks.finish', {
            id: taskId,
            outcome: 'failed',
            detail: 'not_deleted'
          })
          return { ok: false, code: 'not_found' }
        }
      }
      marked = true
      await closeInThread(id)
      const root = await folder()
      if (root) await importCopies(root, id)
      const left = await removeFiles(client, id, files)
      if (!left.length) {
        await client.call('tasks.finish', {
          id: taskId,
          outcome: 'succeeded',
          detail: { id, filesKept: 0 }
        })
        return { ok: true, filesKept: 0 }
      }
      await keepForLater(client, taskId, left, attempts)
      return { ok: true, filesKept: left.length }
    } catch (error) {
      if (marked && error instanceof ImportError && error.code === 'record_newer')
        return {
          ok: true,
          filesKept: error instanceof DeletionHeld ? error.remaining : files.length
        }
      console.error('Dictionary deletion failed', error)
      if (marked) {
        // The dictionary is gone; its files are tried again at the next start.
        await keepForLater(client, taskId, files, attempts).catch(() => undefined)
        return { ok: true, filesKept: files.length }
      }
      await client
        .call('tasks.finish', { id: taskId, outcome: 'failed', detail: 'failed' })
        .catch(() => undefined)
      return { ok: false, code: 'failed' }
    } finally {
      changingFiles.delete(id)
    }
  }

  async function keepForLater(
    client: DatabaseClient,
    taskId: string,
    left: readonly StoredFile[],
    attempts: number
  ): Promise<void> {
    if (attempts + 1 >= MAX_PURGE_ATTEMPTS)
      await client.call('tasks.finish', { id: taskId, outcome: 'failed', detail: 'files_left' })
    else
      await client.call('tasks.advance', {
        id: taskId,
        stage: 'remove',
        checkpoint: { remaining: left, attempts: attempts + 1 }
      })
  }

  // Goes on with a deletion task: the files still left (checkpoint), else all.
  async function continuePurge(
    client: DatabaseClient,
    task: { id: string; input: unknown; checkpoint: unknown }
  ): Promise<void> {
    const { id, files } = (task.input ?? {}) as Record<string, unknown>
    const { remaining, attempts } = (task.checkpoint ?? {}) as Record<string, unknown>
    const all = storedFiles(files)
    const left = remaining === undefined ? all : storedFiles(remaining)
    const tried = Number.isSafeInteger(attempts) ? (attempts as number) : 0
    if (typeof id !== 'string' || !ID.test(id) || !all || !left) {
      await client.call('tasks.finish', { id: task.id, outcome: 'failed', detail: 'unsupported' })
      return
    }
    await purgeWithTask(client, task.id, id, left, tried)
  }

  // Imports and deletions left unfinished by the last run (0075 rule 8): copying
  // is safe to repeat and an already-registered dictionary is recognized; a
  // deletion that already wrote its tombstone goes on to the files.
  async function resumeTasks(client: DatabaseClient): Promise<void> {
    for (const task of await client.call('tasks.unfinished', null)) {
      if (closing) return
      if (task.kind === PURGE_TASK_KIND) {
        await continuePurge(client, task)
        continue
      }
      if (task.kind !== IMPORT_TASK_KIND) continue
      const input = task.input as ImportInput
      const valid =
        input &&
        typeof input.id === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.id) &&
        typeof input.title === 'string' &&
        Array.isArray(input.files) &&
        input.files.length > 0 &&
        input.files.every(
          (file) => typeof file?.path === 'string' && typeof file?.name === 'string'
        )
      if (!valid) {
        await client.call('tasks.finish', {
          id: task.id,
          outcome: 'failed',
          detail: 'unsupported'
        })
        continue
      }
      // An older running import may already have recorded a duplicate.
      await runImport(client, input, task.id, task.stage === 'remove' || task.stage === 'duplicate')
    }
  }

  async function copyNew(
    client: DatabaseClient,
    root: string,
    input: ImportInput,
    taskId: string,
    digest: string,
    resuming: boolean
  ) {
    const { id, title } = input
    if (resuming) await importCopies(root, id)
    const files: DictionaryFile[] = []
    for (const item of input.files) {
      goesOn()
      const { file } = await store(item.path, item.name, root, id)
      if (file.role === 'mdx' && file.digest !== digest) throw new ImportError('copy_failed')
      files.push(file)
      await client.call('tasks.advance', {
        id: taskId,
        stage: 'copy',
        checkpoint: { count: files.length }
      })
    }
    return client.call('dictionaries.register', { id, title, files, taskId })
  }

  async function runImport(
    client: DatabaseClient,
    input: ImportInput,
    taskId?: string,
    removeOnly = false
  ): Promise<DictionaryImportResult> {
    const { id } = input
    const resuming = !!taskId
    async function success() {
      await client.call('tasks.finish', { id: taskId!, outcome: 'succeeded', detail: { id } })
      return { ok: true as const, id }
    }
    async function failure(code: DictionaryImportProblem) {
      await client.call('tasks.finish', { id: taskId!, outcome: 'failed', detail: code })
      return { ok: false as const, code }
    }
    try {
      const root = await folder()
      if (!root) return { ok: false, code: 'no_library' }
      if (taskId) {
        const state = await client.call('dictionaries.status', id)
        if (typeof state !== 'string' || state === 'record_newer') return await success()
        if (state !== 'absent') return await failure('copy_failed')
      }
      let code: DictionaryImportProblem = 'copy_failed'
      try {
        if (!removeOnly && (!resuming || input.digest)) {
          const digest = input.digest ?? (await digestOf(input.files[0].path)).digest
          if (resuming && (await digestOf(input.files[0].path)).digest !== digest)
            throw new ImportError('copy_failed')
          const found = await client.call(
            'dictionaries.lookup',
            taskId ? { digest, taskId, id } : digest
          )
          if (typeof found !== 'string') {
            if (!taskId) return await repair(client, root, found, input)
            code = found.trashedAt ? 'in_trash' : 'duplicate'
          } else if (found !== 'absent') code = found
          else {
            if (!taskId) {
              const begun = await client.call('tasks.begin', {
                kind: IMPORT_TASK_KIND,
                input: { ...input, digest },
                stage: 'copy'
              })
              if (begun.kind !== 'started') return { ok: false, code: 'copy_failed' }
              taskId = begun.task.id
            }
            const result = await copyNew(client, root, input, taskId, digest, resuming)
            if (result.kind === 'registered') return await success()
            code =
              result.kind === 'duplicate'
                ? result.trashed
                  ? 'in_trash'
                  : 'duplicate'
                : result.reason === 'too_many' || result.reason === 'record_newer'
                  ? result.reason
                  : 'unsupported'
          }
        }
      } catch (error) {
        if (error instanceof Closing) throw error
        code = error instanceof ImportError ? error.code : 'copy_failed'
      }
      if (!taskId) return { ok: false, code }
      if ((await folder()) !== root) return { ok: false, code: 'copy_failed' }
      const current = await client.call('dictionaries.status', id)
      if (typeof current !== 'string' || current === 'record_newer') return await success()
      if (
        current === 'absent' &&
        (await removeFiles(client, id, await importCopies(root, id), 'absent')).length
      )
        return { ok: false, code: 'copy_failed' }
      return await failure(code)
    } catch {
      // Unknown outcome: the task and its copies wait for the next start.
      return { ok: false, code: 'copy_failed' }
    }
  }

  return {
    async imported(): Promise<ImportedDictionaries> {
      const list = await records()
      if (!list) return { ok: false, code: 'database_unavailable' }
      const dirs = await directories()
      const client = await deps.database
      const revisions = new Map(
        client
          ? (await client.call('dictionaries.styles', null).catch(() => [])).map(
              (item) => [item.id, item.revision] as const
            )
          : []
      )
      return {
        ok: true,
        dictionaries: await Promise.all(
          list.map(async (record) => ({
            id: record.id,
            title: record.title,
            files: record.files.map(({ name, role, size }) => ({ name, role, size })),
            available: !!(await locate(record, dirs, false)),
            enabled: record.enabled,
            trashedAt: record.trashedAt,
            styleRevision: revisions.get(record.id) ?? null
          }))
        )
      }
    },

    async proposeImport(): Promise<DictionaryImportProposal> {
      if (!(await deps.database)) return { ok: false, code: 'database_unavailable' }
      if (!(await folder())) return { ok: false, code: 'no_library' }
      const mdx = await deps.pickMdx()
      if (!mdx) return { ok: false, code: 'cancelled' }
      if (roleOf(path.basename(mdx)) !== 'mdx') return { ok: false, code: 'not_mdx' }
      const inspected = await deps.worker.call({ type: 'inspect', file: mdx })
      if (!inspected.ok || inspected.header.kind !== 'mdx')
        return {
          ok: false,
          code:
            !inspected.ok && inspected.problem === 'protected'
              ? 'protected'
              : !inspected.ok &&
                  ['unsupported_version', 'unsupported_encoding'].includes(inspected.problem)
                ? 'unsupported'
                : inspected.ok
                  ? 'not_mdx'
                  : 'unreadable'
        }
      const dir = path.dirname(mdx)
      const names = await readdir(dir).catch(() => [] as string[])
      const companions: Extract<DictionaryImportProposal, { ok: true }>['companions'][number][] = []
      const paths = new Map<string, string>()
      for (const name of companionNames(path.basename(mdx), names)) {
        const full = path.join(dir, name)
        const info = await stat(full).catch(() => null)
        if (!info?.isFile()) continue
        const role = roleOf(name) as 'mdd' | 'css'
        let usable = true
        if (role === 'mdd') {
          const check = await deps.worker.call({ type: 'inspect', file: full })
          usable = check.ok && check.header.kind === 'mdd'
        } else usable = info.size <= MAX_CSS_BYTES
        companions.push({ name, role, size: info.size, usable })
        if (usable) paths.set(name, full)
      }
      const fileName = path.basename(mdx)
      const title = (inspected.header.title || fileName.replace(/\.mdx$/i, '')).slice(0, 200)
      const token = randomUUID()
      proposals.set(token, { mdx, title, companions: paths, expires: now() + PROPOSAL_TTL_MS })
      return {
        ok: true,
        token,
        title,
        description: inspected.header.description
          .replace(/<[^>]*>/g, ' ')
          .trim()
          .slice(0, 500),
        entries: inspected.keyCount,
        mdx: { name: fileName, size: (await stat(mdx)).size },
        companions
      }
    },

    async confirmImport(
      token: string,
      include: readonly string[]
    ): Promise<DictionaryImportResult> {
      const proposal = proposals.get(token)
      proposals.delete(token)
      if (!proposal || proposal.expires < now()) return { ok: false, code: 'expired' }
      if (include.some((name) => !proposal.companions.has(name)))
        return { ok: false, code: 'expired' }
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      const input: ImportInput = {
        id: randomUUID(),
        title: proposal.title,
        files: [
          { path: proposal.mdx, name: path.basename(proposal.mdx) },
          ...include.map((name) => ({ path: proposal.companions.get(name)!, name }))
        ]
      }
      return exclusive({ ok: false, code: 'copy_failed' }, () => runImport(client, input))
    },

    // Name, enabled, order and recycle bin (0108).
    async change(request: DictionaryChangeRequest): Promise<DictionaryChangeResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('dictionaries.change', request)
        if (result.kind === 'rejected') return { ok: false, code: result.reason }
        if (!result.record.enabled || result.record.trashedAt) await closeInThread(result.record.id)
        return { ok: true }
      } catch (error) {
        console.error('Dictionary change failed', error)
        return { ok: false, code: 'failed' }
      }
    },

    // The style editor's starting point (0108). Reading changes nothing.
    async style(id: string): Promise<DictionaryStyleState> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('dictionaries.style', { id })
        if (result.kind === 'rejected') return { ok: false, code: result.reason }
        const { style, revision, versions } = result
        return { ok: true, style, revision, versions }
      } catch {
        return { ok: false, code: 'failed' }
      }
    },

    async styleVersion(id: string, revision: string): Promise<DictionaryStyleVersion> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('dictionaries.styleVersion', { id, revision })
        return result.kind === 'found'
          ? { ok: true, style: result.style }
          : { ok: false, code: result.reason }
      } catch {
        return { ok: false, code: 'failed' }
      }
    },

    async saveStyle(
      id: string,
      style: DictionaryStyle,
      expectedRevision: string | null
    ): Promise<DictionaryStyleSaveResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('dictionaries.saveStyle', { id, style, expectedRevision })
        if (result.kind === 'saved') return { ok: true, revision: result.revision }
        if (result.kind === 'changed') return { ok: false, code: 'changed' }
        return { ok: false, code: result.reason }
      } catch (error) {
        console.error('Dictionary style save failed', error)
        return { ok: false, code: 'failed' }
      }
    },

    // One entry for the style preview: `word` if this dictionary has it, else its
    // first entry. Works for a dictionary that is not used in lookups (the next
    // lookup closes it again), not for one in the recycle bin.
    async previewEntry(id: string, word: string): Promise<DictionaryPreviewEntry> {
      const list = await records()
      if (!list) return { ok: false, code: 'database_unavailable' }
      const record = list.find((item) => item.id === id && !item.trashedAt)
      if (!record) return { ok: false, code: 'not_found' }
      const dirs = await directories()
      const paths = await locate(record, dirs)
      if (!paths) return { ok: false, code: 'unavailable' }
      const styles = record.files.filter((file) => file.role === 'css').map((file) => file.name)
      try {
        await ensureOpen(record, paths)
        const key = word.normalize('NFKC').trim()
        let entry: { key: string; html: string } | null = null
        if (key) {
          const [hits] = await deps.worker.call({
            type: 'lookup',
            ids: [id],
            keys: [key],
            limit: 1
          })
          entry = hits?.entries[0] ?? null
        }
        entry ??= await deps.worker.call({ type: 'first', id })
        return { ok: true, entry, styles }
      } catch {
        return { ok: false, code: 'unavailable' }
      }
    },

    // The text of a CSS file the user picks for a custom style; never its path.
    async importCss(): Promise<DictionaryCssImport> {
      const file = await (deps.pickCss ?? (async () => null))()
      if (!file) return { ok: false, code: 'cancelled' }
      if (path.extname(file).toLowerCase() !== '.css') return { ok: false, code: 'unreadable' }
      try {
        const info = await stat(file)
        if (!info.isFile()) return { ok: false, code: 'unreadable' }
        if (info.size > DICTIONARY_CSS_LIMIT) return { ok: false, code: 'too_large' }
        const bytes = await readFile(file)
        const css = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
        if (css.includes('\0')) return { ok: false, code: 'unreadable' }
        return { ok: true, css, name: path.basename(file) }
      } catch {
        return { ok: false, code: 'unreadable' }
      }
    },

    // Permanent deletion from the recycle bin (0108): a task is recorded first, so
    // removing the files continues after a restart.
    async purge(id: string): Promise<DictionaryPurgeResult> {
      if (typeof id !== 'string' || !ID.test(id)) return { ok: false, code: 'invalid_request' }
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      return exclusive({ ok: false, code: 'failed' }, async () => {
        const record = (await records())?.find((item) => item.id === id)
        if (!record) return { ok: false, code: 'not_found' }
        if (!record.trashedAt) return { ok: false, code: 'not_in_trash' }
        if (!(await folder())) return { ok: false, code: 'no_library' }
        const files = record.files.map(({ digest, role }) => ({ digest, role }))
        const begin = () =>
          client.call('tasks.begin', {
            kind: PURGE_TASK_KIND,
            input: { id, files },
            stage: 'remove'
          })
        let begun = await begin()
        if (begun.kind === 'existing') {
          // One deletion task at a time: an earlier one still has files left. It
          // is tried once more now; if files are still held, it gives way.
          const earlier = begun.task
          await continuePurge(client, earlier)
          const still = (await client.call('tasks.unfinished', null)).find(
            (task) => task.id === earlier.id
          )
          if (still)
            await client.call('tasks.finish', {
              id: still.id,
              outcome: 'failed',
              detail: 'files_left'
            })
          begun = await begin()
        }
        if (begun.kind !== 'started') return { ok: false, code: 'failed' }
        return purgeWithTask(client, begun.task.id, id, files)
      })
    },

    async resume(): Promise<void> {
      const client = await deps.database
      if (!client) return
      await exclusive(undefined, () => resumeTasks(client))
    },

    async passed(): Promise<void> {
      const opened = deps.worker.openIds()
      if (!opened.length) return
      const list = await records()
      const dirs = await directories()
      for (const id of opened) {
        const record = list?.find((item) => item.id === id)
        const paths =
          record?.enabled && !record.trashedAt ? await locate(record, dirs, false) : undefined
        if (!paths || openedAt.get(id) !== JSON.stringify([...paths])) await closeInThread(id)
      }
    },

    // Imported-dictionary hits for these keys (the query and its base-pack forms).
    async lookup(keys: readonly string[]): Promise<DictionaryHits[]> {
      const list = await records()
      // Dictionaries no longer in use (turned off, in the bin, deleted here or by
      // sync, or opened only for a style preview) are closed: memory only, no data.
      if (list) {
        const inUse = new Set(
          list.filter((record) => record.enabled && !record.trashedAt).map((record) => record.id)
        )
        for (const openId of deps.worker.openIds())
          if (!inUse.has(openId)) await closeInThread(openId)
      }
      const dirs = await directories()
      if (!list?.length || !dirs.length || !keys.length) return []
      const usable: DictionaryRecord[] = []
      const failed = new Map<string, DictionaryResults>()
      for (const record of list) {
        if (!record.enabled || record.trashedAt) continue
        const paths = await locate(record, dirs)
        if (!paths) continue
        try {
          await ensureOpen(record, paths)
        } catch (error) {
          // Show the problem for this lookup only. The next one opens afresh.
          failed.set(record.id, {
            id: record.id,
            entries: [],
            error: error instanceof Error ? error.message : 'unreadable'
          })
        }
        usable.push(record)
      }
      if (!usable.length) return []
      const client = await deps.database
      const styles = new Map(
        client
          ? (await client.call('dictionaries.styles', null).catch(() => [])).map(
              (item) => [item.id, item.style] as const
            )
          : []
      )
      const results = await deps.worker.call({
        type: 'lookup',
        ids: usable.map((record) => record.id).filter((id) => !failed.has(id)),
        keys,
        limit: HITS_PER_DICTIONARY
      })
      const answers = new Map(results.map((result) => [result.id, result]))
      return usable.flatMap((record) => {
        const result = failed.get(record.id) ?? answers.get(record.id)
        if (!result || (!result.entries.length && !result.error)) return []
        return [
          {
            id: result.id,
            title: record.title,
            entries: result.entries,
            styles: record.files.filter((file) => file.role === 'css').map((file) => file.name),
            style: styles.get(record.id) ?? null,
            ...(result.error ? { problem: result.error } : {})
          }
        ]
      })
    },

    // lingo-asset://dict/<dictionaryId>/<path>: the package's CSS by name, else an
    // MDD resource. Only this dictionary's own files can be reached.
    async serve(request: Request): Promise<Response> {
      if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(405)
      let parts: string[]
      try {
        parts = new URL(request.url).pathname.replace(/^\//, '').split('/').map(decodeURIComponent)
      } catch {
        return textResponse(400)
      }
      const [id, ...rest] = parts
      if (!id || !ID.test(id) || !rest.length) return textResponse(404)
      const list = await records()
      const record = list?.find((item) => item.id === id && !item.trashedAt)
      const dirs = await directories()
      if (!record || !dirs.length) return textResponse(404)
      const wanted = rest.join('/')
      const css = record.files.find(
        (file) => file.role === 'css' && file.name.toLowerCase() === wanted.toLowerCase()
      )
      const paths = await locate(record, dirs)
      if (!paths) return textResponse(404)
      if (css)
        return serveFolderFile(request, path.dirname(paths.get(storedName(css))!), storedName(css))
      const key = resourceKey(wanted)
      const type = RESOURCE_TYPES[path.extname(wanted).toLowerCase()]
      if (!key || !type) return textResponse(404)
      try {
        await ensureOpen(record, paths)
        const bytes = await deps.worker.call({ type: 'resource', id, path: wanted })
        if (!bytes) return textResponse(404)
        return new Response(request.method === 'HEAD' ? null : (bytes as Uint8Array<ArrayBuffer>), {
          status: 200,
          headers: {
            'Content-Type': type,
            'Content-Length': String(bytes.byteLength),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            // A resource is never a page: nothing in it may run or load more.
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
          }
        })
      } catch {
        return textResponse(500)
      }
    },

    // Before the last pass of the closing: afterwards nothing here writes into the folder. The
    // work under way is waited for; an import whose last file is out is registered.
    async end(): Promise<void> {
      closing = true
      await queue
    },

    async close(): Promise<void> {
      await deps.worker.stop()
    }
  }
}

export type DictionaryLibrary = ReturnType<typeof createDictionaryLibrary>
