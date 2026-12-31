import type {
  SpeechLanguage,
  SpeechProvider,
  SpeechVoiceOption
} from '../../../shared/contracts/speech'

// Voices offered on the settings page (0088). Google: Chirp 3 HD (0023);
// Azure: Neural voices. The user listens and picks; these are only defaults.

const chirp = (language: SpeechLanguage): SpeechVoiceOption[] =>
  (
    [
      ['Aoede', 'female'],
      ['Kore', 'female'],
      ['Leda', 'female'],
      ['Zephyr', 'female'],
      ['Charon', 'male'],
      ['Puck', 'male'],
      ['Fenrir', 'male'],
      ['Orus', 'male']
    ] as const
  ).map(([star, gender]) => ({ id: `${language}-Chirp3-HD-${star}`, name: star, gender }))

const neural = (
  language: SpeechLanguage,
  names: readonly (readonly [string, 'female' | 'male'])[]
): SpeechVoiceOption[] =>
  names.map(([name, gender]) => ({ id: `${language}-${name}Neural`, name, gender }))

export const VOICES: Readonly<
  Record<SpeechProvider, Readonly<Record<SpeechLanguage, readonly SpeechVoiceOption[]>>>
> = {
  google: { 'ja-JP': chirp('ja-JP'), 'en-US': chirp('en-US') },
  azure: {
    'ja-JP': neural('ja-JP', [
      ['Nanami', 'female'],
      ['Aoi', 'female'],
      ['Mayu', 'female'],
      ['Shiori', 'female'],
      ['Keita', 'male'],
      ['Daichi', 'male'],
      ['Naoki', 'male']
    ]),
    'en-US': neural('en-US', [
      ['Ava', 'female'],
      ['Emma', 'female'],
      ['Jenny', 'female'],
      ['Andrew', 'male'],
      ['Brian', 'male'],
      ['Guy', 'male']
    ])
  }
}

export const defaultVoice = (provider: SpeechProvider, language: SpeechLanguage): string =>
  VOICES[provider][language][0].id

export const isVoice = (provider: SpeechProvider, language: SpeechLanguage, voice: unknown) =>
  typeof voice === 'string' && VOICES[provider][language].some((option) => option.id === voice)
