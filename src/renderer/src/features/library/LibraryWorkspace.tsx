import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { LibraryFile } from '../../../../shared/contracts/library'
import type { ImportState } from '../../../../shared/contracts/resources'

function useWorkspaceState(available: boolean) {
  const [files, setFiles] = useState<LibraryFile[]>([])
  const [imports, setImports] = useState<ImportState | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!available) {
      setFiles([])
      setImports(null)
      return
    }
    let generation = 0
    async function refresh() {
      const request = ++generation
      try {
        const [result, state] = await Promise.all([
          window.library.current(),
          window.resources.state()
        ])
        if (request !== generation) return
        setError(!result.ok)
        setFiles(result.ok ? (result.library?.files ?? []) : [])
        setImports(state)
      } catch {
        if (request === generation) setError(true)
      }
    }
    void refresh()
    const stop = window.folder.onChanged(() => void refresh())
    const off = window.resources.onState((state) => {
      setImports(state)
      if (!state.running) void refresh()
    })
    return () => {
      generation++
      stop()
      off()
    }
  }, [available])
  return { files, imports, error }
}
const LibraryContext = createContext<ReturnType<typeof useWorkspaceState> | null>(null)

export function LibraryWorkspace({
  children,
  available
}: {
  children: ReactNode
  available: boolean
}): React.JSX.Element {
  const state = useWorkspaceState(available)
  return <LibraryContext.Provider value={state}>{children}</LibraryContext.Provider>
}

export function useLibraryWorkspace() {
  const state = useContext(LibraryContext)
  if (!state) throw new Error('Library UI requires LibraryWorkspace')
  return state
}
