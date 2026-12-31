import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  LibraryErrorCode,
  LibraryResult,
  LibrarySnapshot
} from '../../../../shared/contracts/library'

export function useLibrary(available: boolean) {
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<LibraryErrorCode | 'connection' | ''>('')
  const generation = useRef(0)

  const run = useCallback(
    async (action: () => Promise<LibraryResult>): Promise<LibrarySnapshot | null> => {
      const request = ++generation.current
      setBusy(true)
      setError('')
      try {
        const result = await action()
        if (request !== generation.current) return null
        if (!result.ok) {
          setLibrary(null)
          setError(result.code ?? 'read-failed')
          return null
        }
        setLibrary(result.library)
        return result.library
      } catch {
        if (request === generation.current) {
          setLibrary(null)
          setError('connection')
        }
        return null
      } finally {
        if (request === generation.current) setBusy(false)
      }
    },
    []
  )

  useEffect(() => {
    void run(() => window.library.current())
    return () => {
      generation.current++
    }
  }, [run, available])

  const refresh = useCallback(async () => {
    await run(() => window.library.refresh())
  }, [run])

  return {
    library,
    busy,
    error,
    refresh
  }
}
