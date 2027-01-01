import { isEdition } from '../modules/resources'
import { isNewerRecord } from './refusal'
import { parsePosition } from '../modules/reader'
import type { ReaderAnchor } from '../../shared/contracts/reader'

export interface ReadingChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

// One synchronous transaction on the database thread (0075).
export interface ReadingTransaction {
  resourceKind(resourceId: string): string | null
  readPosition(resourceId: string): { json: string; edition: string | null } | null
  writePosition(
    resourceId: string,
    positionJson: string,
    edition: string,
    meta: ReadingChangeMeta
  ): void
}

export interface ReadingStore {
  transaction<T>(work: (tx: ReadingTransaction) => T): T
}

const readerKind = (kind: string | null): 'pdf' | 'audio' | null =>
  kind === 'pdf' || kind === 'audio' ? kind : null

function parseStored(json: string | null, kind: 'pdf' | 'audio'): ReaderAnchor | null {
  if (!json) return null
  try {
    return parsePosition(JSON.parse(json), kind)
  } catch {
    return null
  }
}

export function createReadingOperations(deps: {
  readonly store: ReadingStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  function savedPosition(resourceId: string) {
    return deps.store.transaction((tx) => {
      const kind = readerKind(tx.resourceKind(resourceId))
      const row = kind ? tx.readPosition(resourceId) : null
      return {
        position: row && kind ? parseStored(row.json, kind) : null,
        edition: row?.edition ?? null
      }
    })
  }

  function savePosition(
    deviceId: string,
    resourceId: unknown,
    value: unknown,
    edition: unknown
  ): { kind: 'saved' | 'unchanged' } | { kind: 'rejected' | 'unresolved'; reason: string } {
    if (
      !isEdition(edition) ||
      typeof resourceId !== 'string' ||
      !resourceId ||
      resourceId.length > 64
    )
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      return deps.store.transaction((tx) => {
        const kind = readerKind(tx.resourceKind(resourceId))
        if (!kind) return { kind: 'rejected', reason: 'resource_missing' }
        const parsed = parsePosition(value, kind)
        if (!parsed) return { kind: 'rejected', reason: 'invalid_position' }
        const json = JSON.stringify(parsed)
        // Reopening at the same place is not a change worth syncing.
        const previous = tx.readPosition(resourceId)
        if (previous?.json === json && previous.edition === edition) return { kind: 'unchanged' }
        tx.writePosition(resourceId, json, edition, {
          deviceId,
          changeId: deps.newId(),
          at: deps.now().toISOString()
        })
        return { kind: 'saved' }
      })
    } catch (error) {
      if (isNewerRecord(error)) return { kind: 'rejected', reason: 'record_newer' }
      return { kind: 'unresolved', reason: 'storage_error' }
    }
  }

  return { position: (id: string) => savedPosition(id).position, savedPosition, savePosition }
}
