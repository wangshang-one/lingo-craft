export type ThemePreference = 'system' | 'light' | 'dark'
export const themeStorageKey = 'lingo-craft.theme'

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}
