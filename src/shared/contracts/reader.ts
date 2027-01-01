// The host streams the verified copy. The page never needs its path.
export const readerChannels = {
  open: 'reader:open',
  place: 'reader:place',
  savePosition: 'reader:save-position'
} as const

// Privileged scheme served by the host: `lingo-asset://asset/<assetId>/<copy>` for a
// registered file, `lingo-asset://pdfjs/<folder>/<file>` for the PDF reader's
// bundled data (character maps, standard fonts, decoders, colour profiles).
export const ASSET_SCHEME = 'lingo-asset'
export const assetUrl = (assetId: string, copy: string): string =>
  `${ASSET_SCHEME}://asset/${encodeURIComponent(assetId)}/${encodeURIComponent(copy)}`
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

export interface ReaderSource {
  readonly resourceId: string
  readonly assetId: string
  readonly edition: string
}

export interface ReaderResource {
  readonly resourceId: string
  readonly assetId: string
  readonly name: string
  readonly kind: 'pdf' | 'audio'
  readonly size: number
  readonly edition: string
  readonly copy: string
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
        | 'database_unavailable'
        | 'no_library'
        | 'not_found'
        | 'missing_file'
        | 'other_content'
        | 'invalid_request'
    }

export type ReaderSaveResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'database_unavailable' | 'invalid_request' | 'record_newer' | 'failed'
    }

export interface PlaceRef {
  readonly kind: 'excerpt' | 'position' | 'note' | 'speaking-attempt'
  readonly id: string // of the record; of the item for a position
  readonly assetId: string
  readonly edition: string | null
}
export type PlaceAnswer =
  | { readonly kind: 'here'; readonly assetId: string } // also another entry with this digest
  | { readonly kind: 'other-edition' }
  | { readonly kind: 'gone' } // no such entry, or its file is not in the library
export interface ReaderApi {
  place(ref: PlaceRef): Promise<PlaceAnswer>
  open(assetId: string): Promise<ReaderOpenResult>
  savePosition(
    resourceId: string,
    position: ReaderAnchor,
    edition: string
  ): Promise<ReaderSaveResult>
}

export type OpenSource = (ref: PlaceRef, anchor: ReaderAnchor) => void
