import { refuseNewer } from './refusal'
import {
  parseDictionaryStyle,
  parseFiles,
  parseTitle,
  readDictionaryStyle,
  type DictionaryFile
} from '../modules/dictionary'
import { DEFAULT_DICTIONARY_STYLE, type DictionaryStyle } from '../../shared/contracts/dictionary'

// Imported dictionaries (0085): the record that names a dictionary's files. The
// files themselves are copied into the source folder before this is written.
// D2 (0108) adds how the user organizes them: name, enabled, order and the
// recycle bin. The file list never changes after import. The display style is a
// separate synced record (one per dictionary), with a local history of saves.

export interface DictionaryRecord {
  readonly id: string
  readonly title: string
  readonly files: readonly DictionaryFile[]
  readonly createdAt: string
  readonly enabled: boolean
  // Lower first; equal positions (e.g. from two computers) fall back to import time.
  readonly position: number
  // Set while in the recycle bin: not looked up, files kept, can be restored.
  readonly trashedAt: string | null
}

export interface DictionaryRow {
  readonly id: string
  readonly title: string
  readonly filesJson: string
  readonly createdAt: string
  readonly enabled: number
  readonly position: number
  readonly trashedAt: string | null
}

export interface DictionaryChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

export interface DictionaryOrganization {
  readonly title?: string
  readonly enabled?: boolean
  readonly position?: number
  readonly trashedAt?: string | null
}

export interface DictionaryTransaction {
  held(id: string): boolean
  removeImportCopies(taskId: string, id: string, at: string): void
  // Dictionaries not permanently deleted (including the recycle bin), in order.
  list(): readonly DictionaryRow[]
  insert(record: DictionaryRecord, meta: DictionaryChangeMeta): void
  update(id: string, changes: DictionaryOrganization, meta: DictionaryChangeMeta): void
  // Permanent deletion: a sync tombstone for the record and its style, and the
  // local style history removed. Returns false when there was no live record.
  remove(id: string, meta: DictionaryChangeMeta): boolean
  // Whether this ID was permanently deleted here (a sync tombstone).
  removed(id: string): boolean
  find(id: string): DictionaryRow | null
  // Display styles (0108): the saved style of every dictionary that has one,
  // or of one dictionary; deleted (tombstoned) rows are not returned.
  styles(): readonly DictionaryStyleRow[]
  style(id: string): DictionaryStyleRow | null
  putStyle(row: Omit<DictionaryStyleRow, 'updatedAt'>, meta: DictionaryChangeMeta): void
  // Local history of saves: newest first, at most `limit`.
  styleVersions(dictionaryId: string, limit: number): readonly DictionaryStyleVersionRow[]
  addStyleVersion(dictionaryId: string, version: DictionaryStyleVersionRow, id: string): void
  // Keeps the newest `keep` saves of this dictionary and removes the rest.
  pruneStyleVersions(dictionaryId: string, keep: number): void
}

export interface DictionaryStyleRow {
  readonly id: string
  readonly revision: string
  readonly styleJson: string
  // When this version was saved (here or on the computer it came from).
  readonly updatedAt: string
}

export interface DictionaryStyleVersionRow {
  readonly revision: string
  readonly styleJson: string
  readonly savedAt: string
}

export interface DictionaryStore {
  transaction<T>(work: (tx: DictionaryTransaction) => T): T
}

// Not permanently deleted dictionaries, recycle bin included (0108). Records that
// arrive by sync are not refused, so a library can briefly hold more.
export const MAX_DICTIONARIES = 200
// Gap between neighbours, so an import at the end never renumbers the others.
export const POSITION_STEP = 1024
// Saved styles kept on this computer per dictionary (0108).
export const MAX_STYLE_VERSIONS = 20
const ID = /^[A-Za-z0-9-]{1,64}$/

export type DictionaryChange =
  | { readonly kind: 'rename'; readonly id: string; readonly title: string }
  | { readonly kind: 'enable'; readonly id: string; readonly enabled: boolean }
  | { readonly kind: 'move'; readonly id: string; readonly direction: 'up' | 'down' }
  | { readonly kind: 'trash'; readonly id: string }
  | { readonly kind: 'restore'; readonly id: string }

export type DictionaryChangeOutcome =
  | { readonly kind: 'changed'; readonly record: DictionaryRecord }
  | { readonly kind: 'unchanged'; readonly record: DictionaryRecord }
  | {
      readonly kind: 'rejected'
      readonly reason: 'record_newer' | 'invalid_request' | 'not_found' | 'in_trash'
    }

export type DictionaryPurgeOutcome =
  | { readonly kind: 'purged' }
  // Already permanently deleted (a repeated or resumed request).
  | { readonly kind: 'gone' }
  | {
      readonly kind: 'rejected'
      readonly reason: 'record_newer' | 'invalid_request' | 'not_found' | 'not_in_trash'
    }

// Rows from another computer may be from a newer app or damaged: those are skipped.
function toRecord(row: DictionaryRow): DictionaryRecord | null {
  let files: DictionaryFile[] | null = null
  try {
    files = parseFiles(JSON.parse(row.filesJson))
  } catch {
    files = null
  }
  const title = parseTitle(row.title)
  if (!files || !title) return null
  return {
    id: row.id,
    title,
    files,
    createdAt: row.createdAt,
    enabled: row.enabled !== 0,
    position: row.position,
    trashedAt: row.trashedAt
  }
}

function parseChange(value: unknown): DictionaryChange | null {
  if (!value || typeof value !== 'object') return null
  const change = value as Record<string, unknown>
  if (typeof change.id !== 'string' || !ID.test(change.id)) return null
  const id = change.id
  switch (change.kind) {
    case 'rename': {
      const title = parseTitle(change.title)
      return title ? { kind: 'rename', id, title } : null
    }
    case 'enable':
      return typeof change.enabled === 'boolean'
        ? { kind: 'enable', id, enabled: change.enabled }
        : null
    case 'move':
      return change.direction === 'up' || change.direction === 'down'
        ? { kind: 'move', id, direction: change.direction }
        : null
    case 'trash':
    case 'restore':
      return { kind: change.kind, id }
    default:
      return null
  }
}

export function createDictionaryOperations(deps: {
  readonly store: DictionaryStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  const records = (tx: DictionaryTransaction) =>
    tx
      .list()
      .map(toRecord)
      .filter((record): record is DictionaryRecord => record !== null)

  function list(): DictionaryRecord[] {
    return deps.store.transaction(records)
  }

  function status(id: string) {
    return deps.store.transaction((tx) => {
      if (tx.held(id)) return 'record_newer' as const
      if (tx.removed(id)) return 'deleted' as const
      const row = tx.find(id)
      return row ? (toRecord(row) ?? ('unknown' as const)) : ('absent' as const)
    })
  }

  // The same main file still identifies a duplicate in a full library.
  function inspectImport(
    tx: DictionaryTransaction,
    digest: string,
    task?: { taskId: string; id: string }
  ) {
    const rows = tx.list()
    const existing = rows
      .map(toRecord)
      .filter((record): record is DictionaryRecord => record !== null)
    const match = existing.find((record) =>
      record.files.some((file) => file.role === 'mdx' && file.digest === digest)
    )
    if (match && task) tx.removeImportCopies(task.taskId, task.id, deps.now().toISOString())
    return { existing, match, full: rows.length >= MAX_DICTIONARIES }
  }

  function lookup(input: string | { digest: string; taskId: string; id: string }) {
    return deps.store.transaction((tx) => {
      const { match, full } =
        typeof input === 'string'
          ? inspectImport(tx, input)
          : inspectImport(tx, input.digest, input)
      if (match) return tx.held(match.id) ? ('record_newer' as const) : match
      return full ? ('too_many' as const) : ('absent' as const)
    })
  }

  function register(
    deviceId: string,
    input: unknown
  ):
    | { kind: 'registered'; record: DictionaryRecord }
    | { kind: 'duplicate'; id: string; trashed: boolean }
    | { kind: 'rejected'; reason: string } {
    const { title, files, id, taskId } = (input ?? {}) as Record<string, unknown>
    const parsedTitle = parseTitle(title)
    const parsedFiles = parseFiles(files)
    if (!parsedTitle || !parsedFiles) return { kind: 'rejected', reason: 'invalid_request' }
    const mdx = parsedFiles.find((file) => file.role === 'mdx')!
    return deps.store.transaction((tx) => {
      if (
        id !== undefined &&
        (typeof id !== 'string' ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
          tx.removed(id))
      )
        return { kind: 'rejected', reason: 'invalid_request' }
      if (id && tx.find(id)) return { kind: 'rejected', reason: 'invalid_request' }
      const { existing, match, full } = inspectImport(
        tx,
        mdx.digest,
        typeof taskId === 'string' && id ? { taskId, id } : undefined
      )
      const at = deps.now().toISOString()
      if (match) {
        if (tx.held(match.id)) return { kind: 'rejected', reason: 'record_newer' }
        return { kind: 'duplicate', id: match.id, trashed: match.trashedAt !== null }
      }
      if (full) return { kind: 'rejected', reason: 'too_many' }
      const last = existing.reduce((highest, record) => Math.max(highest, record.position), 0)
      const record: DictionaryRecord = {
        id: id ?? deps.newId(),
        title: parsedTitle,
        files: parsedFiles,
        createdAt: at,
        enabled: true,
        position: last + POSITION_STEP,
        trashedAt: null
      }
      tx.insert(record, { deviceId, changeId: deps.newId(), at })
      return { kind: 'registered', record }
    })
  }

  // Name, enabled, order and recycle bin (0108). A change that would not alter
  // anything writes nothing, so it does not mark the record for sync.
  function change(deviceId: string, input: unknown): DictionaryChangeOutcome {
    const request = parseChange(input)
    if (!request) return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const all = records(tx)
      const target = all.find((record) => record.id === request.id)
      if (!target) return { kind: 'rejected', reason: 'not_found' }
      const at = deps.now().toISOString()
      const meta = () => ({ deviceId, changeId: deps.newId(), at })
      const changed = (changes: DictionaryOrganization): DictionaryChangeOutcome => {
        tx.update(target.id, changes, meta())
        return { kind: 'changed', record: { ...target, ...changes } }
      }
      const unchanged: DictionaryChangeOutcome = { kind: 'unchanged', record: target }
      switch (request.kind) {
        case 'rename':
          return request.title === target.title ? unchanged : changed({ title: request.title })
        case 'enable':
          if (target.trashedAt) return { kind: 'rejected', reason: 'in_trash' }
          return request.enabled === target.enabled
            ? unchanged
            : changed({ enabled: request.enabled })
        case 'trash':
          return target.trashedAt ? unchanged : changed({ trashedAt: at })
        case 'restore':
          return target.trashedAt ? changed({ trashedAt: null }) : unchanged
        case 'move': {
          if (target.trashedAt) return { kind: 'rejected', reason: 'in_trash' }
          // Order among the dictionaries outside the recycle bin.
          let shelf = all.filter((record) => !record.trashedAt)
          const index = shelf.findIndex((record) => record.id === target.id)
          const other = index + (request.direction === 'up' ? -1 : 1)
          if (other < 0 || other >= shelf.length) return unchanged
          // Equal positions cannot be swapped: number them again first.
          if (shelf.some((record, i) => i > 0 && record.position <= shelf[i - 1].position)) {
            shelf = shelf.map((record, i) => {
              const position = (i + 1) * POSITION_STEP
              if (record.position !== position) tx.update(record.id, { position }, meta())
              return { ...record, position }
            })
          }
          const neighbour = shelf[other]
          const moved = shelf[index]
          tx.update(neighbour.id, { position: moved.position }, meta())
          tx.update(moved.id, { position: neighbour.position }, meta())
          return { kind: 'changed', record: { ...moved, position: neighbour.position } }
        }
      }
    })
  }

  // Permanent deletion of a dictionary in the recycle bin (0108). Files are the
  // host's to remove afterwards; this only writes the database side.
  function purge(deviceId: string, input: unknown): DictionaryPurgeOutcome {
    const id = (input as { id?: unknown } | null)?.id
    if (typeof id !== 'string' || !ID.test(id))
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const target = records(tx).find((record) => record.id === id)
      if (!target)
        return tx.removed(id) ? { kind: 'gone' } : { kind: 'rejected', reason: 'not_found' }
      if (!target.trashedAt) return { kind: 'rejected', reason: 'not_in_trash' }
      tx.remove(id, { deviceId, changeId: deps.newId(), at: deps.now().toISOString() })
      return { kind: 'purged' }
    })
  }

  // The saved style of each dictionary (for lookups). A damaged or unknown
  // style is left out, so that dictionary shows as it is.
  function styles(): { id: string; revision: string; style: DictionaryStyle }[] {
    return deps.store.transaction((tx) =>
      tx.styles().flatMap((row) => {
        const style = readDictionaryStyle(row.styleJson)
        return style ? [{ id: row.id, revision: row.revision, style }] : []
      })
    )
  }

  type StyleProblem = { kind: 'rejected'; reason: 'invalid_request' | 'not_found' }

  // The editor's starting point: the saved style (or the default) and the
  // earlier saves on this computer.
  function styleOf(input: unknown):
    | {
        kind: 'found'
        style: DictionaryStyle
        revision: string | null
        versions: { revision: string; savedAt: string }[]
      }
    | StyleProblem {
    const id = (input as { id?: unknown } | null)?.id
    if (typeof id !== 'string' || !ID.test(id))
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      if (!records(tx).some((record) => record.id === id))
        return { kind: 'rejected', reason: 'not_found' }
      const row = tx.style(id)
      return {
        kind: 'found',
        style: (row && readDictionaryStyle(row.styleJson)) ?? DEFAULT_DICTIONARY_STYLE,
        revision: row?.revision ?? null,
        versions: tx
          .styleVersions(id, MAX_STYLE_VERSIONS)
          .map(({ revision, savedAt }) => ({ revision, savedAt }))
      }
    })
  }

  // One earlier save, to load into the editor (nothing is changed).
  function styleVersion(input: unknown): { kind: 'found'; style: DictionaryStyle } | StyleProblem {
    const { id, revision } = (input ?? {}) as Record<string, unknown>
    if (
      typeof id !== 'string' ||
      !ID.test(id) ||
      typeof revision !== 'string' ||
      !ID.test(revision)
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      if (!records(tx).some((record) => record.id === id))
        return { kind: 'rejected', reason: 'not_found' }
      const version = tx
        .styleVersions(id, MAX_STYLE_VERSIONS)
        .find((item) => item.revision === revision)
      const style = version && readDictionaryStyle(version.styleJson)
      return style ? { kind: 'found', style } : { kind: 'rejected', reason: 'not_found' }
    })
  }

  // Saves a style if nobody saved another one since the editor loaded
  // `expectedRevision`; the save is also added to the local history.
  function saveStyle(
    deviceId: string,
    input: unknown
  ): { kind: 'saved'; revision: string } | { kind: 'changed' } | StyleProblem {
    const { id, style, expectedRevision } = (input ?? {}) as Record<string, unknown>
    const parsed = parseDictionaryStyle(style)
    if (typeof id !== 'string' || !ID.test(id) || !parsed)
      return { kind: 'rejected', reason: 'invalid_request' }
    if (
      expectedRevision !== null &&
      (typeof expectedRevision !== 'string' || !ID.test(expectedRevision))
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      if (!records(tx).some((record) => record.id === id))
        return { kind: 'rejected', reason: 'not_found' }
      const current = tx.style(id)
      if ((current?.revision ?? null) !== expectedRevision) return { kind: 'changed' }
      const at = deps.now().toISOString()
      const revision = deps.newId()
      const styleJson = JSON.stringify(parsed)
      // The style being replaced may have come from another computer and not be
      // in this computer's history yet: keep it there, so it can be loaded again.
      // A damaged one is not copied.
      if (
        current &&
        readDictionaryStyle(current.styleJson) &&
        !tx.styleVersions(id, MAX_STYLE_VERSIONS).some((item) => item.revision === current.revision)
      )
        tx.addStyleVersion(
          id,
          { revision: current.revision, styleJson: current.styleJson, savedAt: current.updatedAt },
          deps.newId()
        )
      tx.putStyle({ id, revision, styleJson }, { deviceId, changeId: deps.newId(), at })
      tx.addStyleVersion(id, { revision, styleJson, savedAt: at }, deps.newId())
      tx.pruneStyleVersions(id, MAX_STYLE_VERSIONS)
      return { kind: 'saved', revision }
    })
  }

  return {
    list,
    register,
    lookup,
    change: refuseNewer(change),
    purge: refuseNewer(purge),
    status,
    styles,
    styleOf,
    styleVersion,
    saveStyle: refuseNewer(saveStyle)
  }
}
