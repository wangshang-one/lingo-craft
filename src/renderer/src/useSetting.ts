import { useCallback, useEffect, useRef, useState } from 'react'
import type { LibrarySettings, SettingKey } from '../../shared/contracts/settings'

export function useSetting<K extends SettingKey>(
  key: K,
  fallback: NonNullable<LibrarySettings[K]>
) {
  const [stored, setStored] = useState<LibrarySettings[K]>()
  const [pending, setPending] = useState<LibrarySettings[K]>()
  const [failed, setFailed] = useState(false)
  const version = useRef(0)
  const choice = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++version.current
    const settings = await window.settings.all().catch(() => null)
    if (settings && request === version.current) setStored(settings[key])
  }, [key])
  useEffect(() => {
    const unsubscribe = window.settings.onChanged(refresh)
    void refresh()
    return unsubscribe
  }, [refresh])

  async function choose(value: NonNullable<LibrarySettings[K]>) {
    const current = ++choice.current
    setPending(value)
    setFailed(false)
    const result = await window.settings.set(key, value).catch(() => null)
    // A peer may have changed this key even if our own save failed.
    await refresh()
    if (current === choice.current) {
      setFailed(!result?.ok)
      setPending(undefined)
    }
  }
  return { value: pending ?? stored ?? fallback, choose, failed }
}
