import type { ReviewKind } from './review'
import type { SpeechLanguage, SpeechProvider } from './speech'

export const settingsChannels = {
  all: 'settings:all',
  set: 'settings:set',
  changed: 'settings:changed'
} as const

export type VoiceSettingKey = `speech.voice.${SpeechProvider}.${SpeechLanguage}`
export type LibrarySettings = Readonly<
  Partial<
    {
      'reading.language': SpeechLanguage
      'review.kind': ReviewKind
    } & Record<VoiceSettingKey, string>
  >
>
export type SettingKey = keyof LibrarySettings

export type SetSettingResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'invalid_request' | 'no_library' | 'failed'
    }

export interface SettingsApi {
  // Unchosen and unsupported values are omitted. Callers supply their own defaults.
  all(): Promise<LibrarySettings>
  set<K extends SettingKey>(
    key: K,
    value: NonNullable<LibrarySettings[K]>
  ): Promise<SetSettingResult>
  // Invalidate the snapshot after a change, including one received from the folder.
  onChanged(listener: () => void): () => void
}
