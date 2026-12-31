import { useEffect, useMemo } from 'react'

type ModelLabel = { recipient: string; id: string; label: string }
const storageKey = 'assistant.selected-model-labels.v1'

function readLabels(): ModelLabel[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(rows)
      ? rows
          .filter(
            (row) =>
              row &&
              typeof row.recipient === 'string' &&
              typeof row.id === 'string' &&
              typeof row.label === 'string'
          )
          .slice(0, 24)
      : []
  } catch {
    return []
  }
}

export function useSavedModelLabel(recipient: string | null, id: string | null, label?: string) {
  const remembered = useMemo(() => {
    if (!recipient || !id) return undefined
    return readLabels().find((row) => row.recipient === recipient && row.id === id)?.label
  }, [recipient, id, label])

  useEffect(() => {
    if (!recipient || !id || !label || remembered === label) return
    const rows = readLabels().filter((row) => row.recipient !== recipient)
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify([{ recipient, id, label }, ...rows].slice(0, 24))
      )
    } catch {
      // The live catalog remains usable when local storage is unavailable.
    }
  }, [recipient, id, label, remembered])

  return label ?? remembered
}
