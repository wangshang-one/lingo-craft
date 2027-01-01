import { createHash } from 'node:crypto'
import {
  createSpeechService,
  isKey,
  isLanguage,
  isProvider,
  isRegion,
  isVoice,
  VOICES,
  type SpeechFetchResult,
  type SpeechHttpRequest
} from '../modules/speech'
import {
  SPEECH_PROVIDERS,
  type SpeechApi,
  type SpeechProvider,
  type SpeechProviderStatus
} from '../../shared/contracts/speech'
import { ASSET_SCHEME } from '../../shared/contracts/reader'
import { createAudio } from './audio'
import { createSpeechSpace } from './space-service'
import type { SpeechStore } from './store'
import type { DatabaseClient } from '../database'
import { createSpeakingHost } from './speaking'

// Host side of read-aloud (0088): joins the speech service to the files on this
// computer and serves checked audio at lingo-asset://speech/<digest>.mp3.
// Plain Node, so it can be tested without Electron.

export const SPEECH_HOST = 'speech'
const TIME_LIMIT = 20_000

export type SpeechSend = (request: SpeechHttpRequest, signal: AbortSignal) => Promise<Response>

export function createSpeechHost(deps: {
  speech?: string
  former?: () => Promise<import('../folder/places').FormerPlaces>
  root?: () => Promise<string | null>
  mayWrite?: () => Promise<string | null>
  requestPass?: () => void
  isClosing?: () => boolean
  saved?: (id: string) => void
  store: SpeechStore
  fetch: SpeechSend
  // Tests shorten the pause before a retry.
  wait?: (ms: number) => Promise<void>
  // 0089: speaking practice keeps its attempts in the library database.
  database?: Promise<DatabaseClient | null>
  // 0089: lets the next microphone request through (see microphone.ts).
  armMicrophone?: () => void
}) {
  const { store } = deps
  const context = {
    ...deps,
    database: deps.database ?? Promise.resolve(null),
    speech: (db: DatabaseClient) => deps.speech ?? store.recordings.directory(db.status.libraryId)
  }
  const audio = createAudio(context)
  const { space, view } = createSpeechSpace(context)
  const service = createSpeechService({
    credentials: store.credentials,
    voice: store.voice,
    cache: {
      has: audio.has,
      put: audio.put,
      url: (digest) => `${ASSET_SCHEME}://${SPEECH_HOST}/${digest}.mp3`
    },
    async send(request): Promise<SpeechFetchResult> {
      const response = await deps.fetch(request, AbortSignal.timeout(TIME_LIMIT))
      return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) }
    },
    digest: (text) => createHash('sha256').update(text).digest('hex'),
    ...(deps.wait ? { wait: deps.wait } : {})
  })

  const speaking = createSpeakingHost({
    view,
    read: audio.recording,
    store,
    speech: context.speech,
    isClosing: deps.isClosing,
    saved: deps.saved,
    database: deps.database ?? Promise.resolve(null),
    async send(request) {
      const response = await deps.fetch(request, AbortSignal.timeout(TIME_LIMIT))
      return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) }
    }
  })

  const api: SpeechApi = {
    async status() {
      try {
        const providers = Object.fromEntries(
          await Promise.all(
            SPEECH_PROVIDERS.map(
              async (provider): Promise<[SpeechProvider, SpeechProviderStatus]> => {
                const { configured, region } = await store.configured(provider)
                return [
                  provider,
                  {
                    configured,
                    region,
                    voices: await store.voices(provider),
                    voiceOptions: VOICES[provider]
                  }
                ]
              }
            )
          )
        ) as Record<SpeechProvider, SpeechProviderStatus>
        return {
          ok: true,
          encryption: await store.encryption(),
          providers
        }
      } catch (error) {
        console.error('Speech status failed', error)
        return { ok: false, code: 'failed' }
      }
    },
    async saveCredentials(provider, credentials) {
      const key = typeof credentials?.key === 'string' ? credentials.key.trim() : null
      const region =
        provider === 'azure' && typeof credentials?.region === 'string'
          ? credentials.region.trim().toLowerCase().replace(/\s+/g, '')
          : null
      if (!isProvider(provider) || !isKey(key) || (provider === 'azure' && !isRegion(region)))
        return { ok: false, code: 'invalid_request' }
      if (!(await store.encryption())) return { ok: false, code: 'encryption_unavailable' }
      try {
        await store.saveCredentials(provider, key, region)
        return { ok: true }
      } catch {
        // Never log the error itself: it could contain the key.
        console.error('Saving speech credentials failed')
        return { ok: false, code: 'failed' }
      }
    },
    async clearCredentials(provider) {
      if (!isProvider(provider)) return { ok: false, code: 'invalid_request' }
      try {
        await store.clearCredentials(provider)
        return { ok: true }
      } catch {
        return { ok: false, code: 'failed' }
      }
    },
    async setVoice(provider, language, voice) {
      if (!isProvider(provider) || !isLanguage(language) || !isVoice(provider, language, voice))
        return { ok: false, code: 'invalid_request' }
      try {
        await store.setVoice(provider, language, voice)
        return { ok: true }
      } catch {
        return { ok: false, code: 'failed' }
      }
    },
    async test(provider, language) {
      if (!isProvider(provider) || !isLanguage(language))
        return { ok: false, code: 'invalid_request', provider: null }
      if (!(await context.database)) return { ok: false, code: 'failed', provider }
      return service.test(provider, language).catch(() => failed(provider))
    },
    async speak(request) {
      if (!(await context.database))
        return { ok: false, code: 'failed', provider: request?.provider ?? null }
      return service.speak(request).catch(() => failed(request?.provider ?? null))
    },
    async armMicrophone() {
      deps.armMicrophone?.()
    },
    assess: (request) => speaking.assess(request),
    retryAssessment: (attemptId) => speaking.retryAssessment(attemptId),
    attempts: (text, language) => speaking.attempts(text, language)
  }
  const failed = (provider: SpeechProvider | null) => {
    console.error('Speech request failed')
    return { ok: false as const, code: 'failed' as const, provider }
  }

  return {
    settle: speaking.settle,
    pause: speaking.pause,
    resume: speaking.resume,
    api,
    space,
    serve: audio.serve
  }
}
