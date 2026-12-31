import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { isThemePreference, themeStorageKey, type ThemePreference } from './preference'

interface ThemeState {
  preference: ThemePreference
  dark: boolean
  systemDark: boolean
  persistent: boolean
  setPreference(value: ThemePreference): void
  toggleTheme(): void
}

const ThemeContext = createContext<ThemeState | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [preference, setValue] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem(themeStorageKey)
      return isThemePreference(saved) ? saved : 'system'
    } catch {
      return 'system'
    }
  })
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches
  )
  const [persistent, setPersistent] = useState(true)
  const dark = preference === 'system' ? systemDark : preference === 'dark'
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = (): void => setSystemDark(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])
  const setPreference = useCallback((value: ThemePreference): void => {
    setValue(value)
    try {
      localStorage.setItem(themeStorageKey, value)
      setPersistent(true)
    } catch {
      setPersistent(false)
    }
  }, [])
  const value = useMemo(
    () => ({
      preference,
      dark,
      systemDark,
      persistent,
      setPreference,
      toggleTheme: () => setPreference(dark ? 'light' : 'dark')
    }),
    [preference, dark, systemDark, persistent, setPreference]
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeState {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('ThemeProvider is required')
  return context
}

export type { ThemePreference }
