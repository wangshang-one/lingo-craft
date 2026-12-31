import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import type { AiProvider } from '../../../shared/contracts/ai'
import type { UiLocale } from '../../../shared/contracts/preferences'
import {
  isLanguagePreference,
  languageStorageKey,
  resolveSystemLocale,
  translate,
  type LanguagePreference
} from './locale'
import type { MessageKey } from './messages'

interface I18nState {
  locale: UiLocale
  systemLocale: UiLocale
  preference: LanguagePreference
  persistent: boolean
  setPreference(preference: LanguagePreference): void
  t(key: MessageKey, values?: Record<string, string | number>): string
}

const I18nContext = createContext<I18nState | null>(null)

export function I18nProvider({
  children,
  systemLanguages
}: {
  children: ReactNode
  systemLanguages: string[]
}): React.JSX.Element {
  const [preference, setValue] = useState<LanguagePreference>(() => {
    try {
      const saved = localStorage.getItem(languageStorageKey)
      return isLanguagePreference(saved) ? saved : 'system'
    } catch {
      return 'system'
    }
  })
  const [persistent, setPersistent] = useState(true)
  const systemLocale = resolveSystemLocale(systemLanguages)
  const locale = preference === 'system' ? systemLocale : preference
  const t = useCallback(
    (key: MessageKey, values?: Record<string, string | number>) => translate(locale, key, values),
    [locale]
  )
  const setPreference = useCallback((value: LanguagePreference): void => {
    setValue(value)
    try {
      localStorage.setItem(languageStorageKey, value)
      setPersistent(true)
    } catch {
      setPersistent(false)
    }
  }, [])
  useLayoutEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  const value = useMemo(
    () => ({ locale, systemLocale, preference, persistent, setPreference, t }),
    [locale, systemLocale, preference, persistent, setPreference, t]
  )
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nState {
  const context = useContext(I18nContext)
  if (!context) throw new Error('I18nProvider is required')
  return context
}

export type { LanguagePreference, MessageKey }
export { EFFORT_KEY } from './effort'
export { AI_ERROR_KEY, aiErrorAction, planBlock, type AiErrorAction } from './ai-errors'

export const AI_PROVIDER_NAME: Readonly<Record<AiProvider, MessageKey>> = {
  openai: 'aiProviderOpenai',
  anthropic: 'aiProviderAnthropic',
  gemini: 'aiProviderGemini'
}
