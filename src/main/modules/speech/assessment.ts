import type { SpeakingResult, SpeakingWord, SpeechLanguage } from '../../../shared/contracts/speech'
import type { ProviderCredentials, SpeechHttpRequest } from './providers'
import { isRegion } from './providers'

// Azure pronunciation assessment (0089, following 0020/0024): the user's recording
// is compared with the target text. Only scores Azure actually returns are kept;
// a missing one stays null ("not provided"), never zero.

export const ASSESSMENT_ENGINE = 'azure-pronunciation-assessment/rest-short-audio/word'
// Short-audio requests accept up to about 30 seconds for assessment.
export const MAX_RECORDING_MS = 30_000
export const SAMPLE_RATE = 16_000

export function assessmentRequest(
  credentials: ProviderCredentials,
  language: SpeechLanguage,
  text: string,
  wav: Uint8Array
): SpeechHttpRequest {
  if (!credentials.region || !isRegion(credentials.region)) throw new Error('Invalid Azure region')
  const settings = {
    ReferenceText: text,
    GradingSystem: 'HundredMark',
    Granularity: 'Word',
    Dimension: 'Comprehensive',
    EnableMiscue: true
  }
  return {
    url:
      `https://${credentials.region}.stt.speech.microsoft.com/speech/recognition/conversation/` +
      `cognitiveservices/v1?language=${language}&format=detailed`,
    headers: {
      'Content-Type': `audio/wav; codecs=audio/pcm; samplerate=${SAMPLE_RATE}`,
      Accept: 'application/json',
      'Ocp-Apim-Subscription-Key': credentials.key,
      'Pronunciation-Assessment': Buffer.from(JSON.stringify(settings), 'utf8').toString('base64'),
      'User-Agent': 'LingoCraft'
    },
    body: wav
  }
}

const score = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value * 10) / 10
    : null
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const ERROR_TYPES = new Set(['None', 'Mispronunciation', 'Omission', 'Insertion'])

export type AssessmentOutcome =
  | { readonly kind: 'assessed'; readonly result: SpeakingResult }
  // Nothing recognisable was heard: ask for another recording, not a low score.
  | { readonly kind: 'no_speech' }
  | { readonly kind: 'invalid' }

// Reads Azure's detailed answer. Scores may sit on the best result directly or in
// its PronunciationAssessment object depending on the API version.
export function parseAssessment(body: Uint8Array): AssessmentOutcome {
  let parsed: Record<string, unknown>
  try {
    parsed = object(JSON.parse(new TextDecoder().decode(body)))
  } catch {
    return { kind: 'invalid' }
  }
  const status = parsed.RecognitionStatus
  if (status === 'NoMatch' || status === 'InitialSilenceTimeout' || status === 'BabbleTimeout')
    return { kind: 'no_speech' }
  if (status !== 'Success' || !Array.isArray(parsed.NBest) || !parsed.NBest.length)
    return { kind: 'invalid' }
  const best = object(parsed.NBest[0])
  const pa = { ...best, ...object(best.PronunciationAssessment) }
  const words: SpeakingWord[] = (Array.isArray(best.Words) ? best.Words : [])
    .slice(0, 200)
    .map((item) => {
      const word = object(item)
      const assessment = { ...word, ...object(word.PronunciationAssessment) }
      const errorType = String(assessment.ErrorType ?? 'None')
      return {
        word: typeof word.Word === 'string' ? word.Word.slice(0, 64) : '',
        accuracy: score(assessment.AccuracyScore),
        errorType: (ERROR_TYPES.has(errorType) ? errorType : 'None') as SpeakingWord['errorType']
      }
    })
    .filter((word) => word.word)
  const recognized =
    typeof best.Display === 'string'
      ? best.Display
      : typeof parsed.DisplayText === 'string'
        ? parsed.DisplayText
        : ''
  // Azure may answer "Success" for a recording with nothing in it: nothing
  // recognised, every word missed, all scores 0. That is "record again", not a
  // score of 0 (0019).
  const heard = recognized.replace(/[\s\p{P}\p{S}]+/gu, '')
  if (!heard || (words.length > 0 && words.every((word) => word.errorType === 'Omission')))
    return { kind: 'no_speech' }
  return {
    kind: 'assessed',
    result: {
      pronunciation: score(pa.PronScore),
      accuracy: score(pa.AccuracyScore),
      fluency: score(pa.FluencyScore),
      completeness: score(pa.CompletenessScore),
      recognized: recognized.slice(0, 1000),
      words
    }
  }
}

// A stored result is read back the same careful way (it may come from another computer).
export function parseStoredResult(value: unknown): SpeakingResult | null {
  const result = object(value)
  if (!Array.isArray(result.words) || typeof result.recognized !== 'string') return null
  return {
    pronunciation: score(result.pronunciation),
    accuracy: score(result.accuracy),
    fluency: score(result.fluency),
    completeness: score(result.completeness),
    recognized: result.recognized.slice(0, 1000),
    words: result.words.slice(0, 200).flatMap((item) => {
      const word = object(item)
      return typeof word.word === 'string' && word.word
        ? [
            {
              word: word.word.slice(0, 64),
              accuracy: score(word.accuracy),
              errorType: (ERROR_TYPES.has(String(word.errorType))
                ? word.errorType
                : 'None') as SpeakingWord['errorType']
            }
          ]
        : []
    })
  }
}

// A 16 kHz, 16-bit, mono PCM WAV of reasonable length, as the page records it.
export function wavDurationMs(wav: Uint8Array): number | null {
  if (wav.byteLength < 44 || wav.byteLength > 44 + (MAX_RECORDING_MS / 1000) * SAMPLE_RATE * 2)
    return null
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const text = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4))
  if (text(0) !== 'RIFF' || text(8) !== 'WAVE' || text(12) !== 'fmt ' || text(36) !== 'data')
    return null
  if (
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== SAMPLE_RATE ||
    view.getUint16(34, true) !== 16
  )
    return null
  const bytes = view.getUint32(40, true)
  if (bytes !== wav.byteLength - 44 || bytes % 2) return null
  return Math.round((bytes / 2 / SAMPLE_RATE) * 1000)
}
