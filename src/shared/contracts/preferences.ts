export type UiLocale = 'zh-CN' | 'en' | 'ja'

export const preferencesChannel = 'preferences:system-languages'

export interface PreferencesApi {
  systemLanguages(): Promise<string[]>
}
