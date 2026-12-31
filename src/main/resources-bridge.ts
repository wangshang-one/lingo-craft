import type {
  LibraryApi,
  LibraryFile,
  LibraryResult,
  LibrarySnapshot
} from '../shared/contracts/library'
import type {
  ResourceActionResult,
  ResourcesApi,
  ResourcesStatus
} from '../shared/contracts/resources'
import type { DatabaseClient } from './database'
import type { ImportOutcome } from './modules/library'

const CHUNK = 1000

// The database stores NFC. A different spelling can name a different file on disk.
function canRegister(file: LibraryFile): boolean {
  return file.relativePath === file.relativePath.normalize('NFC')
}

// Host side of source-folder registration (M5, 0081). Uses the current folder scan
// as the trusted file list: a page only names relative paths it was shown.
export function createResourcesBridge(deps: {
  readonly library: Pick<LibraryApi, 'current' | 'refresh'> & { known(): Promise<LibraryResult> }
  readonly database: Promise<DatabaseClient | null>
  readonly pickFiles: () => Promise<readonly string[]>
  readonly importFiles: (
    root: string,
    sources: readonly string[],
    check: () => Promise<boolean>,
    onCopied: (relativePath: string) => void
  ) => Promise<ImportOutcome | null>
}): ResourcesApi {
  const failed = (code: Extract<ResourceActionResult, { ok: false }>['code']) =>
    ({ ok: false, code }) as const

  async function context(
    list: () => Promise<LibraryResult>
  ): Promise<
    | { readonly error: 'database_unavailable' | 'no_library' }
    | { readonly error: null; readonly client: DatabaseClient; readonly library: LibrarySnapshot }
  > {
    const client = await deps.database
    if (!client) return { error: 'database_unavailable' }
    const state = await list()
    if (!state.ok || !state.library) return { error: 'no_library' }
    return { error: null, client, library: state.library }
  }

  async function registerFiles(
    client: DatabaseClient,
    root: string,
    files: readonly LibraryFile[]
  ): Promise<ResourceActionResult> {
    let registered = 0
    let skipped = 0
    for (let start = 0; start < files.length; start += CHUNK) {
      const current = await deps.library.current()
      if (!current.ok || current.library?.root !== root) return failed('no_library')
      const result = await client.call('resources.register', {
        files: files.slice(start, start + CHUNK).map((file) => ({
          relativePath: file.relativePath,
          name: file.name,
          kind: file.kind,
          size: file.size
        }))
      })
      if (result.kind !== 'registered')
        return failed(
          result.reason === 'record_newer'
            ? result.reason
            : result.reason === 'invalid_files'
              ? 'invalid_request'
              : 'failed'
        )
      registered += result.registered.length
      skipped += result.skipped.length
    }
    return { ok: true, registered, skipped, imported: [], unsupported: [] }
  }

  return {
    async status(): Promise<ResourcesStatus> {
      const found = await context(deps.library.known)
      if (found.error) return { available: false, reason: found.error }
      const report = await found.client.call('resources.check', {
        files: found.library.files.filter(canRegister)
      })
      if (!report) return { available: false, reason: 'no_library' }
      return {
        available: true,
        registered: report.present.map((item) => ({
          relativePath: item.asset.relativePath,
          assetId: item.asset.assetId
        })),
        changed: report.present
          .filter((item) => item.sizeChanged)
          .map((item) => item.asset.relativePath),
        missing: report.missing.map((item) => ({
          assetId: item.asset.assetId,
          relativePath: item.asset.relativePath,
          name: item.asset.originalName,
          candidates: item.candidates.map((candidate) => candidate.relativePath)
        }))
      }
    },
    async register(relativePaths) {
      const found = await context(deps.library.current)
      if (found.error) return failed(found.error)
      const wanted = new Set(relativePaths)
      const files = found.library.files.filter((file) => wanted.has(file.relativePath))
      if (files.length !== wanted.size) return failed('not_found')
      try {
        return await registerFiles(found.client, found.library.root, files.filter(canRegister))
      } catch {
        return failed('failed')
      }
    },
    async relocate(assetId, relativePath) {
      const found = await context(deps.library.current)
      if (found.error) return failed(found.error)
      const file = found.library.files.find((item) => item.relativePath === relativePath)
      if (!file || !canRegister(file)) return failed('not_found')
      try {
        const result = await found.client.call('resources.relocate', {
          assetId,
          relativePath,
          size: file.size
        })
        if (result.kind === 'moved')
          return { ok: true, registered: 0, skipped: 0, imported: [], unsupported: [] }
        return failed(
          result.reason === 'record_newer'
            ? result.reason
            : result.reason === 'path_taken'
              ? 'path_taken'
              : result.reason === 'asset_missing'
                ? 'not_found'
                : 'failed'
        )
      } catch {
        return failed('failed')
      }
    },
    async importFiles() {
      const found = await context(deps.library.current)
      if (found.error) return failed(found.error)
      const sources = await deps.pickFiles()
      if (!sources.length)
        return {
          ok: true,
          registered: 0,
          skipped: 0,
          imported: [],
          copied: 0,
          unregistered: [],
          unsupported: []
        }
      try {
        const copies = new Set<string>()
        const check = async () => {
          const current = await deps.library.current()
          return current.ok && current.library?.root === found.library.root
        }
        const outcome = await deps.importFiles(found.library.root, sources, check, (file) =>
          copies.add(file)
        )
        if (!outcome) return failed('no_library')
        // The copies appear in a fresh scan; register exactly those files.
        const refreshed = await deps.library.refresh()
        if (!refreshed.ok || refreshed.library?.root !== found.library.root)
          return failed('no_library')
        const wanted = new Set(outcome.imported)
        const files = refreshed.library.files.filter(
          (file) => wanted.has(file.relativePath) && canRegister(file)
        )
        const result = await registerFiles(found.client, found.library.root, files)
        if (!result.ok) return result
        const registeredPaths = new Set(files.map((file) => file.relativePath))
        const imported = outcome.imported.filter((file) => registeredPaths.has(file))
        return {
          ...result,
          imported,
          copied: imported.filter((file) => copies.has(file)).length,
          unregistered: outcome.imported.filter((file) => !registeredPaths.has(file)),
          unsupported: outcome.unsupported
        }
      } catch {
        return failed('failed')
      }
    }
  }
}
