import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  SPEAKING_MAX_BYTES,
  SPEECH_MAX_TEXT,
  type AssessRequest,
  speechChannels,
  type SpeechApi,
  type SpeechCredentials,
  type SpeechLanguage,
  type SpeechProvider
} from '../../shared/contracts/speech'

// Thin bridge (0088): checks the sender and the rough shape; the host checks
// every field again. Keys only travel from the page to here, never back.
export function registerSpeechIpc(
  getWindow: () => BrowserWindow | null,
  api: SpeechApi
): () => void {
  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow()
    return (
      !!window &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    )
  }
  const short = (value: unknown, limit = 64): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= limit
  const invalid = { ok: false, code: 'invalid_request' } as const
  ipcMain.handle(speechChannels.status, (event) =>
    trusted(event) ? api.status() : { ok: false, code: 'failed' }
  )
  ipcMain.handle(speechChannels.saveCredentials, (event, provider: unknown, value: unknown) => {
    const credentials = value as Partial<SpeechCredentials> | null
    return trusted(event) &&
      short(provider) &&
      credentials &&
      typeof credentials === 'object' &&
      short(credentials.key, 512) &&
      (credentials.region === undefined || short(credentials.region))
      ? api.saveCredentials(provider as SpeechProvider, {
          key: credentials.key,
          ...(credentials.region === undefined ? {} : { region: credentials.region })
        })
      : invalid
  })
  ipcMain.handle(speechChannels.clearCredentials, (event, provider: unknown) =>
    trusted(event) && short(provider) ? api.clearCredentials(provider as SpeechProvider) : invalid
  )
  ipcMain.handle(
    speechChannels.setVoice,
    (event, provider: unknown, language: unknown, voice: unknown) =>
      trusted(event) && short(provider) && short(language) && short(voice, 128)
        ? api.setVoice(provider as SpeechProvider, language as SpeechLanguage, voice)
        : invalid
  )
  ipcMain.handle(speechChannels.test, (event, provider: unknown, language: unknown) =>
    trusted(event) && short(provider) && short(language)
      ? api.test(provider as SpeechProvider, language as SpeechLanguage)
      : { ...invalid, provider: null }
  )
  ipcMain.handle(speechChannels.speak, (event, request: unknown) => {
    const value = request as {
      text?: unknown
      language?: unknown
      provider?: unknown
      again?: unknown
    } | null
    return trusted(event) &&
      value &&
      typeof value === 'object' &&
      short(value.text, SPEECH_MAX_TEXT * 4) &&
      short(value.language) &&
      (value.again === undefined || value.again === true) &&
      (value.provider === undefined || short(value.provider))
      ? api.speak({
          text: value.text,
          language: value.language as SpeechLanguage,
          ...(value.again === true ? { again: true } : {}),
          ...(value.provider === undefined ? {} : { provider: value.provider as SpeechProvider })
        })
      : { ...invalid, provider: null }
  })
  ipcMain.handle(speechChannels.armMicrophone, (event) =>
    trusted(event) ? api.armMicrophone() : undefined
  )
  ipcMain.handle(speechChannels.assess, (event, request: unknown) => {
    const value = request as Partial<AssessRequest> | null
    return trusted(event) &&
      value &&
      typeof value === 'object' &&
      short(value.requestId) &&
      short(value.text, SPEECH_MAX_TEXT * 4) &&
      short(value.language) &&
      value.audio instanceof Uint8Array &&
      value.audio.byteLength <= SPEAKING_MAX_BYTES
      ? api.assess({
          requestId: value.requestId,
          text: value.text,
          language: value.language as SpeechLanguage,
          audio: value.audio,
          ...(value.source === undefined ? {} : { source: value.source })
        })
      : invalid
  })
  ipcMain.handle(speechChannels.retryAssessment, (event, attemptId: unknown) =>
    trusted(event) && short(attemptId) ? api.retryAssessment(attemptId) : invalid
  )
  ipcMain.handle(speechChannels.attempts, (event, text: unknown, language: unknown) =>
    trusted(event) && short(text, SPEECH_MAX_TEXT * 4) && short(language)
      ? api.attempts(text, language as SpeechLanguage)
      : invalid
  )
  return () => {
    for (const channel of Object.values(speechChannels)) ipcMain.removeHandler(channel)
  }
}
