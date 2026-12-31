import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useLibrary } from './useLibrary'
import { useRegistration } from './useRegistration'

function useWorkspaceState(choose: () => void, available: boolean) {
  const source = useLibrary(available)
  const registration = useRegistration(source.library, source.refresh)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'pdf' | 'audio'>('all')
  const [location, setLocation] = useState({ root: '', folder: '', file: '' })
  useEffect(() => {
    setLocation({ root: source.library?.root ?? '', folder: '', file: '' })
  }, [source.library?.root])
  // A different library cannot inherit a path selected in the previous library.
  const current = location.root === source.library?.root ? location : { folder: '', file: '' }
  function navigate(folder: string, file = ''): void {
    setLocation({ root: source.library?.root ?? '', folder, file })
    setQuery('')
    setFilter('all')
  }
  return {
    ...source,
    choose,
    registration,
    query,
    setQuery,
    filter,
    setFilter,
    folder: current.folder,
    selectedFile: current.file,
    navigate
  }
}

const LibraryContext = createContext<ReturnType<typeof useWorkspaceState> | null>(null)

export function LibraryWorkspace({
  children,
  choose,
  available
}: {
  children: ReactNode
  choose(): void
  available: boolean
}): React.JSX.Element {
  const state = useWorkspaceState(choose, available)
  return <LibraryContext.Provider value={state}>{children}</LibraryContext.Provider>
}

export function useLibraryWorkspace() {
  const state = useContext(LibraryContext)
  if (!state) throw new Error('Library UI requires LibraryWorkspace')
  return state
}
