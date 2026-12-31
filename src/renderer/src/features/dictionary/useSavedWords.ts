import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import type { ExcerptInput } from '../../../../shared/contracts/words'
import type { DictionaryEntry } from '../../../../shared/contracts/dictionary'

const newRequestId = () => crypto.randomUUID()

// Which shown base-pack entries are in the word list, and adding/removing them
// (0086). The entry's own written form and reading become the word's headword.
export function useSavedWords(entries: readonly DictionaryEntry[], excerpt?: ExcerptInput) {
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const generation = useRef(0)
  const [completed, setCompleted] = useState(false)
  const [saved, setSaved] = useState<ReadonlyMap<number, string>>(new Map())
  const ids = useMemo(() => entries.map((entry) => entry.sourceId), [entries])
  const key = ids.join(',')

  const refresh = useCallback(async (sourceIds: readonly number[], version: number) => {
    if (version !== generation.current) return
    if (!sourceIds.length) return setSaved(new Map())
    try {
      const rows = await window.words.savedSources(sourceIds)
      if (version === generation.current)
        setSaved(new Map(rows.map((row) => [row.sourceId, row.entryId])))
    } catch {
      if (version === generation.current) setSaved(new Map())
    }
  }, [])

  useEffect(() => {
    const version = ++generation.current
    setCompleted(false)
    setProblem(null)
    void refresh(ids, version)
    return () => {
      generation.current++
    }
    // `key` stands for the list of IDs.
  }, [key, refresh])
  // 0114: words saved or removed on another computer.
  useEffect(
    () =>
      window.folder.onChanged((changes) => {
        if (changes.other) void refresh(ids, generation.current)
      }),
    // `key` stands for the list of IDs.
    [key, refresh]
  )

  async function toggle(entry: DictionaryEntry, packDigest: string): Promise<void> {
    if (working.current) return
    working.current = true
    const version = generation.current
    setCompleted(false)
    setBusy(true)
    setProblem(null)
    try {
      const entryId = saved.get(entry.sourceId)
      if (entryId && !excerpt) {
        const result = await window.words.unsave(entryId)
        if (!result.ok) throw new Error(result.code)
      } else {
        const result = await window.words.save({
          requestId: newRequestId(),
          entry: {
            language: 'ja',
            headword: entry.writings[0]?.text ?? entry.readings[0].text,
            reading: entry.readings[0].text,
            source: { kind: 'jmdict', sourceId: entry.sourceId, packDigest }
          },
          ...(excerpt ? { excerpt } : {})
        })
        if (!result.ok) throw new Error(result.code)
      }
      await refresh(ids, version)
      if (version === generation.current) setCompleted(true)
    } catch (error) {
      if (version === generation.current)
        setProblem(
          error instanceof Error && error.message === 'record_newer' ? 'record_newer' : 'failed'
        )
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  return { saved: new Set(saved.keys()), toggle, problem, busy, completed }
}
