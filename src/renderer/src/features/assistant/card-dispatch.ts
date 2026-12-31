import type { ChatDispatchedWrite, ChatProposalDispatch } from '../../../../shared/contracts/chats'
import type { ExampleSaveRequest, ExampleSaveResult } from '../../../../shared/contracts/words'
import type { WordsApi } from '../../../../shared/contracts/words'
import type { NoteSaveResult, NotesApi, NotesStatus } from '../../../../shared/contracts/notes'
import type { OperationRequest } from '../../../../shared/contracts/operations'
import type { RecordDispatch } from './state'
import type { AiChangeProposal } from '../../../../shared/contracts/ai'
import type { WordSaveRequest } from '../../../../shared/contracts/words'

// A11: every write a proposal card sends goes through here. Its identities are
// stored with the conversation first; a write whose record could not be stored
// is not sent, and neither is one whose turn was stopped meanwhile.

// 0118: one item of a change card.
export type ChangeKind = AiChangeProposal['kind']
export type ChangeProblem =
  'already_saved' | 'not_saved' | 'not_found' | 'in_trash' | 'not_in_dictionary'
export interface ChangeItem {
  readonly key: string
  readonly failure?: string
  readonly undoFailure?: string
  readonly label: string
  readonly detail: string | null
  readonly selected: boolean
  // A problem that keeps the item from running; 'not_in_dictionary' is only shown.
  readonly problem: ChangeProblem | null
  readonly requestId: string
  readonly entry?: WordSaveRequest['entry']
  readonly entryId?: string
  readonly noteId?: string
  readonly revision?: string
  readonly exampleId?: string
  // Ran; `undone` after the card was undone.
  readonly done?: boolean
  readonly undone?: boolean
  // Found already done when it ran (e.g. the user removed the word meanwhile):
  // counted as done, but undo leaves it alone.
  readonly alreadyDone?: boolean
}

export interface CardWriteApi {
  readonly words: Pick<WordsApi, 'save' | 'unsave' | 'deleteExample' | 'saveExamples'>
  readonly notes: Pick<NotesApi, 'life' | 'save'>
}

export interface SendGate {
  readonly record: RecordDispatch
  // False once the turn was stopped or the connection changed (automatic runs).
  readonly canApply: () => boolean
}

// Why nothing was sent: the record was not stored, or the run was stopped.
export type SendBlocked = 'not_recorded' | 'stopped'

export function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  return Promise.race([work.catch(() => fallback), late]).finally(() => clearTimeout(timer))
}

// The assistant's side of RecordDispatch: true only once the conversation with
// the record is confirmed stored. Not stored when the library is unavailable,
// the proposal is no longer in this conversation, or the save failed or took
// longer than `waitMs`.
export async function storeDispatch(
  writes: readonly ChatDispatchedWrite[],
  deps: {
    readonly status: () => Promise<NotesStatus>
    // Puts the record on the proposal; false when it is not in this conversation.
    readonly apply: (dispatch: ChatProposalDispatch) => boolean
    readonly persist: () => Promise<boolean>
    readonly waitMs: number
  }
): Promise<boolean> {
  if (!writes.length) return false
  const status = await within(deps.status(), deps.waitMs, null)
  if (!status?.available) return false
  if (!deps.apply({ state: 'dispatched', libraryId: status.libraryId, writes })) return false
  return within(deps.persist(), deps.waitMs, false)
}

export const runnable = (item: ChangeItem) =>
  item.failure !== 'record_newer' &&
  item.failure !== 'note_not_found' &&
  item.selected &&
  !item.done &&
  (!item.problem || item.problem === 'not_in_dictionary')

// The identities a reopened conversation needs to look each write up.
export function dispatchedWrite(
  kind: ChangeKind,
  item: ChangeItem,
  entryId: string | null
): ChatDispatchedWrite {
  if (kind === 'add-words')
    return {
      kind: 'word-save',
      requestId: item.requestId,
      sourceId: item.entry?.source?.sourceId ?? null
    }
  if (kind === 'remove-words') return { kind: 'word-remove', entryId: item.entryId! }
  if (kind === 'delete-examples')
    return { kind: 'example-delete', entryId: entryId!, exampleId: item.exampleId! }
  return { kind: 'note-trash', noteId: item.noteId!, requestId: item.requestId }
}

async function recorded(
  gate: SendGate,
  proposalId: string,
  writes: readonly ChatDispatchedWrite[]
): Promise<boolean> {
  return gate.record(proposalId, writes).catch(() => false)
}

// One write: recorded first (when it belongs to a proposal), then sent.
export async function recordThenSend<T>(
  gate: SendGate,
  proposalId: string | undefined,
  writes: readonly ChatDispatchedWrite[],
  send: () => Promise<T>
): Promise<{ sent: true; result: T } | { sent: false; reason: SendBlocked }> {
  if (proposalId && !(await recorded(gate, proposalId, writes)))
    return { sent: false, reason: 'not_recorded' }
  if (!gate.canApply()) return { sent: false, reason: 'stopped' }
  return { sent: true, result: await send() }
}

// A note created, appended to or rewritten (note cards and edit-note cards).
export function sendNoteOperation(
  gate: SendGate,
  proposalId: string | undefined,
  request: OperationRequest,
  notes: Pick<NotesApi, 'save'>
) {
  const input = request.input as { noteId?: unknown } | null
  const noteId = typeof input?.noteId === 'string' ? input.noteId : null
  return recordThenSend(
    gate,
    proposalId,
    [
      {
        kind: 'note-operation',
        useCase: request.useCase as 'notes.create' | 'notes.update' | 'notes.append',
        requestId: request.requestId,
        ...(noteId ? { noteId } : {})
      }
    ],
    () =>
      notes
        .save(request)
        .catch((): NoteSaveResult => ({ kind: 'unresolved', reason: 'connection' }))
  )
}

export function sendExampleSave(
  gate: SendGate,
  proposalId: string | undefined,
  request: ExampleSaveRequest,
  words: Pick<WordsApi, 'saveExamples'>
) {
  return recordThenSend(
    gate,
    proposalId,
    [{ kind: 'examples-save', requestId: request.requestId }],
    () =>
      words.saveExamples(request).catch((): ExampleSaveResult => ({ ok: false, code: 'failed' }))
  )
}

export type ItemOutcome = { ok: true; update?: Partial<ChangeItem> } | { ok: false; code: string }

export async function runChangeItem(
  kind: ChangeKind,
  item: ChangeItem,
  api: CardWriteApi
): Promise<ItemOutcome> {
  if (kind === 'add-words') {
    const result = await api.words.save({ requestId: item.requestId, entry: item.entry! })
    return result.ok ? { ok: true, update: { entryId: result.entryId } } : result
  }
  if (kind === 'remove-words') {
    const result = await api.words.unsave(item.entryId!)
    // Already out of the list (removed meanwhile, or a lost reply): nothing to do,
    // and nothing for undo to put back.
    return result.ok
      ? { ok: true }
      : result.code === 'not_found'
        ? { ok: true, update: { alreadyDone: true } }
        : result
  }
  if (kind === 'delete-examples') {
    const result = await api.words.deleteExample(item.exampleId!)
    return result.ok || result.code === 'not_found' ? { ok: true } : result
  }
  const result = await api.notes.life({
    requestId: item.requestId,
    noteId: item.noteId!,
    revision: item.revision!,
    deleted: true
  })
  return result.ok ? { ok: true, update: { revision: result.revision } } : result
}

// A multi-item card: one record for all its writes (what ran before on a retry
// too), then the items one by one. It stops when the card is gone (another
// conversation was opened) or the run was stopped.
export async function sendChangeItems(
  card: {
    readonly kind: ChangeKind
    readonly proposalId: string
    readonly entryId: string | null
    readonly items: readonly ChangeItem[]
  },
  deps: {
    readonly gate: SendGate
    readonly api: CardWriteApi
    readonly live: () => boolean
    readonly done: (key: string, update: Partial<ChangeItem> | undefined) => void
  }
): Promise<{ error?: string; failures?: readonly { key: string; code: string }[] }> {
  const writes = card.items
    .filter((item) => item.done || runnable(item))
    .map((item) => dispatchedWrite(card.kind, item, card.entryId))
  if (!(await recorded(deps.gate, card.proposalId, writes))) return { error: 'not_recorded' }
  const failures: { key: string; code: string }[] = []
  let error: string | undefined
  for (const item of card.items) {
    if (!runnable(item)) continue
    if (!deps.live() || !deps.gate.canApply()) {
      error ??= 'stopped'
      break
    }
    const outcome = await runChangeItem(card.kind, item, deps.api).catch((): ItemOutcome => ({
      ok: false,
      code: 'failed'
    }))
    if (outcome.ok) deps.done(item.key, outcome.update)
    else {
      failures.push({ key: item.key, code: outcome.code })
      error ??= outcome.code
    }
  }
  return error ? { error, ...(failures.length ? { failures } : {}) } : {}
}
