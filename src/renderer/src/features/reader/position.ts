import { pageSaves } from '../../saving'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'

const DELAY_MS = 600

const same = (a: ReaderAnchor | null, b: ReaderAnchor | null) =>
  JSON.stringify(a) === JSON.stringify(b)

// Saves where the reader is, at most every DELAY_MS, and once more when the page
// closes or the reader is left. A failed save is not retried: the next move saves.
export function usePositionSaver(
  resourceId: string,
  initial: ReaderAnchor | null,
  edition: string
) {
  const [held, setHeld] = useState(false)
  const pending = useRef<ReaderAnchor | null>(null)
  const saved = useRef<ReaderAnchor | null>(initial)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const writing = useRef(Promise.resolve(true))
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const next = pending.current
    pending.current = null
    if (!next || same(next, saved.current)) return writing.current
    saved.current = next
    writing.current = window.reader.savePosition(resourceId, next, edition).then(
      (result) => {
        setHeld(!result.ok && result.code === 'record_newer')
        if (!result.ok && (result.code === 'record_newer' || result.code === 'invalid_request')) {
          pageSaves.refusedPosition()
          return true
        }
        return result.ok
      },
      () => false
    )
    pageSaves.position(resourceId, writing.current)
    void writing.current.then((ok) => {
      if (!ok && saved.current === next) saved.current = null
    })
    return writing.current
  }, [resourceId, edition])

  useEffect(() => {
    const remove = pageSaves.register(flush)
    return () => {
      remove()
      void flush()
    }
  }, [flush])

  const save = useCallback(
    (position: ReaderAnchor) => {
      if (pageSaves.locked) return
      pending.current = position
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(flush, DELAY_MS)
    },
    [flush]
  )
  return { save, held }
}
