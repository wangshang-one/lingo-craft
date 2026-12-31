import { useRef, useState } from 'react'
import { useI18n } from '@/i18n'
import type {
  AiChatTurn,
  AiContext,
  AiNoteProposal,
  AiProposalStatus
} from '../../../../shared/contracts/ai'
import type { NoteRecord, NoteSaveResult } from '../../../../shared/contracts/notes'
import type { OperationRequest } from '../../../../shared/contracts/operations'
import type { AssistantMessage, RecordDispatch } from './state'
import { sendNoteOperation } from './card-dispatch'
import { noteFragment, noteSections } from './note-markdown'

export interface NoteCardState {
  id: string
  requestId: string
  messageId: string
  proposalId?: string
  title: string
  readonly originalTitle: string
  readonly originalSections: readonly string[]
  model: string
  sections: { text: string; selected: boolean }[]
  contexts: readonly AiContext[]
  targetId: string | null
  target: NoteRecord | null
  targetVersion: number
  loading: boolean
  phase: 'pending' | 'saving' | 'saved' | 'failed' | 'changed' | 'discarded' | 'undoing' | 'undone'
  operationStatus?: AiProposalStatus
  submitted?: OperationRequest
  error?: string
  result?: Extract<NoteSaveResult, { kind: 'committed' }>
  // 0118: saved without asking (the setting is on); such a card can be undone.
  auto?: boolean
}
// A11: as for example cards (see useExampleCards).
export function useNoteCards(deps: {
  readonly dispatching: RecordDispatch
  readonly forgetDispatch: (proposalId: string) => void
}) {
  const { t, locale } = useI18n()
  const latest = useRef(deps)
  latest.current = deps
  const [cards, setCards] = useState<NoteCardState[]>([])
  const current = useRef(cards)
  const [revision, setRevision] = useState(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const editing = useRef(editingId)
  const [focusCard, setFocusCard] = useState<string | null>(null)
  const changed = () => setRevision((value) => value + 1)
  function patch(id: string, work: (card: NoteCardState) => NoteCardState) {
    current.current = current.current.map((card) => (card.id === id ? work(card) : card))
    setCards(current.current)
  }
  async function target(id: string, targetId: string | null, reload = false): Promise<void> {
    const old = current.current.find((card) => card.id === id)
    if (!old || ['saving', 'saved', 'discarded'].includes(old.phase) || (old.submitted && !reload))
      return
    const version = old.targetVersion + 1
    patch(id, (card) => ({
      ...card,
      targetId,
      target: null,
      loading: !!targetId,
      targetVersion: version,
      phase: 'pending',
      error: undefined,
      submitted: undefined,
      requestId: reload ? crypto.randomUUID() : card.requestId
    }))
    if (!targetId) return
    const result = await window.notes.read(targetId).catch(() => null)
    patch(id, (card) =>
      card.targetVersion !== version
        ? card
        : {
            ...card,
            loading: false,
            target: result?.kind === 'found' && result.editable ? result.note : null,
            error:
              result?.kind === 'found'
                ? result.editable
                  ? undefined
                  : 'read_only'
                : result?.kind === 'missing'
                  ? 'note_not_found'
                  : 'database_unavailable'
          }
    )
  }
  async function propose(
    message: AssistantMessage,
    history: readonly AiChatTurn[],
    proposal?: AiNoteProposal,
    proposalId?: string,
    // 0118: save at once (the setting is on).
    auto = false,
    canApply = () => true
  ): Promise<AiProposalStatus> {
    const existing = current.current.find(
      (card) =>
        card.messageId === message.id &&
        (proposalId ? card.proposalId === proposalId : !['saved', 'discarded'].includes(card.phase))
    )
    if (existing) {
      setFocusCard(existing.id)
      return existing.phase === 'saved' ? 'completed' : 'awaiting_user_confirmation'
    }
    const contexts =
      [...history].reverse().find((turn) => turn.role === 'user' && turn.contexts?.length)
        ?.contexts ?? []
    const text =
      proposal?.text ??
      (message.examples
        ? message.examples.examples
            .map((item) => `${item.ja}\n\n${item.reading}\n\n${item.zh}`)
            .join('\n\n')
        : message.content)
    const sections = noteSections(text)
    if (!sections.length) return 'failed'
    const id = crypto.randomUUID()
    const title =
      proposal?.title ||
      (contexts.length
        ? `${t('assistantAnalyze')}：${contexts[0].text}`
        : sections[0].text.replace(/^#+\s*/, '')
      ).slice(0, 100)
    const card: NoteCardState = {
      id,
      requestId: id,
      messageId: message.id,
      proposalId,
      title,
      originalTitle: title,
      originalSections: sections.map((section) => section.text),
      model: message.model ?? 'unknown',
      sections,
      contexts,
      targetId: null,
      target: null,
      targetVersion: 0,
      loading: false,
      phase: 'pending',
      ...(auto ? { auto } : {})
    }
    current.current = [...current.current, card]
    setCards(current.current)
    setFocusCard(id)
    if (proposal?.noteId) await target(id, proposal.noteId)
    const resolved = current.current.find((item) => item.id === id)
    if (auto && proposal?.noteId && resolved?.targetId === proposal.noteId && !resolved.target)
      return 'failed'
    return auto
      ? ((await confirm(id, canApply)) ?? 'awaiting_user_confirmation')
      : 'awaiting_user_confirmation'
  }
  async function confirm(id: string, canApply = () => true): Promise<AiProposalStatus | undefined> {
    const card = current.current.find((item) => item.id === id)
    if (
      !canApply() ||
      card?.error === 'record_newer' ||
      card?.error === 'note_not_found' ||
      !card ||
      !['pending', 'failed'].includes(card.phase) ||
      card.loading ||
      (card.targetId && (editing.current === card.targetId || !card.target))
    )
      return
    let request = card.submitted
    if (!request) {
      const text = card.sections
        .filter((section) => section.selected)
        .map((section) => section.text)
        .join('\n\n')
      if (!text.trim() || text.length > 100_000 || (!card.targetId && !card.title.trim())) return
      const status = await window.notes.status().catch(() => null)
      if (!status?.available) {
        patch(id, (c) => ({
          ...c,
          phase: 'failed',
          error: 'database_unavailable',
          operationStatus: 'failed'
        }))
        return 'failed'
      }
      // Reserve before any further await, and retain the exact fragment/IDs on retry.
      const bodyJson = noteFragment({
        text,
        contexts: card.contexts,
        libraryId: status.libraryId,
        append: !!card.targetId,
        sourceLabel: t('noteCardSource'),
        provenance: t('noteCardProvenance', {
          model: card.model,
          date: new Date().toLocaleDateString(locale)
        })
      })
      request = {
        contractVersion: 1,
        libraryId: status.libraryId,
        requestId: card.requestId,
        useCaseVersion: 1,
        useCase: card.targetId ? 'notes.append' : 'notes.create',
        input: card.targetId
          ? {
              contractVersion: 1,
              libraryId: status.libraryId,
              noteId: card.targetId,
              expectedRevision: card.target!.revision,
              bodyJson
            }
          : { contractVersion: 1, libraryId: status.libraryId, title: card.title.trim(), bodyJson }
      }
    }
    // A double click or a target change while status was loading cannot dispatch twice.
    const live = current.current.find((item) => item.id === id)
    if (
      !canApply() ||
      !live ||
      live !== card ||
      !['pending', 'failed'].includes(live.phase) ||
      live.targetVersion !== card.targetVersion
    )
      return
    patch(id, (c) => ({ ...c, submitted: request, phase: 'saving', error: undefined }))
    // A11: the fixed request ID is stored with the conversation before sending;
    // without that record, or once the run was stopped, nothing is sent.
    const sent = await sendNoteOperation(
      { record: latest.current.dispatching, canApply },
      card.proposalId,
      request,
      window.notes
    )
    if (!sent.sent) {
      patch(id, (c) => ({ ...c, phase: 'failed', error: sent.reason, operationStatus: 'failed' }))
      return 'failed'
    }
    const result = sent.result
    const operationStatus =
      result.kind === 'committed'
        ? 'completed'
        : result.kind === 'unresolved'
          ? 'outcome_unknown'
          : 'failed'
    if (result.kind === 'committed') changed()
    patch(id, (c) =>
      result.kind === 'committed'
        ? { ...c, phase: 'saved', result, operationStatus }
        : {
            ...c,
            phase:
              result.kind === 'not_committed' && result.reason === 'revision_conflict'
                ? 'changed'
                : 'failed',
            error: result.reason,
            operationStatus,
            submitted:
              result.kind === 'rejected' && result.reason === 'target_editing' ? undefined : request
          }
    )
    return operationStatus
  }
  // 0118: an automatic save is undone: a new note goes to the trash, an append
  // puts back the body it replaced (refused when the note changed since).
  async function undo(id: string): Promise<void> {
    const card = current.current.find((item) => item.id === id)
    if (
      !card?.auto ||
      card.error === 'note_not_found' ||
      card.error === 'record_newer' ||
      card.phase !== 'saved' ||
      !card.result
    )
      return
    const result = card.result
    if (editing.current === result.noteId) {
      patch(id, (c) => ({ ...c, error: 'target_editing' }))
      return
    }
    if (card.proposalId) latest.current.forgetDispatch(card.proposalId)
    patch(id, (c) => ({ ...c, phase: 'undoing', error: undefined }))
    let error: string | undefined
    if (!card.targetId) {
      const outcome = await window.notes
        .life({
          requestId: crypto.randomUUID(),
          noteId: result.noteId,
          revision: result.revision,
          deleted: true
        })
        .catch(() => null)
      if (!outcome?.ok)
        error =
          outcome?.code === 'missing'
            ? 'note_not_found'
            : outcome?.code === 'record_newer'
              ? 'record_newer'
              : outcome?.code === 'conflict'
                ? 'undo_changed'
                : 'undo_failed'
    } else {
      const outcome = await window.notes
        .save({
          contractVersion: 1,
          libraryId: card.target!.libraryId,
          requestId: crypto.randomUUID(),
          useCaseVersion: 1,
          useCase: 'notes.update',
          input: {
            contractVersion: 1,
            libraryId: card.target!.libraryId,
            noteId: result.noteId,
            changes: {
              body: { expectedRevision: result.bodyRevision, json: card.target!.bodyJson }
            }
          }
        })
        .catch((): NoteSaveResult => ({ kind: 'unresolved', reason: 'connection' }))
      if (outcome.kind !== 'committed')
        error =
          outcome.reason === 'record_newer' || outcome.reason === 'note_not_found'
            ? outcome.reason
            : outcome.kind === 'not_committed' && outcome.reason === 'revision_conflict'
              ? 'undo_changed'
              : 'undo_failed'
    }
    changed()
    patch(id, (c) => (error ? { ...c, phase: 'saved', error } : { ...c, phase: 'undone' }))
  }
  return {
    cards,
    liveCards: () => current.current,
    revision,
    changed,
    undo,
    editingId,
    focusCard,
    target,
    propose,
    confirm,
    // 0118: change cards check the note open in the editor too.
    isEditing: (id: string) => editing.current === id,
    setEditing: (id: string | null) => {
      editing.current = id
      setEditingId(id)
    },
    pendingCount: cards.filter((card) => ['pending', 'failed', 'changed'].includes(card.phase))
      .length,
    patchDraft: (id: string, work: (card: NoteCardState) => NoteCardState) =>
      patch(id, (card) =>
        !card.submitted && ['pending', 'failed'].includes(card.phase) ? work(card) : card
      ),
    discard: (id: string) =>
      patch(id, (card) =>
        ['pending', 'failed', 'changed'].includes(card.phase)
          ? { ...card, phase: 'discarded' }
          : card
      ),
    clear: () => {
      current.current = []
      setCards([])
      setFocusCard(null)
    }
  }
}
