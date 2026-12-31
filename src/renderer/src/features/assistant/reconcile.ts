import type {
  ChatDispatchedWrite,
  ChatProposalDispatch,
  ChatProposalStatus
} from '../../../../shared/contracts/chats'
import type { NotesApi } from '../../../../shared/contracts/notes'
import type { WordsApi } from '../../../../shared/contracts/words'
import { withoutSettledDispatches, type AssistantMessage } from './state'

// A11: when a saved conversation is reopened (also after a restart), writes the
// assistant proposed that were sent but never answered are looked up by their
// fixed identities. Every call here only reads: none writes, changes a use time
// or starts a cleanup. A lookup that cannot decide leaves the receipt unknown.

export type WriteOutcome = 'applied' | 'not_applied' | 'unknown'

export interface ReconcileApi {
  readonly words: Pick<WordsApi, 'requestOutcome' | 'detail'>
  readonly notes: Pick<NotesApi, 'requestOutcome' | 'lifeOutcome' | 'details' | 'status'>
}

export interface PendingDispatch {
  readonly messageIndex: number
  readonly proposalIndex: number
  readonly dispatch: ChatProposalDispatch
}

export interface ReconciledProposal {
  readonly messageIndex: number
  readonly proposalIndex: number
  readonly status: ChatProposalStatus
}

// Records still waiting for an outcome: the status is unknown (or missing).
export function pendingDispatches(messages: readonly AssistantMessage[]): PendingDispatch[] {
  return messages.flatMap((message, messageIndex) =>
    (message.proposalDispatches ?? []).flatMap((dispatch, proposalIndex) => {
      const status = message.proposalStatuses?.[proposalIndex] ?? null
      return dispatch && (status === null || status === 'outcome_unknown')
        ? [{ messageIndex, proposalIndex, dispatch }]
        : []
    })
  )
}

export async function lookUpWrite(
  write: ChatDispatchedWrite,
  api: ReconcileApi
): Promise<WriteOutcome> {
  if (write.kind === 'word-save' || write.kind === 'examples-save') {
    const found = await api.words.requestOutcome(
      write.kind === 'word-save'
        ? { kind: 'save', requestId: write.requestId, sourceId: write.sourceId }
        : { kind: 'examples', requestId: write.requestId }
    )
    return found.ok ? found.outcome : 'unknown'
  }
  if (write.kind === 'word-remove' || write.kind === 'example-delete') {
    const found = await api.words.detail(write.entryId)
    // The word itself is gone: nothing is left to remove (as when the write ran).
    if (!found.ok) return found.code === 'not_found' ? 'applied' : 'unknown'
    if (write.kind === 'word-remove') return found.word.saved ? 'not_applied' : 'applied'
    return found.word.examples.some((example) => example.id === write.exampleId)
      ? 'not_applied'
      : 'applied'
  }
  if (write.kind === 'note-trash') {
    const found = await api.notes.lifeOutcome(write.requestId)
    if (found.kind === 'found') return found.result.ok ? 'applied' : 'not_applied'
    if (found.kind !== 'not_found') return 'unknown'
    return neverCommitted(write.noteId, api)
  }
  const found = await api.notes.requestOutcome(write.useCase, write.requestId)
  if (found.kind === 'committed') return 'applied'
  if (found.kind === 'not_committed') return 'not_applied'
  if (found.kind !== 'not_found' || !write.noteId) return 'unknown'
  return neverCommitted(write.noteId, api)
}

// A receipt is removed only together with its note (deleted forever). With the
// note still there, a missing receipt proves the request never committed;
// without it (or a new note, whose ID is not known), the outcome stays unknown.
async function neverCommitted(noteId: string, api: ReconcileApi): Promise<WriteOutcome> {
  const note = await api.notes.details(noteId)
  return note.kind === 'found' ? 'not_applied' : 'unknown'
}

// All took effect: completed; none: failed; some: partially completed. One
// write that cannot be decided keeps the whole proposal unknown.
export function combinedStatus(outcomes: readonly WriteOutcome[]): ChatProposalStatus {
  if (!outcomes.length || outcomes.includes('unknown')) return 'outcome_unknown'
  if (outcomes.every((outcome) => outcome === 'applied')) return 'completed'
  if (outcomes.every((outcome) => outcome === 'not_applied')) return 'failed'
  return 'partially_completed'
}

export async function reconcileDispatches(
  messages: readonly AssistantMessage[],
  api: ReconcileApi
): Promise<ReconciledProposal[]> {
  const pending = pendingDispatches(messages)
  if (!pending.length) return []
  // Another library cannot answer for these writes: they stay unknown.
  const status = await api.notes.status().catch(() => null)
  const libraryId = status?.available ? status.libraryId : null
  const reconciled: ReconciledProposal[] = []
  for (const { messageIndex, proposalIndex, dispatch } of pending) {
    if (dispatch.libraryId !== libraryId) continue
    const outcomes: WriteOutcome[] = []
    for (const write of dispatch.writes)
      outcomes.push(await lookUpWrite(write, api).catch((): WriteOutcome => 'unknown'))
    const decided = combinedStatus(outcomes)
    if (decided !== 'outcome_unknown')
      reconciled.push({ messageIndex, proposalIndex, status: decided })
  }
  return reconciled
}

// Decided receipts replace the unknown ones; their records are no longer needed.
export function applyReconciled(
  messages: readonly AssistantMessage[],
  reconciled: readonly ReconciledProposal[]
): AssistantMessage[] {
  return messages.map((message, messageIndex) => {
    const mine = reconciled.filter((item) => item.messageIndex === messageIndex)
    if (!mine.length) return message
    const count = message.proposals?.length ?? 0
    const proposalStatuses = Array.from(
      { length: count },
      (_, index) =>
        mine.find((item) => item.proposalIndex === index)?.status ??
        message.proposalStatuses?.[index] ??
        null
    )
    return withoutSettledDispatches({ ...message, proposalStatuses })
  })
}
