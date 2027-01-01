import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { parseRange } from './modules/reader'
import { normalizeRelativePath } from './modules/resources'

// Streams one file from a fixed folder for the lingo-asset scheme (0083). The
// caller decides which folder and relative path are allowed; this only makes sure
// the file really lies inside that folder (no "..", no link leading outside) and
// answers byte ranges. Plain Node so it can be tested without Electron.

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript'
}

const COMMON = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // Only the app's own page lives in this session; the PDF reader fetches with
  // ranges from a different origin (file:// or the dev server).
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range'
}

export const textResponse = (status: number, text = '') =>
  new Response(text, { status, headers: { ...COMMON, 'Content-Type': 'text/plain' } })

export function assetMethod(request: Request) {
  if (request.method === 'OPTIONS')
    return new Response(null, {
      status: 204,
      headers: {
        ...COMMON,
        'Access-Control-Allow-Methods': 'GET, HEAD',
        'Access-Control-Allow-Headers': 'Range'
      }
    })
  if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(405)
  return null
}
const inside = (root: string, file: string): boolean => {
  const relative = path.relative(root, file)
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export async function serveFolderFile(
  request: Request,
  root: string,
  relativePath: string
): Promise<Response> {
  const refusal = assetMethod(request)
  if (refusal) return refusal

  const normalized = normalizeRelativePath(relativePath)
  if (!normalized) return textResponse(400)
  let file: string
  let size: number
  try {
    const canonicalRoot = await realpath(root)
    file = await realpath(path.join(canonicalRoot, ...normalized.split('/')))
    // Links or junctions may point anywhere; the real target must stay inside.
    if (!inside(canonicalRoot, file)) return textResponse(403)
    const info = await stat(file)
    if (!info.isFile()) return textResponse(404)
    size = info.size
  } catch {
    return textResponse(404)
  }
  return serveBytes(request, file, size)
}
export function serveBytes(
  request: Request,
  file: string,
  size: number,
  bytes?: Uint8Array,
  handle?:
    | import('node:fs/promises').FileHandle
    | ReturnType<typeof import('./drive/windows').materialHandle>
) {
  const headers: Record<string, string> = {
    ...COMMON,
    'Accept-Ranges': 'bytes',
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  }
  const range = parseRange(request.headers.get('range'), size)
  if (range.kind === 'unsatisfiable')
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${size}` }
    })
  const [start, end] = range.kind === 'partial' ? [range.start, range.end] : [0, size - 1]
  const length = size === 0 ? 0 : end - start + 1
  headers['Content-Length'] = String(length)
  if (range.kind === 'partial') headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  const status = range.kind === 'partial' ? 206 : 200
  // Reading starts only here: a cloud-drive placeholder downloads when opened.
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers })
  if (bytes)
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status, headers })
  if (handle && 'seek' in handle) {
    handle.seek(start)
    let remaining = length
    const close = () => {
      request.signal.removeEventListener('abort', close)
      handle.close()
    }
    const body = new ReadableStream<Uint8Array>(
      {
        start() {
          request.signal.addEventListener('abort', close, { once: true })
          if (request.signal.aborted) close()
        },
        async pull(controller) {
          try {
            const data = await handle.read(remaining)
            controller.enqueue(data)
            remaining -= data.length
            if (!remaining) {
              controller.close()
              close()
            }
          } catch (error) {
            close()
            controller.error(error)
          }
        },
        cancel: close
      },
      { highWaterMark: 0 }
    )
    return new Response(body, { status, headers })
  }
  const stream = handle
    ? handle.createReadStream({ start, end })
    : createReadStream(file, { start, end })
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers })
}
