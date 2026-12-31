import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseQuery } from '../modules/language-pack'
import type {
  DictionaryApi,
  DictionaryEntry,
  DictionaryStatus,
  DictionaryTask
} from '../../shared/contracts/dictionary'
import type { DatabaseClient } from '../database'
import { CONVERTER_VERSION, openPackFile, type BuildResult, type OpenPack } from './pack-file'

// Installs and serves the JMdict base language pack on this computer (0084).
// Layout of `directory` (userData/packs/jmdict):
//   active.json                     which pack file is in use (written last, atomically)
//   source/<sha256>.gz              the downloaded official file, kept for rebuilds
//   jmdict-<sha12>-c<n>.sqlite      the read-only lookup file
//   *.part / *.building             unfinished work, removed or redone after a restart

export const JMDICT_URL = 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz'
export const TASK_KIND = 'language-pack.install'
const MAX_DOWNLOAD = 64 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const LOOKUP_LIMIT = 40
const DIGEST = /^[0-9a-f]{64}$/

interface Manifest {
  readonly format: 1
  readonly file: string
  readonly sourceDigest: string
  readonly sourceUrl: string
  readonly installedAt: string
  readonly converter: number
}

type Failure = NonNullable<DictionaryTask['error']>
class InstallError extends Error {
  constructor(readonly code: Failure) {
    super(code)
  }
}

export interface LanguagePackDeps {
  readonly directory: string
  readonly database: Promise<DatabaseClient | null>
  // Electron's net.fetch in the app (system proxy settings); a fake in tests.
  readonly fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>
  // Builds the lookup file; a worker thread in the app, in-process in tests.
  readonly build: (
    input: { source: string; output: string; sourceDigest: string },
    onProgress: (entries: number) => void
  ) => Promise<BuildResult>
  readonly now?: () => Date
  readonly url?: string
  readonly maxDownload?: number
}

export type PackLookup =
  | {
      readonly ok: true
      readonly query: string
      readonly entries: readonly DictionaryEntry[]
      readonly more: boolean
      readonly englishIndexAvailable?: boolean
      readonly glossIds?: readonly number[]
    }
  | { readonly ok: false; readonly code: 'not_installed' | 'invalid_query' | 'failed' }

export function createLanguagePackService(deps: LanguagePackDeps): Pick<
  DictionaryApi,
  'status' | 'install'
> & {
  lookup(query: string): Promise<PackLookup>
  // Entries by JMdict number, with the installed pack's digest (0086).
  entries(sourceIds: readonly number[]): Promise<{
    readonly packDigest: string | null
    readonly entries: ReadonlyMap<number, DictionaryEntry>
  }>
  // Continues tasks left unfinished by a previous run (0075 rule 8: redo-safe).
  resume(): Promise<void>
  // Resolves when the task running in this process (if any) has ended.
  settled(): Promise<void>
  close(): void
} {
  const now = deps.now ?? (() => new Date())
  const url = deps.url ?? JMDICT_URL
  const maxDownload = deps.maxDownload ?? MAX_DOWNLOAD
  const manifestFile = path.join(deps.directory, 'active.json')
  const sourceDir = path.join(deps.directory, 'source')
  let pack: OpenPack | null = null
  let packInfo: { installedAt: string } | null = null
  let task: DictionaryTask | null = null
  let running: Promise<void> | null = null
  let ready: Promise<void> | null = null

  async function readManifest(): Promise<Manifest | null> {
    try {
      const value = JSON.parse(await readFile(manifestFile, 'utf8')) as Manifest
      if (
        value.format !== 1 ||
        typeof value.file !== 'string' ||
        !/^jmdict-[0-9a-f]{12}-c\d+\.sqlite$/.test(value.file) ||
        !DIGEST.test(value.sourceDigest) ||
        ![1, CONVERTER_VERSION].includes(value.converter)
      )
        return null
      return value
    } catch {
      return null
    }
  }

  // Opens the active pack once; a missing or broken pack just means "not installed".
  function load(): Promise<void> {
    ready ??= (async () => {
      const manifest = await readManifest()
      if (!manifest) return
      try {
        pack = openPackFile(path.join(deps.directory, manifest.file))
        packInfo = { installedAt: manifest.installedAt }
      } catch (error) {
        console.error('Language pack unreadable', error)
      }
    })()
    return ready
  }

  async function status(): Promise<DictionaryStatus> {
    await load()
    return {
      canInstall: !!(await deps.database),
      pack:
        pack && packInfo
          ? {
              name: 'JMdict',
              created: pack.created,
              entries: pack.entries,
              installedAt: packInfo.installedAt,
              sourceDigest: pack.sourceDigest
            }
          : null,
      task
    }
  }

  async function download(taskId: string): Promise<string> {
    await mkdir(sourceDir, { recursive: true })
    const part = path.join(deps.directory, `${taskId}.part`)
    let response: Response
    try {
      response = await deps.fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    } catch {
      throw new InstallError('network')
    }
    if (!response.ok || !response.body) throw new InstallError('network')
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxDownload) throw new InstallError('too_large')
    const hash = createHash('sha256')
    const file = await open(part, 'w')
    let bytes = 0
    let head: Uint8Array | null = null
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength
        if (bytes > maxDownload) throw new InstallError('too_large')
        head ??= chunk.subarray(0, 2)
        hash.update(chunk)
        await file.write(chunk)
        task = { ...task!, progress: { bytes, totalBytes: declared || undefined } }
      }
    } catch (error) {
      await file.close()
      await rm(part, { force: true })
      throw error instanceof InstallError ? error : new InstallError('network')
    }
    await file.close()
    // gzip files start with 1f 8b.
    if (!head || head[0] !== 0x1f || head[1] !== 0x8b) {
      await rm(part, { force: true })
      throw new InstallError('invalid_source')
    }
    const digest = hash.digest('hex')
    const target = path.join(sourceDir, `${digest}.gz`)
    await rename(part, target)
    return digest
  }

  async function exists(file: string): Promise<boolean> {
    return stat(file).then(
      (info) => info.isFile(),
      () => false
    )
  }

  async function activate(digest: string, file: string): Promise<void> {
    const manifest: Manifest = {
      format: 1,
      file,
      sourceDigest: digest,
      sourceUrl: url,
      installedAt: now().toISOString(),
      converter: CONVERTER_VERSION
    }
    const next = openPackFile(path.join(deps.directory, file))
    const temp = `${manifestFile}.tmp`
    await writeFile(temp, JSON.stringify(manifest, null, 2))
    await rename(temp, manifestFile)
    const previous = pack
    pack = next
    packInfo = { installedAt: manifest.installedAt }
    previous?.close()
    await cleanup(file, digest)
  }

  // Removes files that the active pack does not use (old versions, leftovers).
  async function cleanup(activeFile: string | null, activeDigest: string | null): Promise<void> {
    const remove = (file: string) => rm(file, { force: true }).catch(() => undefined)
    for (const name of await readdir(deps.directory).catch(() => [] as string[]))
      if (
        (name.endsWith('.sqlite') && name !== activeFile) ||
        name.endsWith('.building') ||
        name.endsWith('.part')
      )
        await remove(path.join(deps.directory, name))
    for (const name of await readdir(sourceDir).catch(() => [] as string[]))
      if (name !== `${activeDigest}.gz`) await remove(path.join(sourceDir, name))
  }

  async function run(client: DatabaseClient, id: string, checkpoint: unknown): Promise<void> {
    const advance = (stage: DictionaryTask['stage'], value: unknown) =>
      client.call('tasks.advance', { id, stage, checkpoint: value })
    try {
      // Resume after the download if its file is still there (checked by name = digest).
      const saved = (checkpoint as { sourceDigest?: unknown } | null)?.sourceDigest
      let digest: string
      if (
        typeof saved === 'string' &&
        DIGEST.test(saved) &&
        (await exists(path.join(sourceDir, `${saved}.gz`)))
      )
        digest = saved
      else {
        task = { ...task!, stage: 'download', progress: {} }
        digest = await download(id)
      }
      const current = await readManifest()
      if (current?.sourceDigest === digest && pack?.converter === CONVERTER_VERSION) {
        task = { ...task!, state: 'succeeded', stage: 'activate', unchanged: true }
        await client.call('tasks.finish', {
          id,
          outcome: 'succeeded',
          detail: { digest, unchanged: true }
        })
        return
      }
      await advance('build', { sourceDigest: digest })
      task = { ...task!, stage: 'build', progress: { entries: 0 } }
      const file = `jmdict-${digest.slice(0, 12)}-c${CONVERTER_VERSION}.sqlite`
      const building = path.join(deps.directory, `${file}.building`)
      let result: BuildResult
      try {
        result = await deps.build(
          { source: path.join(sourceDir, `${digest}.gz`), output: building, sourceDigest: digest },
          (entries) => {
            task = { ...task!, progress: { entries } }
          }
        )
      } catch (error) {
        console.error('Language pack build failed', error)
        await rm(building, { force: true })
        throw new InstallError('invalid_source')
      }
      task = { ...task!, stage: 'activate' }
      await advance('activate', { sourceDigest: digest })
      try {
        await rename(building, path.join(deps.directory, file))
        await activate(digest, file)
      } catch (error) {
        console.error('Language pack activation failed', error)
        throw new InstallError('storage')
      }
      task = { ...task!, state: 'succeeded', progress: { entries: result.entries } }
      await client.call('tasks.finish', {
        id,
        outcome: 'succeeded',
        detail: { digest, entries: result.entries }
      })
    } catch (error) {
      const code: Failure = error instanceof InstallError ? error.code : 'storage'
      if (!(error instanceof InstallError)) console.error('Language pack install failed', error)
      task = { ...task!, state: 'failed', error: code }
      await client
        .call('tasks.finish', { id, outcome: 'failed', detail: code })
        .catch(() => undefined)
    }
  }

  function start(client: DatabaseClient, id: string, checkpoint: unknown, stage: string) {
    task = {
      id,
      state: 'running',
      stage: stage === 'build' || stage === 'activate' ? stage : 'download',
      progress: {}
    }
    running = run(client, id, checkpoint).finally(() => {
      running = null
    })
  }

  return {
    status,
    async install() {
      await load()
      const client = await deps.database
      if (!client || running) return status()
      await mkdir(deps.directory, { recursive: true })
      const begun = await client.call('tasks.begin', {
        kind: TASK_KIND,
        input: { pack: 'jmdict', url },
        stage: 'download'
      })
      if (begun.kind === 'rejected') return status()
      start(client, begun.task.id, begun.task.checkpoint, begun.task.stage)
      return status()
    },
    async lookup(query: string): Promise<PackLookup> {
      const folded = parseQuery(query)
      if (!folded) return { ok: false, code: 'invalid_query' }
      await load()
      if (!pack) return { ok: false, code: 'not_installed' }
      try {
        return {
          ok: true,
          query: folded,
          englishIndexAvailable: pack.englishIndexAvailable,
          ...pack.lookup(folded, LOOKUP_LIMIT)
        }
      } catch (error) {
        console.error('Dictionary lookup failed', error)
        return { ok: false, code: 'failed' }
      }
    },
    async entries(sourceIds) {
      await load()
      if (!pack) return { packDigest: null, entries: new Map() }
      try {
        return { packDigest: pack.sourceDigest, entries: pack.bySource(sourceIds) }
      } catch (error) {
        console.error('Language pack read failed', error)
        return { packDigest: pack.sourceDigest, entries: new Map() }
      }
    },
    async resume() {
      await load()
      const client = await deps.database
      if (!client || running) return
      // Nothing runs yet, so half-written files from the last run can go. Source
      // files stay: an unfinished task may continue from one of them.
      for (const name of await readdir(deps.directory).catch(() => [] as string[]))
        if (name.endsWith('.part') || name.endsWith('.building'))
          await rm(path.join(deps.directory, name), { force: true }).catch(() => undefined)
      const unfinished = (await client.call('tasks.unfinished', null)).filter(
        (item) => item.kind === TASK_KIND
      )
      if (!unfinished.length) {
        const manifest = await readManifest()
        if (
          manifest &&
          manifest.converter < CONVERTER_VERSION &&
          (await exists(path.join(sourceDir, `${manifest.sourceDigest}.gz`)))
        ) {
          const begun = await client.call('tasks.begin', {
            kind: TASK_KIND,
            input: { pack: 'jmdict', url },
            stage: 'build'
          })
          if (begun.kind !== 'rejected')
            start(client, begun.task.id, { sourceDigest: manifest.sourceDigest }, 'build')
          return
        }
        await cleanup(manifest?.file ?? null, manifest?.sourceDigest ?? null)
        return
      }
      const [first] = unfinished
      start(client, first.id, first.checkpoint, first.stage)
    },
    settled: () => running ?? Promise.resolve(),
    close() {
      pack?.close()
      pack = null
    }
  }
}
