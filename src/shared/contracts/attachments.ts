import type { NoteAssetReference } from './notes'
export interface ImageAsset {
  readonly assetId: string
  readonly revision: string
  readonly mime: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly size: number
  readonly width: number
  readonly height: number
  readonly name: string
}
export type ImageResult =
  | {
      readonly ok: true
      readonly requestId: string
      readonly asset: ImageAsset
      readonly reference: NoteAssetReference
      readonly url: string
    }
  | { readonly ok: false; readonly code: 'invalid_image' | 'too_large' | 'cancelled' | 'failed' }
export interface AttachmentsApi {
  prepare(requestId: string, bytes?: Uint8Array): Promise<ImageResult>
  adopt(requestId: string): Promise<ImageResult>
  cancel(requestId: string): Promise<void>
}
export const attachmentChannels = {
  prepare: 'attachments:prepare',
  adopt: 'attachments:adopt',
  cancel: 'attachments:cancel'
} as const
