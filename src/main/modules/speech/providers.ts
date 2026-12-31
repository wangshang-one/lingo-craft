import type {
  SpeechErrorCode,
  SpeechLanguage,
  SpeechProvider
} from '../../../shared/contracts/speech'

// How each service is called (0088). Only builds requests and reads answers; the
// host passes the actual fetch. Keys travel in headers, never in the address, so
// they do not end up in logs.

export interface SpeechHttpRequest {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | Uint8Array
}

export interface ProviderCredentials {
  readonly key: string
  readonly region: string | null
}

// Part of the cache key: a different model must not reuse old audio.
export const MODEL: Readonly<Record<SpeechProvider, string>> = {
  google: 'texttospeech-v1/chirp3-hd/mp3',
  azure: 'cognitiveservices-v1/neural/audio-24khz-48kbitrate-mono-mp3'
}

export function googleRequest(
  credentials: ProviderCredentials,
  language: SpeechLanguage,
  voice: string,
  text: string
): SpeechHttpRequest {
  return {
    url: 'https://texttospeech.googleapis.com/v1/text:synthesize',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Goog-Api-Key': credentials.key
    },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: language, name: voice },
      audioConfig: { audioEncoding: 'MP3' }
    })
  }
}

const escapeXml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!
  )

export function azureRequest(
  credentials: ProviderCredentials,
  language: SpeechLanguage,
  voice: string,
  text: string
): SpeechHttpRequest {
  if (!credentials.region || !isRegion(credentials.region)) throw new Error('Invalid Azure region')
  return {
    url: `https://${credentials.region}.tts.speech.microsoft.com/cognitiveservices/v1`,
    headers: {
      'Content-Type': 'application/ssml+xml',
      'Ocp-Apim-Subscription-Key': credentials.key,
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'LingoCraft'
    },
    body:
      `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${language}">` +
      `<voice name="${escapeXml(voice)}">${escapeXml(text)}</voice></speak>`
  }
}

export const buildRequest = (
  provider: SpeechProvider,
  credentials: ProviderCredentials,
  language: SpeechLanguage,
  voice: string,
  text: string
): SpeechHttpRequest =>
  (provider === 'google' ? googleRequest : azureRequest)(credentials, language, voice, text)

export interface ProviderFailure {
  readonly code: SpeechErrorCode
  // Worth one more try (temporary trouble), as 0019 allows.
  readonly retry: boolean
}

// Maps an unsuccessful answer to a reason the page can explain.
export function failureFor(
  provider: SpeechProvider,
  status: number,
  body: string
): ProviderFailure {
  if (status === 429) return { code: 'rate_limited', retry: false }
  if (status === 401) return { code: 'unauthorized', retry: false }
  if (status === 403)
    return /quota|volume/i.test(body) && provider === 'azure'
      ? { code: 'rate_limited', retry: false }
      : { code: 'unauthorized', retry: false }
  // Google answers 400 for a key it does not know.
  if (status === 400)
    return provider === 'google' && /API_KEY_INVALID|API key not valid/i.test(body)
      ? { code: 'unauthorized', retry: false }
      : { code: 'invalid_request', retry: false }
  if (status >= 500) return { code: 'service_unavailable', retry: true }
  return { code: 'failed', retry: false }
}

const MAX_AUDIO = 20 * 1024 * 1024

// Reads the audio out of a successful answer.
export function audioFrom(provider: SpeechProvider, body: Uint8Array): Uint8Array | null {
  if (provider === 'azure') return body.byteLength > 0 && body.byteLength <= MAX_AUDIO ? body : null
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body))
    const content =
      parsed && typeof parsed === 'object' && 'audioContent' in parsed
        ? parsed.audioContent
        : undefined
    if (typeof content !== 'string' || !content) return null
    const audio = new Uint8Array(Buffer.from(content, 'base64'))
    return audio.byteLength > 0 && audio.byteLength <= MAX_AUDIO ? audio : null
  } catch {
    return null
  }
}

export const isRegion = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]{2,40}$/.test(value)

// Keys are printable ASCII without spaces; anything else is a pasting mistake.
export const isKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]{10,256}$/.test(value)
