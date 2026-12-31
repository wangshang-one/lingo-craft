import { createContext, useContext, useEffect, useState } from 'react'
import type { LookAnswer, UpdatesState } from '../../../../shared/contracts/updates'

// Kept above the pages: a look of the user goes on when About is left.
export function useUpdatesState() {
  const [state, setState] = useState<UpdatesState | null>(null)
  const [said, setSaid] = useState<LookAnswer | { kind: 'looking' } | null>(null)
  useEffect(() => {
    const read = () => void window.updates.state().then(setState)
    const stop = window.updates.onReady(read)
    read()
    return stop
  }, [])
  function look() {
    setSaid({ kind: 'looking' })
    void window.updates
      .look()
      .catch((): LookAnswer => ({ kind: 'failed', reason: 'no-answer' }))
      .then(setSaid)
  }
  return { state, said, look }
}

export const UpdatesContext = createContext<ReturnType<typeof useUpdatesState> | null>(null)

export function useUpdates() {
  const value = useContext(UpdatesContext)
  if (!value) throw Error('Updates provider missing')
  return value
}
