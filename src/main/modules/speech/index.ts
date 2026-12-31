export { createSpeechService, isLanguage, isProvider, SAMPLE, speechText } from './service'
export type { SpeechFetchResult, SpeechService, SpeechServiceDeps } from './service'
export { isKey, isRegion, MODEL } from './providers'
export type { ProviderCredentials, SpeechHttpRequest } from './providers'
export {
  ASSESSMENT_ENGINE,
  assessmentRequest,
  MAX_RECORDING_MS,
  parseAssessment,
  parseStoredResult,
  wavDurationMs
} from './assessment'
export type { AssessmentOutcome } from './assessment'
export { failureFor } from './providers'
export { defaultVoice, isVoice, VOICES } from './voices'
