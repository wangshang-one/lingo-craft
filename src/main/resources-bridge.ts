import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { fileVersion } from './folder/disk'
import { listCandidates } from './modules/library'
import type { Choice, ImportEnd, ImportState, ResourcesApi } from '../shared/contracts/resources'
import type { LibraryFile, LibraryResult } from '../shared/contracts/library'
import path from 'node:path'
import type { DatabaseClient } from './database'
import { createImports, type ImportSource } from './folder/imports'
import { createDiskFiles } from './folder'
import { libraryRoot, outsideOldDatabases } from './folder/layout'
import type { FolderApp } from './folder-app'

export async function createResourcesBridge(
  folder: FolderApp,
  client: DatabaseClient | null,
  userData: string,
  pickFiles: () => Promise<readonly string[]>,
  pickFolder: () => Promise<string | null>
) {
  const root = (await folder.status()).root
  const base = root ? libraryRoot(root) : null
  const imports =
    client && base
      ? createImports({
          database: client,
          former: folder.formerPlaces ?? folder.former,
          root: () => base,
          files: createDiskFiles(),
          computer: (await client.call('material.state', null)).computer,
          mayWrite: async () => (await folder.mayWrite()) === root,
          changed: () => folder.request('full')
        })
      : null

  const list = async () =>
    client
      ? (await client.call('resources.list', null)).filter(
          (file) => file.kind === 'pdf' || file.kind === 'audio'
        )
      : []
  async function current(): Promise<LibraryResult> {
    if (!root || !client) return { ok: true, library: null }
    const { material } = await folder.status()
    const states = new Map<string, LibraryFile['state']>()
    for (const key of ['here', 'missing', 'size'] as const)
      for (const id of material?.[key] ?? []) states.set(id, key === 'size' ? 'other-size' : key)
    const files = (await list()).map(({ assetId, originalName: name, size, kind }) => ({
      assetId,
      name,
      size,
      kind,
      state: states.get(assetId) ?? 'unknown'
    }))
    const order = new Intl.Collator('zh-CN', { numeric: true })
    files.sort((a, b) => order.compare(a.name, b.name))
    return { ok: true, library: { files } }
  }

  let choice: { id: string; sources: ImportSource[] } | null = null
  let running: ImportState['running'] = null
  let end: ImportEnd | null = null
  let closing = false
  let cancelled = false
  let active: Promise<ImportEnd> | undefined
  const listeners = new Set<(state: ImportState) => void>()
  const ready = imports?.resume().catch(() => {})
  async function state(): Promise<ImportState> {
    await ready
    const unfinished = (await imports?.unfinished()) ?? []
    const unrecorded = (await folder.status()).material?.unrecorded ?? []
    return { running, end, unfinished, unrecorded }
  }
  async function notify() {
    if (!listeners.size || closing) return
    const update = await state().catch(() => null)
    if (update && !closing) for (const listener of listeners) listener(update)
  }

  const outsideData = (file: string) => outsideOldDatabases(userData, file)
  async function choose(paths: readonly string[], directory: boolean): Promise<Choice | null> {
    if (!paths.length || running || closing || !paths.every(outsideData)) return null
    choice = null
    const id = randomUUID()
    const sources: ImportSource[] = []
    const files: Choice['files'][number][] = []
    let truncated = false
    if (directory) {
      const scan = await listCandidates(paths[0], undefined, outsideData)
      truncated = scan.truncated
      for (const { name, size, relativePath, info } of scan.files) {
        const parent = path.posix.dirname(relativePath)
        files.push({ name, size, folder: parent === '.' ? '' : parent })
        sources.push({ source: path.join(paths[0], relativePath), version: fileVersion(info) })
      }
    } else {
      for (const source of paths) {
        const info = await stat(source, { bigint: true }).catch(() => null)
        files.push({ name: path.basename(source), size: Number(info?.size ?? 0), folder: '' })
        sources.push({ source, version: info ? fileVersion(info) : undefined })
      }
    }
    choice = { id, sources }
    return { id, files, truncated, directory }
  }
  const empty = (problem?: 'busy' | 'no_library'): ImportEnd => ({
    done: [],
    problems: problem ? [{ name: '', problem }] : [],
    cancelled: false
  })
  async function run(sources: ImportSource[], copy?: string): Promise<ImportEnd> {
    if (!imports || closing) return empty('no_library')
    if (running) return empty('busy')
    end = null
    cancelled = false
    running = { done: 0, of: sources.length || 1 }
    let last = Date.now()
    void notify()
    try {
      await ready
      const kept = copy ? (await imports.unfinished()).find((row) => row.copy === copy) : null
      if (!copy && !cancelled) await imports.resume()
      const report = cancelled
        ? { done: [], problems: [] }
        : copy
          ? await imports.keep(copy)
          : await imports.start(sources, (done, of) => {
              running = { done, of }
              if (Date.now() - last >= 1000) {
                last = Date.now()
                void notify()
              }
            })
      const nameOf = (source: string) => kept?.name ?? path.basename(source)
      end = {
        done: report.done.map(({ source, assetId }) => ({ name: nameOf(source), assetId })),
        problems: report.problems.map(({ source, problem }) => ({ name: nameOf(source), problem })),
        cancelled
      }
    } catch {
      end = { done: [], problems: [{ name: '', problem: 'failed' }], cancelled }
    } finally {
      running = null
      void notify()
    }
    return end
  }
  const api: Omit<ResourcesApi, 'drop'> & { drop(paths: string[]): Promise<Choice | null> } = {
    async pick(what) {
      if (!imports || running || closing) return null
      if (what === 'files') return choose(await pickFiles(), false)
      const dir = await pickFolder()
      return choose(dir ? [dir] : [], true)
    },
    async drop(paths) {
      if (!imports || running || closing || !paths.every(outsideData)) return null
      return choose(
        paths,
        paths.length === 1 && !!(await stat(paths[0]).catch(() => null))?.isDirectory()
      )
    },
    async begin(id, picked) {
      if (running) return empty('busy')
      if (!choice || choice.id !== id) return empty()
      const { sources } = choice
      choice = null
      if (!picked.length || picked.some((index) => !Number.isInteger(index) || !sources[index]))
        return empty()
      active = run(picked.map((index) => sources[index]))
      return active
    },
    async keep(copy) {
      if (running) return empty('busy')
      active = run([], copy)
      return active
    },
    async cancel() {
      cancelled = true
      imports?.cancel()
    },
    state,
    onState(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async closeEnd() {
      end = null
      await notify()
    }
  }
  return {
    api,
    current,
    async end() {
      closing = true
      await api.cancel()
      await ready
      await active
    },
    list: async () =>
      (await list()).map((asset) => ({ name: asset.resourceName, kind: asset.kind }))
  }
}
