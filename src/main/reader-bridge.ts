import { open, lstat } from 'node:fs/promises'
import {
  assetUrl,
  type ReaderApi,
  type ReaderOpenResult,
  type ReaderSaveResult
} from '../shared/contracts/reader'
import { serveBytes, assetMethod, serveFolderFile, textResponse } from './asset-files'
import type { DatabaseClient } from './database'
import { materialHandle } from './drive/windows'
import { compareFile, localPath, FileChanged } from './folder/material'
import { fileVersion } from './folder/disk'
import type { PlaceRef } from '../shared/contracts/reader'
import { isEdition, normalizeRelativePath, type RegisteredAsset } from './modules/resources'

const ID = /^[A-Za-z0-9-]{1,64}$/
// Data the PDF reader loads at run time (copied from pdfjs-dist at build time).
export const PDFJS_DATA_FOLDERS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const

// Host side of reading (0083). A page names a registered asset; the file is found
// in the library. Nothing here accepts a path from the page.
export function createReaderBridge(deps: {
  readonly root: () => Promise<string | null>
  readonly mayRead?: () => Promise<boolean>
  readonly database: Promise<DatabaseClient | null>
  // Folder holding the PDF reader's data folders.
  readonly pdfjsData: string
}): ReaderApi & { serve(request: Request): Promise<Response> } {
  async function locate(assetId: string) {
    const client = await deps.database
    if (!client) return { error: 'database_unavailable' as const }
    const root = await deps.root()
    if (!root) return { error: 'no_library' as const }
    const asset = await client.call('resources.find', { assetId })
    if (!asset) return { error: 'not_found' as const }
    if (deps.mayRead && !(await deps.mayRead())) return { error: 'no_library' as const }
    return { error: null, client, root, asset }
  }

  const pinned = new Map<string, { version: string; digest: string; copy: string }>()
  const compared = new Map<string, { version: string; digest: string }>()
  async function check(root: string, asset: RegisteredAsset) {
    if (!asset.copy) return null
    const file = await localPath(root, asset.relativePath)
    const info = await lstat(file, { bigint: true })
    if (!info.isFile() || Number(info.size) !== asset.size) return null
    const version = fileVersion(info)
    const known = compared.get(asset.assetId)
    const checked = known?.version === version ? known : await compareFile(file)
    if (checked.digest !== asset.fingerprint || checked.version !== version) return null
    compared.set(asset.assetId, checked)
    return { copy: asset.copy, digest: checked.digest, version }
  }
  async function serveAsset(request: Request, pathname: string) {
    const [assetId, copy, ...extra] = pathname.split('/')
    if (!ID.test(assetId) || !copy || !ID.test(copy) || extra.length) return textResponse(400)
    const refusal = assetMethod(request)
    if (refusal) return refusal
    try {
      const found = await locate(assetId)
      if (found.error) return textResponse(found.error === 'not_found' ? 409 : 503)
      const pin = pinned.get(assetId)
      const { asset, root } = found
      if (!pin || asset.copy !== copy || pin.copy !== copy || pin.digest !== asset.fingerprint)
        return textResponse(409)
      const file = await localPath(root, asset.relativePath)
      const handle =
        process.platform === 'win32' ? materialHandle(file, false) : await open(file, 'r')
      let streaming = false
      try {
        if (
          fileVersion('seek' in handle ? handle.stat() : await handle.stat({ bigint: true })) !==
          pin.version
        )
          return textResponse(409)
        const response = serveBytes(request, file, asset.size, undefined, handle)
        streaming = !!response.body && response.ok
        return response
      } finally {
        if (!streaming) await handle.close()
      }
    } catch {
      return textResponse(409)
    }
  }
  function valid(ref: PlaceRef) {
    return (
      ref &&
      typeof ref.id === 'string' &&
      ID.test(ref.id) &&
      typeof ref.assetId === 'string' &&
      ID.test(ref.assetId) &&
      ['note', 'position', 'excerpt', 'speaking-attempt'].includes(ref.kind) &&
      (ref.edition === null || isEdition(ref.edition))
    )
  }
  return {
    async place(ref) {
      if (!valid(ref)) return { kind: 'gone' }
      const found = await locate(ref.assetId)
      if (found.error || !found.asset.copy) return { kind: 'gone' }
      const { client, asset } = found
      const edition = ref.edition
      if (!edition) return { kind: 'other-edition' }
      const here = async (candidate: typeof asset) => {
        if (candidate.fingerprint !== edition || !candidate.copy) return false
        try {
          return !!(await check(found.root, candidate))
        } catch {
          return false
        }
      }
      if (await here(asset)) return { kind: 'here', assetId: asset.assetId }
      for (const other of await client.call('resources.list', null))
        if (other.assetId !== asset.assetId && (await here(other)))
          return { kind: 'here', assetId: other.assetId }
      return asset.fingerprint === edition ? { kind: 'gone' } : { kind: 'other-edition' }
    },
    async open(assetId): Promise<ReaderOpenResult> {
      if (!ID.test(assetId)) return { ok: false, code: 'invalid_request' }
      try {
        const found = await locate(assetId)
        if (found.error) return { ok: false, code: found.error }
        const { asset, client, root } = found
        if (asset.kind !== 'pdf' && asset.kind !== 'audio') return { ok: false, code: 'not_found' }
        try {
          const pin = await check(root, asset)
          if (!pin) return { ok: false, code: 'other_content' }
          pinned.set(assetId, pin)
        } catch (error) {
          return {
            ok: false,
            code: error instanceof FileChanged ? 'other_content' : 'missing_file'
          }
        }
        const saved = await client.call('reader.position', { resourceId: asset.resourceId })
        return {
          ok: true,
          resource: {
            resourceId: asset.resourceId,
            assetId: asset.assetId,
            name: asset.resourceName,
            kind: asset.kind,
            size: asset.size,
            edition: asset.fingerprint,
            copy: asset.copy,
            url: assetUrl(asset.assetId, asset.copy)
          },
          position: saved.edition === asset.fingerprint ? saved.position : null
        }
      } catch {
        return { ok: false, code: 'database_unavailable' }
      }
    },
    async savePosition(resourceId, position, edition): Promise<ReaderSaveResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('reader.savePosition', { resourceId, position, edition })
        if (result.kind === 'saved' || result.kind === 'unchanged') return { ok: true }
        return {
          ok: false,
          code:
            'reason' in result && result.reason === 'record_newer'
              ? result.reason
              : result.kind === 'rejected'
                ? 'invalid_request'
                : 'failed'
        }
      } catch {
        return { ok: false, code: 'failed' }
      }
    },
    // lingo-asset://asset/<assetId>/<copy> and lingo-asset://pdfjs/<folder>/<file>.
    async serve(request) {
      let url: URL
      try {
        url = new URL(request.url)
      } catch {
        return textResponse(400)
      }
      let pathname: string
      try {
        pathname = decodeURIComponent(url.pathname).replace(/^\//, '')
      } catch {
        return textResponse(400)
      }
      if (url.hostname === 'asset') return serveAsset(request, pathname)
      if (url.hostname === 'pdfjs') {
        const relative = normalizeRelativePath(pathname)
        const folder = relative?.split('/')[0]
        if (
          !relative ||
          relative.split('/').length !== 2 ||
          !(PDFJS_DATA_FOLDERS as readonly string[]).includes(folder!)
        )
          return textResponse(404)
        return serveFolderFile(request, deps.pdfjsData, relative)
      }
      return textResponse(404)
    }
  }
}
