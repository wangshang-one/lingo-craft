import { isNewerRecord } from './refusal'
import { normalizeRelativePath, parsePresentFiles, reconcileFolder } from '../modules/resources'
import type { FolderReport, PresentFile, RegisteredAsset } from '../modules/resources'

// Matches the folder scanner's own limit.
const MAX_SCANNED_FILES = 100_000

export interface ResourceChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

// One synchronous transaction on the database thread (0075); throwing rolls back.
export interface ResourceTransaction {
  listAssets(): readonly RegisteredAsset[]
  findAssetByPath(relativePath: string): RegisteredAsset | null
  findAsset(assetId: string): RegisteredAsset | null
  insertResource(
    resource: { id: string; name: string; kind: PresentFile['kind'] },
    meta: ResourceChangeMeta
  ): void
  insertAsset(
    asset: {
      id: string
      resourceId: string
      relativePath: string
      originalName: string
      size: number
    },
    meta: ResourceChangeMeta
  ): void
  moveAsset(assetId: string, relativePath: string, size: number, meta: ResourceChangeMeta): void
  recordChange(entity: 'resource' | 'asset', id: string, at: string): number
}

export interface ResourceStore {
  transaction<T>(work: (tx: ResourceTransaction) => T): T
}

export type RegisterResult =
  | {
      readonly kind: 'registered'
      readonly registered: readonly {
        readonly relativePath: string
        readonly resourceId: string
        readonly assetId: string
      }[]
      // Already registered at that path: registering again changes nothing.
      readonly skipped: readonly string[]
    }
  | { readonly kind: 'rejected' | 'unresolved'; readonly reason: string }

export function createResourceOperations(deps: {
  readonly store: ResourceStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  const { store } = deps
  const meta = (deviceId: string): ResourceChangeMeta => ({
    deviceId,
    changeId: deps.newId(),
    at: deps.now().toISOString()
  })

  // Explicit registration (0074): only files the user chose, in place, read-only.
  function register(deviceId: string, files: unknown): RegisterResult {
    const parsed = parsePresentFiles(files)
    if (!parsed) return { kind: 'rejected', reason: 'invalid_files' }
    try {
      return store.transaction((tx): RegisterResult => {
        const registered: { relativePath: string; resourceId: string; assetId: string }[] = []
        const skipped: string[] = []
        for (const file of parsed) {
          if (tx.findAssetByPath(file.relativePath)) {
            skipped.push(file.relativePath)
            continue
          }
          const change = meta(deviceId)
          const resourceId = deps.newId()
          const assetId = deps.newId()
          tx.insertResource({ id: resourceId, name: file.name, kind: file.kind }, change)
          tx.insertAsset(
            {
              id: assetId,
              resourceId,
              relativePath: file.relativePath,
              originalName: file.name,
              size: file.size
            },
            { ...change, changeId: deps.newId() }
          )
          tx.recordChange('resource', resourceId, change.at)
          registered.push({ relativePath: file.relativePath, resourceId, assetId })
        }
        return { kind: 'registered', registered, skipped }
      })
    } catch (error) {
      if (isNewerRecord(error)) return { kind: 'rejected', reason: 'record_newer' }
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  function list(): readonly RegisteredAsset[] {
    return store.transaction((tx) => tx.listAssets())
  }

  // Compares a fresh scan of the folder with what is registered. Read-only.
  function check(present: unknown): FolderReport | null {
    const files = parsePresentFiles(present, MAX_SCANNED_FILES)
    return files ? reconcileFolder(list(), files) : null
  }

  // The user confirms that a missing file now lives at another path in the folder.
  function relocate(
    deviceId: string,
    assetId: string,
    relativePath: unknown,
    size: unknown
  ): { kind: 'moved' } | { kind: 'rejected' | 'unresolved'; reason: string } {
    const path = normalizeRelativePath(relativePath)
    if (!path || !Number.isSafeInteger(size) || (size as number) < 0)
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      return store.transaction((tx) => {
        const asset = tx.findAsset(assetId)
        if (!asset) return { kind: 'rejected', reason: 'asset_missing' }
        const other = tx.findAssetByPath(path)
        if (other && other.assetId !== assetId) return { kind: 'rejected', reason: 'path_taken' }
        const change = meta(deviceId)
        tx.moveAsset(assetId, path, size as number, change)
        tx.recordChange('asset', assetId, change.at)
        return { kind: 'moved' }
      })
    } catch (error) {
      if (isNewerRecord(error)) return { kind: 'rejected', reason: 'record_newer' }
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  function find(assetId: string): RegisteredAsset | null {
    return store.transaction((tx) => tx.findAsset(assetId))
  }

  return { register, list, check, relocate, find }
}
