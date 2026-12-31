// Read-aloud with cloud voices (0088, speech part 1). Keys are typed into the
// settings page once; they stay encrypted on this computer and never come back
// to the page. The folder holds previously generated audio for replay.

export const speechChannels = {
  status: 'speech:status',
  saveCredentials: 'speech:save-credentials',
  clearCredentials: 'speech:clear-credentials',
  setVoice: 'speech:set-voice',
  test: 'speech:test',
  speak: 'speech:speak',
  armMicrophone: 'speech:arm-microphone',
  saved: 'speech:saved',
  assess: 'speech:assess',
  retryAssessment: 'speech:retry-assessment',
  attempts: 'speech:attempts'
} as const

export type SpeechProvider = 'google' | 'azure'
export type SpeechLanguage = 'ja-JP' | 'en-US'

export const SPEECH_PROVIDERS: readonly SpeechProvider[] = ['google', 'azure']
export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = ['ja-JP', 'en-US']
// Words and sentences; longer passages are split later (0018).
export const SPEECH_MAX_TEXT = 500

export interface SpeechVoiceOption {
  readonly id: string
  // Shown as is; the gender hint is translated by the page.
  readonly name: string
  readonly gender: 'female' | 'male'
}

export interface SpeechProviderStatus {
  readonly configured: boolean
  // Azure only: the region the key belongs to (not secret).
  readonly region: string | null
  // The chosen voice for each language.
  readonly voices: Readonly<Record<SpeechLanguage, string>>
  readonly voiceOptions: Readonly<Record<SpeechLanguage, readonly SpeechVoiceOption[]>>
}

export type SpeechStatusResult =
  | {
      readonly ok: true
      // False when the system cannot encrypt; keys are then not saved at all.
      readonly encryption: boolean
      readonly providers: Readonly<Record<SpeechProvider, SpeechProviderStatus>>
      // Usage is reported by the local usage page (0107).
    }
  | { readonly ok: false; readonly code: 'failed' }

export interface SpeechCredentials {
  readonly key: string
  // Azure only.
  readonly region?: string
}

export type SpeechErrorCode =
  | 'audio_damaged'
  | 'audio_unreadable'
  | 'invalid_request'
  | 'encryption_unavailable'
  | 'not_configured'
  // The key was refused, or the API is not enabled for it.
  | 'unauthorized'
  // Too many requests or the free amount is used up.
  | 'rate_limited'
  | 'network'
  | 'service_unavailable'
  | 'failed'

export type SpeechSaveResult =
  { readonly ok: true } | { readonly ok: false; readonly code: SpeechErrorCode }

export interface SpeakRequest {
  readonly again?: true
  readonly text: string
  readonly language: SpeechLanguage
  // Omitted: Google first, Azure if Google is not set up or fails (0023).
  readonly provider?: SpeechProvider
}

export type SpeakResult =
  | {
      readonly ok: true
      // lingo-asset://speech/<digest>.mp3
      readonly url: string
      // Which service made the audio, and with which voice.
      readonly provider: SpeechProvider
      readonly voice: string
      // True when the audio was already on this computer (no new call).
      readonly cached: boolean
      // Set when the preferred service failed and the other one was used.
      readonly fallbackFrom: SpeechProvider | null
    }
  | { readonly ok: false; readonly code: SpeechErrorCode; readonly provider: SpeechProvider | null }

// Speaking practice (0089): the user records themselves reading a target text
// and Azure compares the two. The recording and result travel separately.
export const SPEAKING_MAX_SECONDS = 30
// 16 kHz, 16-bit, mono PCM: 30 seconds plus the 44-byte header.
export const SPEAKING_MAX_BYTES = 44 + SPEAKING_MAX_SECONDS * 16_000 * 2

export interface SpeakingWord {
  readonly word: string
  readonly accuracy: number | null
  readonly errorType: 'None' | 'Mispronunciation' | 'Omission' | 'Insertion'
}

// 0–100 as Azure reports them; null when Azure did not provide that score.
export interface SpeakingResult {
  readonly pronunciation: number | null
  readonly accuracy: number | null
  readonly fluency: number | null
  readonly completeness: number | null
  readonly recognized: string
  readonly words: readonly SpeakingWord[]
}

export type SpeakingStatus =
  // Recorded, not assessed yet (offline, failed, or still running).
  | 'pending'
  | 'assessed'
  // Azure heard nothing it could use: record again; not a score.
  | 'no_speech'

export interface SpeechSource {
  readonly resourceId: string
  readonly assetId: string
  readonly assetSize: number
  readonly anchor: Extract<import('./reader').ReaderAnchor, { kind: 'pdf-text' }>
  readonly name?: string
}

export interface SpeakingAttempt {
  readonly id: string
  readonly text: string
  readonly language: SpeechLanguage
  readonly status: SpeakingStatus
  readonly result: SpeakingResult | null
  // Why the last assessment did not finish, if it did not.
  readonly error: SpeechErrorCode | null
  readonly durationMs: number
  readonly createdAt: string
  // lingo-asset://speech/recordings/<id>.wav, or null if not on this computer.
  readonly recording: string | null
  readonly recordingState: 'available' | 'deleted' | 'expired' | 'missing'
  readonly keep: 'no' | 'copying' | 'yes'
  readonly keepChange: string | null
  readonly source?: SpeechSource
}

export interface AssessRequest {
  // Chosen by the page once per recording; sending it again changes nothing.
  readonly requestId: string
  readonly text: string
  readonly language: SpeechLanguage
  // The WAV the page recorded.
  readonly audio: Uint8Array
  readonly source?: SpeechSource
}

export type AssessResult =
  | { readonly ok: true; readonly attempt: SpeakingAttempt }
  | {
      readonly ok: false
      readonly code: SpeechErrorCode | 'record_newer' | 'database_unavailable' | 'not_found'
    }

export type AttemptsResult =
  | { readonly ok: true; readonly attempts: readonly SpeakingAttempt[] }
  | { readonly ok: false; readonly code: 'database_unavailable' | 'invalid_request' | 'failed' }

export interface SpeechApi {
  status(): Promise<SpeechStatusResult>
  saveCredentials(
    provider: SpeechProvider,
    credentials: SpeechCredentials
  ): Promise<SpeechSaveResult>
  clearCredentials(provider: SpeechProvider): Promise<SpeechSaveResult>
  setVoice(
    provider: SpeechProvider,
    language: SpeechLanguage,
    voice: string
  ): Promise<SpeechSaveResult>
  // Reads a short sample with the chosen voice; the result can be played.
  test(provider: SpeechProvider, language: SpeechLanguage): Promise<SpeakResult>
  speak(request: SpeakRequest): Promise<SpeakResult>
  // Lets the next microphone request from this page through (within 10 seconds).
  armMicrophone(): Promise<void>
  // Keeps the recording, then asks Azure. A failed assessment can be retried.
  onSaved?(listener: (requestId: string) => void): () => void
  assess(request: AssessRequest): Promise<AssessResult>
  retryAssessment(attemptId: string): Promise<AssessResult>
  // Latest attempts for one target text, newest first.
  attempts(text: string, language: SpeechLanguage): Promise<AttemptsResult>
}
