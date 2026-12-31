import type { SpeakingAttempt } from './speech'
export const speechSpaceChannels = {
  list: 'speech-space:list',
  keep: 'speech-space:keep',
  remove: 'speech-space:remove'
} as const
export type RecordingFile = Pick<
  SpeakingAttempt,
  'id' | 'text' | 'createdAt' | 'status' | 'recordingState' | 'keep' | 'keepChange'
> & { digest: string; bytes: number | null; waiting: boolean }
export type AudioTotal = { count: number; bytes: number } | null
export type AudioSpace = {
  files: RecordingFile[]
  next: string | null
  recordings: AudioTotal
  kept: AudioTotal
  audio: AudioTotal
  waiting: AudioTotal
}
type Result =
  | { ok: true }
  | {
      ok: false
      code:
        | 'pending'
        | 'waiting'
        | 'kept'
        | 'changed'
        | 'record_newer'
        | 'failed'
        | 'not_found'
        | 'no_recording'
    }
export interface SpeechSpaceApi {
  list(after?: string): Promise<{ ok: true; value: AudioSpace } | { ok: false; code: 'failed' }>
  keep(id: string, kept: boolean, change: string | null): Promise<Result>
  remove(id: string, confirmation: { digest: string; change: string | null }): Promise<Result>
}
