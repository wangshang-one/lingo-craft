// Reading registered material (PDF/audio, 0083). A page names only a registered
// asset ID; the host finds the file in the bound source folder and streams it
// through the asset scheme. Pages never send file paths.

export const readerChannels = {
  open: 'reader:open',
  savePosition: 'reader:save-position'
} as const

// Privileged scheme served by the host: `lingo-asset://asset/<assetId>` for a
// registered file, `lingo-asset://pdfjs/<folder>/<file>` for the PDF reader's
// bundled data (character maps, standard fonts, decoders, colour profiles).
export const ASSET_SCHEME = 'lingo-asset'
export const assetUrl = (assetId: string): string =>
  `${ASSET_SCHEME}://asset/${encodeURIComponent(assetId)}`
export const PDFJS_DATA_URL = `${ASSET_SCHEME}://pdfjs/`

// Where in one carrier something is (storage.md "多种资料载体"). Positions are in
// the reader's own order: `page` is the 1-based page index inside the PDF file,
// `pageLabel` is the printed page number when the PDF declares one; they differ
// for most textbooks and are kept apart.
export type ReaderAnchor =
  | { readonly kind: 'pdf-page'; readonly page: number; readonly pageLabel?: string }
  | {
      readonly kind: 'pdf-text'
      readonly page: number
      readonly pageLabel?: string
      // The selected text exactly as the PDF text layer gave it.
      readonly text: string
      // Selection boxes as fractions of the page: [left, top, width, height].
      readonly rects: readonly (readonly [number, number, number, number])[]
    }
  // Seconds from the start; `end` is absent for a single point in time.
  | { readonly kind: 'audio-time'; readonly start: number; readonly end?: number }

// The fixed carrier an anchor belongs to. Files are registered in place without
// reading their content (0081), so the size is the version check until a
// fingerprint exists: a different size means the anchor may no longer match.
export interface ReaderSource {
  readonly resourceId: string
  readonly assetId: string
  readonly assetSize: number
}

export interface ReaderResource {
  readonly resourceId: string
  readonly assetId: string
  readonly name: string
  readonly kind: 'pdf' | 'audio'
  readonly relativePath: string
  // Size recorded at registration, and whether the file on disk now differs.
  readonly size: number
  readonly sizeChanged: boolean
  readonly url: string
}

export type ReaderOpenResult =
  | {
      readonly ok: true
      readonly resource: ReaderResource
      // Last reading position saved for this resource (on any computer), if any.
      readonly position: ReaderAnchor | null
    }
  | {
      readonly ok: false
      readonly code:
        'database_unavailable' | 'no_library' | 'not_found' | 'missing_file' | 'invalid_request'
    }

export type ReaderSaveResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'database_unavailable' | 'invalid_request' | 'record_newer' | 'failed'
    }

export interface ReaderApi {
  open(assetId: string): Promise<ReaderOpenResult>
  savePosition(resourceId: string, position: ReaderAnchor): Promise<ReaderSaveResult>
}
