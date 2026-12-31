import { stat } from 'node:fs/promises'
import path from 'node:path'
import {
  assetUrl,
  type ReaderApi,
  type ReaderOpenResult,
  type ReaderSaveResult
} from '../shared/contracts/reader'
import { serveFolderFile, textResponse } from './asset-files'
import type { DatabaseClient } from './database'
import { normalizeRelativePath } from './modules/resources'

const ID = /^[A-Za-z0-9-]{1,64}$/
// Data the PDF reader loads at run time (copied from pdfjs-dist at build time).
export const PDFJS_DATA_FOLDERS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const

// Host side of reading (0083). A page names a registered asset; the file is found
// in the bound source folder. Nothing here accepts a path from the page.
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

  async function serveAsset(request: Request, assetId: string): Promise<Response> {
    if (!ID.test(assetId)) return textResponse(400)
    try {
      const found = await locate(assetId)
      if (found.error) return textResponse(found.error === 'not_found' ? 404 : 503)
      return await serveFolderFile(request, found.root, found.asset.relativePath)
    } catch {
      return textResponse(500)
    }
  }

  return {
    async open(assetId): Promise<ReaderOpenResult> {
      if (!ID.test(assetId)) return { ok: false, code: 'invalid_request' }
      try {
        const found = await locate(assetId)
        if (found.error) return { ok: false, code: found.error }
        const { asset, client, root } = found
        if (asset.kind !== 'pdf' && asset.kind !== 'audio') return { ok: false, code: 'not_found' }
        let size: number
        try {
          // stat does not read content, so a cloud placeholder is not downloaded yet.
          size = (await stat(path.join(root, ...asset.relativePath.split('/')))).size
        } catch {
          return { ok: false, code: 'missing_file' }
        }
        return {
          ok: true,
          resource: {
            resourceId: asset.resourceId,
            assetId: asset.assetId,
            name: asset.resourceName,
            kind: asset.kind,
            relativePath: asset.relativePath,
            size: asset.size,
            sizeChanged: size !== asset.size,
            url: assetUrl(asset.assetId)
          },
          position: await client.call('reader.position', { resourceId: asset.resourceId })
        }
      } catch {
        return { ok: false, code: 'database_unavailable' }
      }
    },
    async savePosition(resourceId, position): Promise<ReaderSaveResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const result = await client.call('reader.savePosition', { resourceId, position })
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
    // lingo-asset://asset/<assetId> and lingo-asset://pdfjs/<folder>/<file>.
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
