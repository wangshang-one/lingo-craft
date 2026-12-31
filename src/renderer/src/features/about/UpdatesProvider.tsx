import type { ReactNode } from 'react'
import { UpdatesContext, useUpdatesState } from './useUpdates'

export function UpdatesProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const updates = useUpdatesState()
  return <UpdatesContext.Provider value={updates}>{children}</UpdatesContext.Provider>
}
