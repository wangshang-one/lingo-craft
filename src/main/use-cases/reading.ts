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
  readPosition(resourceId: string): string | null
  writePosition(resourceId: string, positionJson: string, meta: ReadingChangeMeta): void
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

// Reading positions (0083): where to reopen each resource. Last write wins on this
// computer; across computers the server's accepted version wins (0076 simple entity).
export function createReadingOperations(deps: {
  readonly store: ReadingStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  function position(resourceId: string): ReaderAnchor | null {
    return deps.store.transaction((tx) => {
      const kind = readerKind(tx.resourceKind(resourceId))
      return kind ? parseStored(tx.readPosition(resourceId), kind) : null
    })
  }

  function savePosition(
    deviceId: string,
    resourceId: unknown,
    value: unknown
  ): { kind: 'saved' | 'unchanged' } | { kind: 'rejected' | 'unresolved'; reason: string } {
    if (typeof resourceId !== 'string' || !resourceId || resourceId.length > 64)
      return { kind: 'rejected', reason: 'invalid_request' }
    try {
      return deps.store.transaction((tx) => {
        const kind = readerKind(tx.resourceKind(resourceId))
        if (!kind) return { kind: 'rejected', reason: 'resource_missing' }
        const parsed = parsePosition(value, kind)
        if (!parsed) return { kind: 'rejected', reason: 'invalid_position' }
        const json = JSON.stringify(parsed)
        // Reopening at the same place is not a change worth syncing.
        if (tx.readPosition(resourceId) === json) return { kind: 'unchanged' }
        tx.writePosition(resourceId, json, {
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

  return { position, savePosition }
}
