import { saveAudio } from './audio'
import { object, readJson, writeAtomic } from '../json-file'
import path from 'node:path'
import { isKey, isRegion, type ProviderCredentials } from '../modules/speech'
import type { SpeechProvider } from '../../shared/contracts/speech'

// Speech files on this computer (0088), all under <userData>/speech:
// - credentials.json: keys encrypted by the operating system (Electron safeStorage,
//   DPAPI on Windows). Never synced, never sent to the page, never stored in plain text.

export interface Cipher {
  available(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
}

export function createSpeechStore(directory: string, cipher: Cipher, now = () => new Date()) {
  const credentialsFile = path.join(directory, 'credentials.json')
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
      })
  }
}

export type SpeechStore = ReturnType<typeof createSpeechStore>
