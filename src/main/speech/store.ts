import { saveAudio } from './audio'
import { object, readJson, writeAtomic } from '../json-file'
import path from 'node:path'
import { defaultVoice, isKey, isRegion, isVoice, type ProviderCredentials } from '../modules/speech'
import {
  SPEECH_LANGUAGES,
  type SpeechLanguage,
  type SpeechProvider
} from '../../shared/contracts/speech'

// Speech files on this computer (0088), all under <userData>/speech:
// - credentials.json: keys encrypted by the operating system (Electron safeStorage,
//   DPAPI on Windows). Never synced, never sent to the page, never stored in plain text.
// - settings.json: the chosen voices (not secret).

export interface Cipher {
  available(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
}

export function createSpeechStore(directory: string, cipher: Cipher, now = () => new Date()) {
  const credentialsFile = path.join(directory, 'credentials.json')
  const settingsFile = path.join(directory, 'settings.json')
  // Changes to one file happen one after another.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }

  async function credentials(provider: SpeechProvider): Promise<ProviderCredentials | null> {
    const entry = object((await readJson(credentialsFile))[provider])
    if (typeof entry.key !== 'string' || !(await cipher.available())) return null
    try {
      const key = await cipher.decrypt(Buffer.from(entry.key, 'base64'))
      const region = provider === 'azure' && isRegion(entry.region) ? entry.region : null
      if (!isKey(key) || (provider === 'azure' && !region)) return null
      return { key, region }
    } catch {
      // Encrypted under another Windows user or computer: treated as not set up.
      return null
    }
  }

  return {
    recordings: {
      write: saveAudio,
      directory: (library: string) => path.join(path.dirname(directory), 'data', 'speech', library)
    },
    credentials,
    encryption: () => cipher.available(),
    async configured(provider: SpeechProvider) {
      const found = await credentials(provider)
      return { configured: !!found, region: found?.region ?? null }
    },
    saveCredentials: (provider: SpeechProvider, key: string, region: string | null) =>
      serial(async () => {
        if (!(await cipher.available())) throw new Error('Encryption unavailable')
        const all = await readJson(credentialsFile)
        all[provider] = {
          key: (await cipher.encrypt(key)).toString('base64'),
          ...(provider === 'azure' ? { region } : {}),
          savedAt: now().toISOString()
        }
        await writeAtomic(credentialsFile, JSON.stringify(all))
      }),
    clearCredentials: (provider: SpeechProvider) =>
      serial(async () => {
        const all = await readJson(credentialsFile)
        delete all[provider]
        await writeAtomic(credentialsFile, JSON.stringify(all))
      }),
    async voice(provider: SpeechProvider, language: SpeechLanguage): Promise<string> {
      const chosen = object(object((await readJson(settingsFile)).voices)[provider])[language]
      return isVoice(provider, language, chosen)
        ? (chosen as string)
        : defaultVoice(provider, language)
    },
    async voices(provider: SpeechProvider): Promise<Record<SpeechLanguage, string>> {
      const chosen = object(object((await readJson(settingsFile)).voices)[provider])
      return Object.fromEntries(
        SPEECH_LANGUAGES.map((language) => [
          language,
          isVoice(provider, language, chosen[language])
            ? chosen[language]
            : defaultVoice(provider, language)
        ])
      ) as Record<SpeechLanguage, string>
    },
    setVoice: (provider: SpeechProvider, language: SpeechLanguage, voice: string) =>
      serial(async () => {
        const settings = await readJson(settingsFile)
        const voices = object(settings.voices)
        voices[provider] = { ...object(voices[provider]), [language]: voice }
        await writeAtomic(settingsFile, JSON.stringify({ ...settings, voices }))
      })
  }
}

export type SpeechStore = ReturnType<typeof createSpeechStore>
