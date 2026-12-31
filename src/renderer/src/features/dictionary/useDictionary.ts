import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DictionaryLookupResult,
  DictionaryStatus,
  ImportedDictionaries
} from '../../../../shared/contracts/dictionary'

const POLL_MS = 400
const LOOKUP_DELAY_MS = 200

// Pack status, including a running install (polled while it runs), and lookups
// that always show the answer to the latest query (0084).
export function useDictionary() {
  const [status, setStatus] = useState<DictionaryStatus | null>(null)
  const [imported, setImported] = useState<ImportedDictionaries | null>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<DictionaryLookupResult | null>(null)
  const [searching, setSearching] = useState(false)
  const generation = useRef(0)

  const refresh = useCallback(async () => {
    try {
      setStatus(await window.dictionary.status())
    } catch {
      setStatus({ canInstall: false, pack: null, task: null })
    }
  }, [])

  const listing = useRef(0)
  const refreshImported = useCallback(async () => {
    const request = ++listing.current
    const list = await window.dictionary
      .imported()
      .catch((): ImportedDictionaries => ({ ok: false, code: 'database_unavailable' }))
    if (request === listing.current) setImported(list)
  }, [])

  useEffect(() => {
    void refresh()
    void refreshImported()
  }, [refresh, refreshImported])
  // A pass can bring or remove files without changing any record.
  useEffect(() => window.folder.onChanged(() => void refreshImported()), [refreshImported])

  const running = status?.task?.state === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(timer)
  }, [running, refresh])

  // Something to search in: the base pack or an imported dictionary in use on
  // this computer (0108: enabled and not in the recycle bin).
  const inUse = imported?.ok
    ? imported.dictionaries.filter((item) => item.enabled && !item.trashedAt)
    : []
  const installed = !!status?.pack || inUse.some((item) => item.available)
  // The current query is looked up again when what would answer it changes:
  // the pack, or which dictionaries are in use, their order, names and styles.
  const installedDigest = `${status?.pack?.sourceDigest ?? ''}:${JSON.stringify(
    inUse.map((item) => [item.id, item.title, item.available, item.styleRevision])
  )}`
  useEffect(() => {
    const request = ++generation.current
    const text = query.trim()
    if (!text || !installed) {
      setResult(null)
      setSearching(false)
      return
    }
    setSearching(true)
    setResult(null)
    const timer = setTimeout(() => {
      window.dictionary
        .lookup(text)
        .catch((): DictionaryLookupResult => ({ ok: false, code: 'failed' }))
        .then((next) => {
          if (request !== generation.current) return
          setResult(next)
          setSearching(false)
        })
    }, LOOKUP_DELAY_MS)
    return () => {
      clearTimeout(timer)
      if (generation.current === request) generation.current++
    }
  }, [query, installed, installedDigest])

  return {
    status,
    imported,
    refreshImported,
    searchable: installed || !!query,
    query,
    setQuery,
    result,
    searching,
    install: async () => {
      try {
        setStatus(await window.dictionary.install())
      } catch {
        await refresh()
      }
    }
  }
}
