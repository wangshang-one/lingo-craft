import { refuseNewer, failNewer } from './refusal'
import { parseAnchor } from '../modules/reader'
import {
  encounterIdentity,
  entryIdentity,
  excerptIdentity,
  isRecordId,
  isRequestId,
  parseEntryInput,
  parseSource,
  saveIdentity,
  WORD_LIMITS
} from '../modules/words'
import { parseExampleSave, parseExampleTarget, type EntryInput } from '../modules/words'
import type { ReaderAnchor } from '../../shared/contracts/reader'
import type {
  EntrySource,
  ExampleTarget,
  ExampleTargetResult,
  ExampleSaveResult,
  WordExample,
  WordsRequestOutcome
} from '../../shared/contracts/words'

// Saved words, excerpts and encounters (0086). Each user action is one short
// transaction (0075). Retrying an action with the same request ID changes nothing:
// excerpt and encounter IDs are derived from it, and the entry ID of a JMdict word
// is derived from the library and the JMdict number.

export interface WordsChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

export interface EntryRow {
  readonly id: string
  readonly language: string
  readonly headword: string
  readonly reading: string
  readonly sourceJson: string | null
  readonly createdAt: string
}

export interface ExcerptRow {
  readonly id: string
  readonly resourceId: string
  readonly assetId: string
  readonly assetSize: number
  readonly anchorJson: string
  readonly text: string
  readonly createdAt: string
}

export interface WordsTransaction {
  findEntry(id: string): EntryRow | null
  insertEntry(row: EntryRow, meta: WordsChangeMeta): void
  findSave(id: string): { readonly deleted: boolean } | null
  putSave(
    id: string,
    entryId: string,
    savedAt: string,
    deleted: boolean,
    meta: WordsChangeMeta
  ): void
  // Each returns false when a record with that ID already exists.
  insertExcerpt(row: ExcerptRow, meta: WordsChangeMeta): boolean
  insertEncounter(
    row: { id: string; entryId: string; excerptId: string; createdAt: string },
    meta: WordsChangeMeta
  ): boolean
  listSaved(
    limit: number,
    query?: string
  ): readonly { entry: EntryRow; savedAt: string; encounters: number }[]
  encountersOf(
    entryId: string,
    limit: number
  ): readonly { encounterId: string; createdAt: string; excerpt: ExcerptRow }[]
  listExcerpts(limit: number): readonly ExcerptRow[]
  activeSaves(ids: readonly string[]): readonly string[]
  listExamples(entryId: string): readonly WordExample[]
  insertExample(row: WordExample, meta: WordsChangeMeta): void
  deleteExample(id: string, meta: WordsChangeMeta): boolean
  exampleReceipt(key: string): { intent: string; result: string } | null
  putExampleReceipt(key: string, intent: string, result: string, meta: WordsChangeMeta): void
}

export interface WordsStore {
  transaction<T>(work: (tx: WordsTransaction) => T): T
}

export interface WordsCaller {
  readonly libraryId: string
  readonly deviceId: string
}

export interface Entry {
  readonly entryId: string
  readonly headword: string
  readonly reading: string
  readonly source: EntrySource | null
}

export interface Excerpt {
  readonly excerptId: string
  readonly resourceId: string
  readonly assetId: string
  readonly assetSize: number
  readonly anchor: ReaderAnchor
  readonly text: string
  readonly createdAt: string
}

const LIST_LIMIT = 1000
const ENCOUNTER_LIMIT = 200
const EXCERPT_LIMIT = 200

function toEntry(row: EntryRow): Entry {
  let source: EntrySource | null = null
  if (row.sourceJson) {
    try {
      source = parseSource(JSON.parse(row.sourceJson)) ?? null
    } catch {
      source = null
    }
  }
  return { entryId: row.id, headword: row.headword, reading: row.reading, source }
}

// Excerpts from other computers or newer versions may not parse: they are skipped.
function toExcerpt(row: ExcerptRow): Excerpt | null {
  let anchor: ReaderAnchor | null = null
  try {
    anchor = parseAnchor(JSON.parse(row.anchorJson))
  } catch {
    anchor = null
  }
  if (!anchor) return null
  return {
    excerptId: row.id,
    resourceId: row.resourceId,
    assetId: row.assetId,
    assetSize: row.assetSize,
    anchor,
    text: row.text,
    createdAt: row.createdAt
  }
}

function parseExcerptInput(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const { resourceId, assetId, assetSize, anchor } = value as Record<string, unknown>
  if (!isRecordId(resourceId) || !isRecordId(assetId)) return null
  if (!Number.isSafeInteger(assetSize) || (assetSize as number) < 0) return null
  const parsed = parseAnchor(anchor)
  if (!parsed || parsed.kind !== 'pdf-text' || parsed.text.length > WORD_LIMITS.excerptText)
    return null
  return { resourceId, assetId, assetSize: assetSize as number, anchor: parsed }
}

export function createWordOperations(deps: {
  readonly store: WordsStore
  readonly newId: () => string
  readonly now: () => Date
  // A UUID-shaped ID derived from the parts (same parts, same ID everywhere).
  readonly stableId: (parts: readonly string[]) => string
}) {
  const meta = (caller: WordsCaller, at: string): WordsChangeMeta => ({
    deviceId: caller.deviceId,
    changeId: deps.newId(),
    at
  })

  function ensureEntry(
    tx: WordsTransaction,
    entry: EntryInput,
    entryId: string,
    caller: WordsCaller,
    at: string
  ): void {
    if (!tx.findEntry(entryId))
      tx.insertEntry(
        {
          id: entryId,
          language: entry.language,
          headword: entry.headword,
          reading: entry.reading,
          sourceJson: entry.source ? JSON.stringify(entry.source) : null,
          createdAt: at
        },
        meta(caller, at)
      )
  }
  function keepWord(tx: WordsTransaction, entryId: string, caller: WordsCaller, at: string): void {
    const saveId = deps.stableId(saveIdentity(entryId))
    const saved = tx.findSave(saveId)
    if (!saved || saved.deleted) tx.putSave(saveId, entryId, at, false, meta(caller, at))
  }
  function exampleTargetIn(
    tx: WordsTransaction,
    caller: WordsCaller,
    target: ExampleTarget
  ): Extract<ExampleTargetResult, { ok: true }> | null {
    const entryId =
      target.kind === 'entry'
        ? target.entryId
        : deps.stableId(entryIdentity(caller.libraryId, target.entry.source!))
    const entry = tx.findEntry(entryId)
    if (!entry && target.kind === 'entry') return null
    const word = entry ?? (target.kind === 'dictionary' ? target.entry : null)!
    const save = tx.findSave(deps.stableId(saveIdentity(entryId)))
    return {
      ok: true,
      entryId,
      headword: word.headword,
      reading: word.reading,
      saved: !!save && !save.deleted,
      examples: tx.listExamples(entryId)
    }
  }

  function exampleTarget(caller: WordsCaller, input: unknown): ExampleTargetResult {
    const target = parseExampleTarget(input)
    if (!target) return { ok: false, code: 'invalid_request' }
    return deps.store.transaction(
      (tx) => exampleTargetIn(tx, caller, target) ?? { ok: false, code: 'not_found' }
    )
  }

  function saveExamples(caller: WordsCaller, input: unknown): ExampleSaveResult {
    const request = parseExampleSave(input)
    if (!request) return { ok: false, code: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const key = `word-examples:${caller.libraryId}:${request.requestId}`
      const intent = JSON.stringify(request)
      const receipt = tx.exampleReceipt(key)
      if (receipt)
        return receipt.intent === intent
          ? (JSON.parse(receipt.result) as ExampleSaveResult)
          : { ok: false, code: 'request_conflict' }
      const target = exampleTargetIn(tx, caller, request.target)
      if (!target) return { ok: false, code: 'not_found' }
      const at = deps.now().toISOString()
      if (request.target.kind === 'dictionary')
        ensureEntry(tx, request.target.entry, target.entryId, caller, at)
      if (request.addToWords) keepWord(tx, target.entryId, caller, at)
      const existing = new Set(target.examples.map((item) => item.ja.normalize('NFC').trim()))
      const exampleIds: string[] = []
      for (const candidate of request.examples) {
        if (existing.has(candidate.ja)) continue
        const id = deps.newId()
        tx.insertExample(
          {
            ...candidate,
            id,
            entryId: target.entryId,
            source: 'ai',
            model: request.model,
            createdAt: at
          },
          meta(caller, at)
        )
        existing.add(candidate.ja)
        exampleIds.push(id)
      }
      const result: ExampleSaveResult = {
        ok: true,
        entryId: target.entryId,
        exampleIds,
        savedCount: exampleIds.length,
        duplicateCount: request.examples.length - exampleIds.length
      }
      tx.putExampleReceipt(key, intent, JSON.stringify(result), meta(caller, at))
      return result
    })
  }

  // A11: whether an earlier write with this fixed request ID took effect, for a
  // conversation reopened after its reply was lost. Read only: it never writes.
  // An example save is decided by its receipt (stored in the same transaction);
  // a word save by the entry and list row the save would have created.
  function requestOutcome(caller: WordsCaller, input: unknown): WordsRequestOutcome {
    const { kind, requestId, sourceId } = (input ?? {}) as Record<string, unknown>
    if (!isRequestId(requestId)) return { ok: false, code: 'invalid_request' }
    if (kind === 'examples')
      return deps.store.transaction((tx): WordsRequestOutcome => {
        const receipt = tx.exampleReceipt(`word-examples:${caller.libraryId}:${requestId}`)
        if (!receipt) return { ok: true, outcome: 'not_applied' }
        const stored = JSON.parse(receipt.result) as ExampleSaveResult
        return { ok: true, outcome: stored.ok ? 'applied' : 'unknown' }
      })
    const linked = Number.isSafeInteger(sourceId) && (sourceId as number) > 0
    if (kind !== 'save' || (sourceId !== null && !linked))
      return { ok: false, code: 'invalid_request' }
    return deps.store.transaction((tx): WordsRequestOutcome => {
      // A word without a dictionary link has an entry of its own, named by the
      // request: it exists only if that save committed.
      if (!linked) {
        const entryId = deps.stableId(['entry', caller.libraryId, 'request', requestId])
        return { ok: true, outcome: tx.findEntry(entryId) ? 'applied' : 'not_applied' }
      }
      // A dictionary word shares its entry with every save of that word: in the
      // list means done; no entry at all means the save never committed.
      const entryId = deps.stableId(
        entryIdentity(caller.libraryId, {
          kind: 'jmdict',
          sourceId: sourceId as number,
          packDigest: ''
        })
      )
      const save = tx.findSave(deps.stableId(saveIdentity(entryId)))
      if (save && !save.deleted) return { ok: true, outcome: 'applied' }
      return { ok: true, outcome: tx.findEntry(entryId) ? 'unknown' : 'not_applied' }
    })
  }

  function deleteExample(caller: WordsCaller, id: unknown) {
    if (!isRecordId(id)) return { ok: false as const, code: 'invalid_request' as const }
    return deps.store.transaction((tx) =>
      tx.deleteExample(id, meta(caller, deps.now().toISOString()))
        ? { ok: true as const }
        : { ok: false as const, code: 'not_found' as const }
    )
  }

  function keepExcerpt(
    tx: WordsTransaction,
    caller: WordsCaller,
    requestId: string,
    excerpt: NonNullable<ReturnType<typeof parseExcerptInput>>,
    at: string
  ): string {
    const id = deps.stableId(excerptIdentity(caller.libraryId, requestId))
    tx.insertExcerpt(
      {
        id,
        resourceId: excerpt.resourceId,
        assetId: excerpt.assetId,
        assetSize: excerpt.assetSize,
        anchorJson: JSON.stringify(excerpt.anchor),
        text: excerpt.anchor.text,
        createdAt: at
      },
      meta(caller, at)
    )
    return id
  }

  // Adds a word to the word list (creating its entry if needed), and records where
  // it was met when an excerpt is given.
  function save(
    caller: WordsCaller,
    input: unknown
  ): { kind: 'saved'; entryId: string } | { kind: 'rejected'; reason: string } {
    const { requestId, entry, excerpt } = (input ?? {}) as Record<string, unknown>
    if (!isRequestId(requestId)) return { kind: 'rejected', reason: 'invalid_request' }
    const parsed = parseEntryInput(entry)
    const kept = excerpt === undefined ? null : parseExcerptInput(excerpt)
    if (!parsed || (excerpt !== undefined && !kept))
      return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const at = deps.now().toISOString()
      const entryId = parsed.source
        ? deps.stableId(entryIdentity(caller.libraryId, parsed.source))
        : deps.stableId(['entry', caller.libraryId, 'request', requestId])
      ensureEntry(tx, parsed, entryId, caller, at)
      keepWord(tx, entryId, caller, at)
      if (kept) {
        const excerptId = keepExcerpt(tx, caller, requestId, kept, at)
        tx.insertEncounter(
          {
            id: deps.stableId(encounterIdentity(caller.libraryId, requestId)),
            entryId,
            excerptId,
            createdAt: at
          },
          meta(caller, at)
        )
      }
      return { kind: 'saved', entryId }
    })
  }

  // Removes a word from the list. The entry, excerpts and encounters stay (0061).
  function unsave(
    caller: WordsCaller,
    entryId: unknown
  ): { kind: 'removed' } | { kind: 'rejected'; reason: string } {
    if (!isRecordId(entryId)) return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      const saveId = deps.stableId(saveIdentity(entryId))
      const current = tx.findSave(saveId)
      if (!current || current.deleted) return { kind: 'rejected', reason: 'not_found' }
      const at = deps.now().toISOString()
      tx.putSave(saveId, entryId, at, true, meta(caller, at))
      return { kind: 'removed' }
    })
  }

  // 0118: puts a removed word back in the list: the same entry, with its
  // examples and encounters (undoing a removal; a new save could not, for an
  // entry not mapped to the dictionary).
  function restore(
    caller: WordsCaller,
    entryId: unknown
  ): { kind: 'restored' } | { kind: 'rejected'; reason: string } {
    if (!isRecordId(entryId)) return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => {
      if (!tx.findEntry(entryId)) return { kind: 'rejected', reason: 'not_found' }
      const at = deps.now().toISOString()
      keepWord(tx, entryId, caller, at)
      return { kind: 'restored' }
    })
  }

  function saveExcerpt(
    caller: WordsCaller,
    requestId: unknown,
    excerpt: unknown
  ): { kind: 'saved'; excerptId: string } | { kind: 'rejected'; reason: string } {
    const kept = parseExcerptInput(excerpt)
    if (!isRequestId(requestId) || !kept) return { kind: 'rejected', reason: 'invalid_request' }
    return deps.store.transaction((tx) => ({
      kind: 'saved',
      excerptId: keepExcerpt(tx, caller, requestId, kept, deps.now().toISOString())
    }))
  }

  function list(query = '') {
    if (typeof query !== 'string' || query.length > 200) return []
    return deps.store.transaction((tx) =>
      tx.listSaved(LIST_LIMIT, query.trim()).map((row) => ({
        ...toEntry(row.entry),
        savedAt: row.savedAt,
        encounters: row.encounters
      }))
    )
  }

  function detail(entryId: unknown) {
    if (!isRecordId(entryId)) return null
    return deps.store.transaction((tx) => {
      const row = tx.findEntry(entryId)
      if (!row) return null
      const save = tx.findSave(deps.stableId(saveIdentity(entryId)))
      return {
        ...toEntry(row),
        saved: !!save && !save.deleted,
        examples: tx.listExamples(entryId),
        encounters: tx
          .encountersOf(entryId, ENCOUNTER_LIMIT)
          .map((item) => {
            const excerpt = toExcerpt(item.excerpt)
            return excerpt
              ? { ...excerpt, encounterId: item.encounterId, createdAt: item.createdAt }
              : null
          })
          .filter((item) => item !== null)
      }
    })
  }

  function excerpts() {
    return deps.store.transaction((tx) =>
      tx
        .listExcerpts(EXCERPT_LIMIT)
        .map(toExcerpt)
        .filter((item) => item !== null)
    )
  }

  // Which JMdict numbers are in the word list (for the dictionary page's stars).
  function savedSources(
    caller: WordsCaller,
    sourceIds: unknown
  ): { sourceId: number; entryId: string }[] {
    if (!Array.isArray(sourceIds) || sourceIds.length > 200) return []
    const numbers = sourceIds.filter(
      (value): value is number => Number.isSafeInteger(value) && (value as number) > 0
    )
    const bySave = new Map(
      numbers.map((sourceId) => {
        const entryId = deps.stableId(
          entryIdentity(caller.libraryId, { kind: 'jmdict', sourceId, packDigest: '' })
        )
        return [deps.stableId(saveIdentity(entryId)), { sourceId, entryId }] as const
      })
    )
    return deps.store.transaction((tx) =>
      tx.activeSaves([...bySave.keys()]).map((id) => bySave.get(id)!)
    )
  }

  return {
    save: refuseNewer(save),
    unsave: refuseNewer(unsave),
    restore: refuseNewer(restore),
    saveExcerpt: refuseNewer(saveExcerpt),
    list,
    detail,
    excerpts,
    savedSources,
    exampleTarget,
    saveExamples: failNewer(saveExamples),
    requestOutcome,
    deleteExample: failNewer(deleteExample)
  }
}
