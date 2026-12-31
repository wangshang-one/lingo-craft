import type { UiLocale } from '../../../shared/contracts/preferences'
import { messages, type MessageKey } from './messages'

export type LanguagePreference = 'system' | UiLocale
export const languageStorageKey = 'lingo-craft.ui-language'

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || value === 'zh-CN' || value === 'en' || value === 'ja'
}

export function resolveSystemLocale(languages: readonly string[]): UiLocale {
  for (const language of languages) {
    const base = language.toLowerCase().replaceAll('_', '-').split('-')[0]
    if (base === 'zh') return 'zh-CN'
    if (base === 'en') return 'en'
    if (base === 'ja') return 'ja'
  }
  return 'en'
}

export function translate(
  locale: UiLocale,
  key: MessageKey,
  values: Record<string, string | number> = {}
): string {
  const message = messages[key][locale === 'zh-CN' ? 0 : locale === 'en' ? 1 : 2]
  return message.replace(/\{(\w+)\}/g, (token, name: string) => String(values[name] ?? token))
}
