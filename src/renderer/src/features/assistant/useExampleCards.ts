import { useEffect, useRef, useState } from 'react'
import type { AiChatTurn, AiProposalStatus } from '../../../../shared/contracts/ai'
import type { ExampleSaveResult, ExampleTarget } from '../../../../shared/contracts/words'
import type { AssistantMessage, RecordDispatch } from './state'
import { sendExampleSave } from './card-dispatch'
import {
  defaultExampleTarget,
  duplicateExample,
  exampleCardRequest,
  type ExampleCardItem,
  type ExampleCardState
} from './example-card'

// Card drafts and submitted request identities live beside the conversation, so
// folding the floating window never loses edits or starts a second save.
// A11: `dispatching` stores the request's identity before it is sent (false:
// not stored, so nothing is sent); `forgetDispatch` drops it once undo starts.
export function useExampleCards(deps: {
  readonly dispatching: RecordDispatch
  readonly forgetDispatch: (proposalId: string) => void
}) {
  const latest = useRef(deps)
  latest.current = deps
  const [cards, setCards] = useState<ExampleCardState[]>([])
  const [revision, setRevision] = useState(0)
  const changed = () => setRevision((value) => value + 1)
  const current = useRef(cards)
  const [focusCard, setFocusCard] = useState<string | null>(null)
  function change(work: (cards: ExampleCardState[]) => ExampleCardState[]): void {
    current.current = work(current.current)
    setCards(current.current)
  }
  const patch = (id: string, work: (card: ExampleCardState) => ExampleCardState) =>
    change((all) => all.map((card) => (card.id === id ? work(card) : card)))
  async function target(id: string, selected: ExampleTarget): Promise<void> {
    const card = current.current.find((item) => item.id === id)
    if (
      !card ||
      card.submitted ||
      card.phase === 'saving' ||
      card.phase === 'saved' ||
      card.phase === 'discarded'
    )
      return
    const version = card.targetVersion + 1
    patch(id, (value) => ({
      ...value,
      target: selected,
      targetVersion: version,
      loading: true,
      targetInfo: null,
      phase: 'pending',
      error: undefined
    }))
    const result = await window.words
      .exampleTarget(selected)
      .catch(() => ({ ok: false, code: 'database_unavailable' }) as const)
    patch(id, (value) => {
      if (value.targetVersion !== version) return value
      const next = { ...value, targetInfo: result, loading: false }
      return {
        ...next,
        items: next.items.map((item) => ({
          ...item,
          selected: duplicateExample(next, item.ja)
            ? false
            : item.selectionTouched
              ? item.selected
              : true
        }))
      }
    })
  }
  async function propose(
    message: AssistantMessage,
    history: readonly AiChatTurn[],
    targetOverride?: ExampleTarget,
    proposalId?: string,
    // 0118: save at once when the target is known (the setting is on).
    auto = false,
    canApply = () => true
  ): Promise<AiProposalStatus> {
    if (!message.examples) return 'failed'
    const existing = current.current.find(
      (card) =>
        card.messageId === message.id &&
        (proposalId
          ? card.proposalId === proposalId
          : ['pending', 'failed', 'saving'].includes(card.phase))
    )
    if (existing) {
      setFocusCard(existing.id)
      return existing.phase === 'saved' ? 'completed' : 'awaiting_user_confirmation'
    }
    const id = crypto.randomUUID()
    const selected = targetOverride ?? defaultExampleTarget(history)
    const card: ExampleCardState = {
      id,
      messageId: message.id,
      proposalId,
      model: message.model ?? 'unknown',
      target: selected,
      targetInfo: null,
      targetVersion: 0,
      loading: false,
      addToWords: true,
      phase: 'pending',
      ...(auto ? { auto } : {}),
      items: message.examples.examples.map((item) => ({
        original: { ...item },
        ...item,
        selected: true,
        selectionTouched: false,
        keepReading: true,
        keepZh: true
      }))
    }
    change((all) => [...all, card])
    setFocusCard(id)
    if (selected) await target(id, selected)
    const resolved = current.current.find((item) => item.id === id)
    if (auto && resolved?.targetInfo?.ok === false) return 'failed'
    return auto && selected
      ? ((await confirm(id, canApply)) ?? 'awaiting_user_confirmation')
      : 'awaiting_user_confirmation'
  }
  function item(id: string, index: number, update: Partial<ExampleCardItem>): void {
    patch(id, (card) => {
      if (card.submitted || !['pending', 'failed'].includes(card.phase)) return card
      return {
        ...card,
        items: card.items.map((old, i) => {
          if (i !== index) return old
          const next = { ...old, ...update }
          const selected = duplicateExample(card, next.ja)
            ? false
            : next.selectionTouched
              ? next.selected
              : true
          return { ...next, selected }
        })
      }
    })
  }
  async function confirm(id: string, canApply = () => true): Promise<AiProposalStatus | undefined> {
    const card = current.current.find((item) => item.id === id)
    if (
      !canApply() ||
      !card ||
      card.error === 'record_newer' ||
      !['pending', 'failed'].includes(card.phase)
    )
      return
    const request = exampleCardRequest(card)
    if (!request) return
    patch(id, (value) => ({ ...value, submitted: request, phase: 'saving', error: undefined }))
    const addsWord = request.addToWords && card.targetInfo?.ok === true && !card.targetInfo.saved
    // A11: the fixed request ID is stored with the conversation before sending;
    // without that record, or once the run was stopped, nothing is sent.
    const sent = await sendExampleSave(
      { record: latest.current.dispatching, canApply },
      card.proposalId,
      request,
      window.words
    )
    if (!sent.sent) {
      patch(id, (value) => ({
        ...value,
        phase: 'failed',
        error: sent.reason,
        operationStatus: 'failed'
      }))
      return 'failed'
    }
    const result: ExampleSaveResult = sent.result
    const operationStatus = result.ok
      ? 'completed'
      : result.code === 'failed'
        ? 'outcome_unknown'
        : 'failed'
    if (result.ok) changed()
    patch(id, (value) =>
      result.ok
        ? {
            ...value,
            phase: 'saved',
            result,
            operationStatus,
            ...(addsWord ? { addedWord: true } : {})
          }
        : {
            ...value,
            phase: 'failed',
            error: result.code,
            operationStatus,
            submitted: ['not_found', 'invalid_request'].includes(result.code) ? undefined : request
          }
    )
    return operationStatus
  }
  // 0118: an automatic save is undone by deleting what it added.
  async function undo(id: string): Promise<void> {
    const card = current.current.find((item) => item.id === id)
    if (!card?.auto || card.error === 'record_newer' || card.phase !== 'saved' || !card.result)
      return
    const result = card.result
    const submitted = card.submitted
    if (!submitted) return
    if (card.proposalId) latest.current.forgetDispatch(card.proposalId)
    patch(id, (value) => ({ ...value, phase: 'undoing', error: undefined }))
    let held = false
    let ok = true
    const undoResults: NonNullable<ExampleCardState['undoResults']> = []
    // A duplicate may have appeared between confirmation and the save.
    const detail = result.duplicateCount
      ? await window.words.detail(result.entryId).catch(() => null)
      : null
    const names = new Map(detail?.ok ? detail.word.examples.map((e) => [e.id, e.ja]) : [])
    for (const [index, exampleId] of result.exampleIds.entries()) {
      const removed = await window.words.deleteExample(exampleId).catch(() => null)
      undoResults.push({
        ja: names.get(exampleId) ?? (result.duplicateCount ? null : submitted.examples[index].ja),
        result: removed?.ok
          ? 'exampleRemoved'
          : removed?.code === 'not_found'
            ? 'exampleGone'
            : removed?.code === 'record_newer'
              ? 'recordNewer'
              : 'changeErrorUndo'
      })
      if (!removed || (!removed.ok && removed.code !== 'not_found')) {
        ok = false
        if (removed?.code === 'record_newer') held = true
      }
    }
    if (ok && card.addedWord) {
      const removed = await window.words.unsave(result.entryId).catch(() => null)
      if (!removed || (!removed.ok && removed.code !== 'not_found')) {
        ok = false
        if (removed?.code === 'record_newer') held = true
      }
    }
    changed()
    patch(id, (value) =>
      ok
        ? { ...value, undoResults, phase: 'undone' }
        : { ...value, undoResults, phase: 'saved', error: held ? 'record_newer' : 'undo_failed' }
    )
  }
  useEffect(() => {
    for (const card of current.current)
      if (card.target && card.phase === 'pending' && !card.submitted)
        void target(card.id, card.target)
  }, [revision])
  return {
    cards,
    liveCards: () => current.current,
    focusCard,
    propose,
    target,
    item,
    confirm,
    undo,
    revision,
    changed,
    pendingCount: cards.filter((card) => card.phase === 'pending' || card.phase === 'failed')
      .length,
    setAddToWords: (id: string, addToWords: boolean) =>
      patch(id, (card) => (card.submitted ? card : { ...card, addToWords })),
    discard: (id: string) =>
      patch(id, (card) =>
        ['pending', 'failed'].includes(card.phase) ? { ...card, phase: 'discarded' } : card
      ),
    clear: () => {
      change(() => [])
      setFocusCard(null)
    }
  }
}
