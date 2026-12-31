import {
  SPEECH_LANGUAGES,
  SPEECH_MAX_TEXT,
  SPEECH_PROVIDERS,
  type SpeakRequest,
  type SpeakResult,
  type SpeechErrorCode,
  type SpeechLanguage,
  type SpeechProvider
} from '../../../shared/contracts/speech'
import {
  audioFrom,
  buildRequest,
  failureFor,
  MODEL,
  type ProviderCredentials,
  type ProviderFailure,
  type SpeechHttpRequest
} from './providers'

// Read-aloud (0088, following 0018/0019/0023). Audio made once is kept in the
// folder and replayed without a new call; the same request made twice at once
// is sent only once; temporary trouble is retried once; when no service is named,
// Google is tried first and Azure takes over if Google is missing or fails.

export interface SpeechFetchResult {
  readonly status: number
  readonly body: Uint8Array
}

export interface SpeechServiceDeps {
  credentials(provider: SpeechProvider): Promise<ProviderCredentials | null>
  voice(provider: SpeechProvider, language: SpeechLanguage): Promise<string>
  cache: {
    has(digest: string): Promise<boolean | 'unreadable'>
    put(digest: string, audio: Uint8Array): Promise<void>
    url(digest: string): string
  }
  // Throws when the network fails or the time limit passes.
  send(request: SpeechHttpRequest): Promise<SpeechFetchResult>
  // SHA-256 as 64 lowercase hex characters.
  digest(text: string): string
  wait?(ms: number): Promise<void>
}

export const SAMPLE: Readonly<Record<SpeechLanguage, string>> = {
  'ja-JP': 'こんにちは。音声のテストです。',
  'en-US': 'Hello. This is a voice test.'
}

// The text that is sent: trimmed, no control characters, not too long.
export function speechText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return text && [...text].length <= SPEECH_MAX_TEXT ? text : null
}

export const isLanguage = (value: unknown): value is SpeechLanguage =>
  SPEECH_LANGUAGES.includes(value as SpeechLanguage)
export const isProvider = (value: unknown): value is SpeechProvider =>
  SPEECH_PROVIDERS.includes(value as SpeechProvider)

type Attempt =
  | { readonly ok: true; readonly url: string; readonly voice: string; readonly cached: boolean }
  | { readonly ok: false; readonly code: SpeechErrorCode }

export function createSpeechService(deps: SpeechServiceDeps) {
  const wait = deps.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const running = new Map<string, Promise<Attempt>>()

  async function call(
    provider: SpeechProvider,
    credentials: ProviderCredentials,
    language: SpeechLanguage,
    voice: string,
    text: string
  ): Promise<{ ok: true; audio: Uint8Array } | { ok: false; failure: ProviderFailure }> {
    let failure: ProviderFailure = { code: 'failed', retry: false }
    for (let round = 0; round < 2; round++) {
      if (round) await wait(800)
      let answer: SpeechFetchResult
      try {
        answer = await deps.send(buildRequest(provider, credentials, language, voice, text))
      } catch {
        failure = { code: 'network', retry: true }
        continue
      }
      if (answer.status >= 200 && answer.status < 300) {
        const audio = audioFrom(provider, answer.body)
        if (audio) return { ok: true, audio }
        return { ok: false, failure: { code: 'failed', retry: false } }
      }
      failure = failureFor(
        provider,
        answer.status,
        new TextDecoder().decode(answer.body.slice(0, 4096))
      )
      if (!failure.retry) break
    }
    return { ok: false, failure }
  }

  async function attempt(
    provider: SpeechProvider,
    language: SpeechLanguage,
    text: string,
    fresh: boolean
  ): Promise<Attempt> {
    const voice = await deps.voice(provider, language)
    const digest = deps.digest(
      JSON.stringify(['tts/1', provider, MODEL[provider], voice, language, text])
    )
    const key = `${fresh ? 'fresh' : 'play'}:${digest}`
    const pending = running.get(key)
    // Joining one already running sends nothing more.
    if (pending) return pending
    const work = (async (): Promise<Attempt> => {
      if (!fresh) {
        const found = await deps.cache.has(digest)
        if (found === 'unreadable') return { ok: false, code: 'audio_unreadable' }
        if (found) return { ok: true, url: deps.cache.url(digest), voice, cached: true }
      }
      const credentials = await deps.credentials(provider)
      if (!credentials) return { ok: false, code: 'not_configured' }
      const result = await call(provider, credentials, language, voice, text)
      if (!result.ok) return { ok: false, code: result.failure.code }
      await deps.cache.put(digest, result.audio)
      return { ok: true, url: deps.cache.url(digest), voice, cached: false }
    })().finally(() => running.delete(key))
    running.set(key, work)
    return work
  }

  async function speak(request: SpeakRequest, fresh = false): Promise<SpeakResult> {
    const text = speechText(request.text)
    if (
      !text ||
      !isLanguage(request.language) ||
      (request.provider && !isProvider(request.provider))
    )
      return { ok: false, code: 'invalid_request', provider: null }
    const order: SpeechProvider[] = request.provider ? [request.provider] : ['google', 'azure']
    let first: { provider: SpeechProvider; code: SpeechErrorCode } | null = null
    for (const provider of order) {
      const result = await attempt(provider, request.language, text, fresh)
      if (result.ok)
        return {
          ok: true,
          url: result.url,
          provider,
          voice: result.voice,
          cached: result.cached,
          fallbackFrom: first && first.code !== 'not_configured' ? first.provider : null
        }
      if (result.code === 'audio_unreadable') {
        if (first && first.code !== 'not_configured') return { ok: false, ...first }
        return { ok: false, code: result.code, provider }
      }
      if (!first || (first.code === 'not_configured' && result.code !== 'not_configured'))
        first = { provider, code: result.code }
    }
    return { ok: false, code: first?.code ?? 'not_configured', provider: first?.provider ?? null }
  }

  return {
    speak: (request: SpeakRequest) => speak(request, request.again === true),
    // Always calls the service, so a newly entered key is really checked.
    test: (provider: SpeechProvider, language: SpeechLanguage) =>
      speak({ text: SAMPLE[language], language, provider }, true)
  }
}

export type SpeechService = ReturnType<typeof createSpeechService>
