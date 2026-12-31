import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LibrarySnapshot } from '../../../../shared/contracts/library'
import type { ResourceActionResult, ResourcesStatus } from '../../../../shared/contracts/resources'

export type RegistrationNotice =
  | { readonly kind: 'registered'; readonly count: number; readonly unregistered: number }
  | {
      readonly kind: 'imported'
      readonly copied: number
      readonly inPlace: number
      readonly unregistered: number
      readonly unsupported: number
    }
  | { readonly kind: 'moved' }
  | { readonly kind: 'error'; readonly code: string }

// Registration state of the files in the current folder scan (M5, 0081).
export function useRegistration(library: LibrarySnapshot | null, reload: () => Promise<void>) {
  const [status, setStatus] = useState<ResourcesStatus | null>(null)
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<RegistrationNotice | null>(null)
  const generation = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++generation.current
    try {
      const next = await window.resources.status()
      if (request === generation.current) setStatus(next)
      return next
    } catch {
      if (request === generation.current)
        setStatus({ available: false, reason: 'database_unavailable' })
    }
  }, [])

  useEffect(() => {
    if (library) void refresh()
    else setStatus(null)
  }, [library, refresh])

  // The host can already have a different listing. Compare against what the page shows.
  const listed = useMemo(() => new Set(library?.files.map((file) => file.relativePath)), [library])
  const scan = useRef({ running: false, again: false })
  useEffect(() => {
    const needsScan = (value: ResourcesStatus | null | undefined) =>
      value?.available &&
      (value.missing.length > 0 || value.registered.some((file) => !listed.has(file.relativePath)))
    async function check() {
      const queue = scan.current
      if (queue.running) {
        queue.again = true
        return
      }
      queue.running = true
      try {
        // Without a listing only the host knows whether a root was chosen.
        if (library) {
          let next: ResourcesStatus | undefined
          do {
            queue.again = false
            next = await refresh()
          } while (queue.again)
          if (!needsScan(next)) return
        }
        // A pass during a search asks for one follow-up, never a competing search.
        do {
          queue.again = false
          await reload()
        } while (queue.again)
      } finally {
        queue.running = false
      }
    }
    return window.folder.onChanged(({ other }) => {
      if (!library || other || !status?.available || needsScan(status) || scan.current.running)
        void check()
    })
  }, [library, refresh, reload, status, listed])

  const registered = useMemo(
    () =>
      new Map(
        status?.available ? status.registered.map((item) => [item.relativePath, item.assetId]) : []
      ),
    [status]
  )
  const changed = useMemo(() => new Set(status?.available ? status.changed : []), [status])
  const unregistered = useMemo(
    () =>
      status?.available
        ? (library?.files ?? [])
            .map((file) => file.relativePath)
            .filter((path) => !registered.has(path))
        : [],
    [library, registered, status]
  )

  async function run<Result extends Extract<ResourceActionResult, { ok: true }>>(
    action: () => Promise<Result | Extract<ResourceActionResult, { ok: false }>>,
    describe: (result: Result) => RegistrationNotice | null,
    reloadLibrary = false
  ): Promise<void> {
    setWorking(true)
    setNotice(null)
    try {
      const result = await action()
      if (!result.ok) setNotice({ kind: 'error', code: result.code })
      else setNotice(describe(result))
      if (reloadLibrary) await reload()
      await refresh()
    } catch {
      setNotice({ kind: 'error', code: 'failed' })
    } finally {
      setWorking(false)
    }
  }

  return {
    available: status?.available ?? false,
    missing: status?.available ? status.missing : [],
    isRegistered: (path: string) => registered.has(path),
    assetIdOf: (path: string) => registered.get(path) ?? null,
    isChanged: (path: string) => changed.has(path),
    unregistered,
    working,
    notice,
    register: (paths: readonly string[]) =>
      run(
        () => window.resources.register(paths),
        (result) => ({
          kind: 'registered',
          count: result.registered + result.skipped,
          unregistered: paths.length - result.registered - result.skipped
        })
      ),
    relocate: (assetId: string, path: string) =>
      run(
        () => window.resources.relocate(assetId, path),
        () => ({ kind: 'moved' })
      ),
    importFiles: () =>
      run(
        () => window.resources.importFiles(),
        (result) => {
          if (!result.imported.length && !result.unregistered.length && !result.unsupported.length)
            return null
          return {
            kind: 'imported',
            copied: result.copied,
            inPlace: result.imported.length - result.copied,
            unregistered: result.unregistered.length,
            unsupported: result.unsupported.length
          }
        },
        true
      )
  }
}
