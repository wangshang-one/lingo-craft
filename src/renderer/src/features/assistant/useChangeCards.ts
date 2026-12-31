import { useRef, useState } from 'react'
import type { AiChangeProposal, AiProposalStatus } from '../../../../shared/contracts/ai'
import type { ChatProposalStatus } from '../../../../shared/contracts/chats'
import type { WordSaveRequest } from '../../../../shared/contracts/words'
import type { NoteRecord, NoteSaveResult } from '../../../../shared/contracts/notes'
import type { OperationRequest } from '../../../../shared/contracts/operations'
import { markdownBlocks } from './note-markdown'
import { noteBodyMarkdown } from './note-text'
import { noteBlocksMarkdown } from './note-markdown-out'
import type { RecordDispatch } from './state'
import {
  runnable,
  sendChangeItems,
  sendNoteOperation,
  type ChangeItem,
  type ChangeKind
} from './card-dispatch'

// The longest note the assistant reads whole (read_note), so may rewrite.
const REWRITE_LIMIT = 20_000

// 0118: cards for the further changes the assistant may propose: adding or
// removing saved words, rewriting a note, moving notes to the trash and deleting
// examples. Each goes through the modules' ordinary interfaces. A card runs only
// when the user confirms it, or at once when the proposal came with `auto` (the
// setting is on and the change can be undone); a card that ran can be undone.

export type { ChangeItem, ChangeKind, ChangeProblem } from './card-dispatch'
export interface NoteEdit {
  readonly record: NoteRecord
  readonly title: string | null
  readonly before: string
  readonly after: string
  readonly bodyJson: string
  readonly request?: OperationRequest
  readonly committed?: Extract<NoteSaveResult, { kind: 'committed' }>
}
export type ChangePhase =
  | 'loading'
  | 'pending'
  | 'saving'
  | 'saved'
  | 'failed'
  | 'blocked'
  | 'discarded'
  | 'undoing'
  | 'undone'
export interface ChangeCardState {
  readonly id: string
  readonly messageId: string
  readonly proposalId: string
  readonly kind: ChangeKind
  // Ran (or runs) without asking; shown as such.
  readonly auto: boolean
  readonly phase: ChangePhase
  readonly items: readonly ChangeItem[]
  readonly note?: NoteEdit
  readonly error?: string
  // The word whose examples a delete-examples card removes.
  readonly entryId?: string
}

const undoable = (item: ChangeItem) =>
  item.undoFailure !== 'note_not_found' &&
  item.undoFailure !== 'record_newer' &&
  item.done &&
  !item.undone &&
  !item.alreadyDone
// Some items ran: the card can no longer be discarded, only undone.
export const hasRun = (card: ChangeCardState) =>
  card.kind === 'edit-note' ? !!card.note?.committed : card.items.some((item) => item.done)
export const partiallyCompleted = (card: ChangeCardState) =>
  card.items.some((item) => item.done) &&
  (card.phase === 'failed' ||
    (card.phase === 'saved' &&
      card.items.some(
        (item) =>
          !item.done &&
          (!!item.failure || item.problem === 'not_found' || item.problem === 'not_in_dictionary')
      )))
export function changeProposalStatus(card: ChangeCardState): ChatProposalStatus | null {
  if (card.phase === 'saving' || card.phase === 'undoing') return 'outcome_unknown'
  if (card.phase === 'undone') return 'undone'
  if (
    card.error === 'undo_failed' ||
    (card.error === 'record_newer' && hasRun(card) && card.phase === 'saved')
  )
    return card.items.some((item) => item.undone) ? 'partially_undone' : 'outcome_unknown'
  const uncertain = card.error === 'failed' || card.error === 'connection'
  if (card.phase === 'discarded') return uncertain ? 'outcome_unknown' : 'discarded'
  if (partiallyCompleted(card)) return 'partially_completed'
  if (card.phase === 'saved') return 'completed'
  if (card.phase === 'failed' || card.phase === 'blocked')
    return uncertain ? 'outcome_unknown' : 'failed'
  return null
}
// Whether the card can be undone: what ran, also when other items failed.
export const canUndo = (card: ChangeCardState) =>
  card.kind !== 'delete-examples' &&
  (card.kind === 'edit-note'
    ? card.error !== 'note_not_found' &&
      card.error !== 'record_newer' &&
      card.phase === 'saved' &&
      !!card.note?.committed
    : (card.phase === 'saved' || card.phase === 'failed') && card.items.some(undoable))

export function useChangeCards(deps: {
  // The note open in the editor cannot be rewritten (its autosave would clash).
  observed(id: string, status: ChatProposalStatus): void
  isEditing(noteId: string): boolean
  // A11: stores the writes' identities with the conversation before they run
  // (false: not stored, so nothing is sent); forgotten once undo is attempted.
  dispatching: RecordDispatch
  forgetDispatch(proposalId: string): void
  // Pages showing words or notes read them again.
  wordsChanged(): void
  notesChanged(): void
}) {
  const [cards, setCards] = useState<ChangeCardState[]>([])
  const current = useRef(cards)
  const latest = useRef(deps)
  latest.current = deps
  function patch(id: string, work: (card: ChangeCardState) => ChangeCardState) {
    const before = find(id)
    if (!before) return
    const next = work(before)
    current.current = current.current.map((card) => (card === before ? next : card))
    const status = changeProposalStatus(next)
    if (status && status !== changeProposalStatus(before))
      latest.current.observed(next.proposalId, status)
    setCards(current.current)
  }
  const find = (id: string) => current.current.find((card) => card.id === id)

  async function resolve(proposal: AiChangeProposal): Promise<{
    items: ChangeItem[]
    note?: NoteEdit
    blocked?: string
  }> {
    const item = (fields: Omit<ChangeItem, 'requestId' | 'selected'>): ChangeItem => ({
      ...fields,
      requestId: crypto.randomUUID(),
      selected: !fields.problem || fields.problem === 'not_in_dictionary'
    })
    if (proposal.kind === 'add-words') {
      const status = await window.dictionary.status().catch(() => null)
      const digest = status?.pack?.sourceDigest ?? null
      const items = await Promise.all(
        proposal.words.map(async ({ headword, reading }, index): Promise<ChangeItem> => {
          const found = digest ? await window.dictionary.lookup(headword).catch(() => null) : null
          const entry = found?.ok
            ? found.entries.find(
                (candidate) =>
                  (candidate.writings.some((w) => w.text === headword) ||
                    candidate.readings.some((r) => r.text === headword)) &&
                  (!reading || candidate.readings.some((r) => r.text === reading))
              )
            : undefined
          if (entry && digest) {
            const written = entry.writings.find((w) => w.text === headword)?.text
            const read =
              entry.readings.find((r) => r.text === reading)?.text ?? entry.readings[0].text
            return item({
              key: `${index}`,
              label: `${written ?? read} · ${read}`,
              detail: entry.senses[0]?.glosses.slice(0, 3).join('; ') ?? null,
              problem: null,
              entry: {
                language: 'ja',
                headword: written ?? read,
                reading: read,
                source: { kind: 'jmdict', sourceId: entry.sourceId, packDigest: digest }
              }
            })
          }
          return item({
            key: `${index}`,
            label: reading && reading !== headword ? `${headword} · ${reading}` : headword,
            detail: null,
            problem: 'not_in_dictionary',
            entry: { language: 'ja', headword, reading: reading || headword, source: null }
          })
        })
      )
      const sources = items.flatMap((x) => (x.entry?.source ? [x.entry.source.sourceId] : []))
      const saved = new Set(
        (sources.length ? await window.words.savedSources(sources).catch(() => []) : []).map(
          (x) => x.sourceId
        )
      )
      // A word saved without a dictionary link is found by its writing and reading
      // (saving it again would make a second entry).
      const listed = await Promise.all(
        items.map(async (x) => {
          const found = await window.words.list(x.entry!.headword).catch(() => null)
          return found?.ok
            ? found.words.some(
                (word) =>
                  word.headword === x.entry!.headword &&
                  (word.reading === x.entry!.reading || !x.entry!.reading)
              )
            : false
        })
      )
      // The same word twice is added once.
      const seen = new Set<string>()
      return {
        items: items.map((x, index) => {
          const sourceId = x.entry?.source?.sourceId
          const key =
            sourceId !== undefined
              ? `source:${sourceId}`
              : `word:${x.entry!.headword}\u0000${x.entry!.reading}`
          const repeated = seen.has(key)
          seen.add(key)
          return (sourceId !== undefined && saved.has(sourceId)) || listed[index] || repeated
            ? { ...x, problem: 'already_saved', selected: false }
            : x
        })
      }
    }
    if (proposal.kind === 'remove-words')
      return {
        items: await Promise.all(
          proposal.entryIds.map(async (entryId) => {
            const found = await window.words.detail(entryId).catch(() => null)
            const word = found?.ok ? found.word : null
            return item({
              key: entryId,
              label: word ? `${word.headword} · ${word.reading}` : entryId,
              detail: null,
              problem: !word ? 'not_found' : word.saved ? null : 'not_saved',
              entryId
            })
          })
        )
      }
    if (proposal.kind === 'trash-notes')
      return {
        items: await Promise.all(
          proposal.noteIds.map(async (noteId) => {
            const found = await window.notes.details(noteId).catch(() => null)
            const note = found?.kind === 'found' ? found : null
            return item({
              key: noteId,
              label: note ? note.note.title || '—' : noteId,
              detail: null,
              problem: !note ? 'not_found' : note.deleted ? 'in_trash' : null,
              noteId,
              revision: note?.note.revision
            })
          })
        )
      }
    if (proposal.kind === 'delete-examples') {
      const found = await window.words.detail(proposal.entryId).catch(() => null)
      const examples = found?.ok ? found.word.examples : []
      return {
        items: proposal.exampleIds.map((exampleId) => {
          const example = examples.find((x) => x.id === exampleId)
          return item({
            key: exampleId,
            label: example?.ja ?? exampleId,
            detail: example?.zh ?? null,
            problem: example ? null : 'not_found',
            exampleId
          })
        })
      }
    }
    const found = await window.notes.read(proposal.noteId).catch(() => null)
    if (found?.kind !== 'found') return { items: [], blocked: 'target_missing' }
    if (!found.editable) return { items: [], blocked: 'read_only' }
    const before = noteBodyMarkdown(found.note.bodyJson)
    if (!before) return { items: [], blocked: 'read_only' }
    // Content Markdown cannot carry back would be lost; a longer note was not
    // read whole, so its end would be lost.
    if (before.lossy) return { items: [], blocked: 'rich_content' }
    if (Array.from(before.text).length > REWRITE_LIMIT) return { items: [], blocked: 'too_long' }
    let bodyJson: string
    let after: string
    try {
      const blocks = markdownBlocks(proposal.text)
      bodyJson = JSON.stringify({ schemaVersion: 1, document: { type: 'doc', content: blocks } })
      after = noteBlocksMarkdown(blocks).text
    } catch {
      return { items: [], blocked: 'too_long' }
    }
    return {
      items: [],
      note: {
        record: found.note,
        title: proposal.title && proposal.title !== found.note.title ? proposal.title : null,
        before: before.text,
        after,
        bodyJson
      }
    }
  }

  async function propose(
    messageId: string,
    proposalId: string,
    proposal: AiChangeProposal,
    auto: boolean,
    canApply = () => true
  ): Promise<AiProposalStatus> {
    if (current.current.some((card) => card.proposalId === proposalId)) return 'outcome_unknown'
    const id = crypto.randomUUID()
    current.current = [
      ...current.current,
      {
        id,
        messageId,
        proposalId,
        kind: proposal.kind,
        auto: auto && proposal.kind !== 'delete-examples',
        phase: 'loading',
        items: [],
        ...(proposal.kind === 'delete-examples' ? { entryId: proposal.entryId } : {})
      }
    ]
    setCards(current.current)
    const resolved = await resolve(proposal).catch(() => ({
      items: [] as ChangeItem[],
      blocked: 'failed'
    }))
    if (!find(id)) return 'outcome_unknown'
    const problem =
      'blocked' in resolved && resolved.blocked
        ? resolved.blocked
        : proposal.kind !== 'edit-note' && !resolved.items.some(runnable)
          ? 'nothing_to_do'
          : undefined
    patch(id, (card) => ({
      ...card,
      items: resolved.items,
      ...('note' in resolved && resolved.note ? { note: resolved.note } : {}),
      phase: problem ? 'blocked' : 'pending',
      error: problem
    }))
    const card = find(id)
    if (!card?.auto) return 'awaiting_user_confirmation'
    if (card.phase === 'pending') await confirm(id, canApply)
    const finished = find(id)
    if (!finished) return 'outcome_unknown'
    if (partiallyCompleted(finished)) return 'partially_completed'
    if (finished.phase === 'saved') return 'completed'
    return finished.error === 'failed' || finished.error === 'connection'
      ? 'outcome_unknown'
      : 'failed'
  }

  // Runs what is selected and not done yet; a retry runs only the rest.
  async function confirm(id: string, canApply = () => true): Promise<void> {
    const card = find(id)
    if (!canApply() || !card || !['pending', 'failed'].includes(card.phase)) return
    if (card.kind === 'edit-note') return editNote(card, canApply)
    if (!card.items.some(runnable)) return
    patch(id, (c) => ({ ...c, phase: 'saving', error: undefined }))
    const { error, failures } = await sendChangeItems(
      {
        kind: card.kind,
        proposalId: card.proposalId,
        entryId: card.entryId ?? null,
        items: card.items
      },
      {
        gate: { record: latest.current.dispatching, canApply },
        api: { words: window.words, notes: window.notes },
        // Cleared (another conversation opened): the rest is not sent.
        live: () => !!find(id),
        done: (key, update) =>
          patch(id, (c) => ({
            ...c,
            items: c.items.map((x) =>
              x.key === key ? { ...x, failure: undefined, done: true, ...(update ?? {}) } : x
            )
          }))
      }
    )
    if (card.kind === 'trash-notes') latest.current.notesChanged()
    else latest.current.wordsChanged()
    const failuresByKey = new Map(failures?.map((failure) => [failure.key, failure]))
    patch(id, (c) => ({
      ...c,
      phase: error ? 'failed' : 'saved',
      error,
      items: c.items.map((item) => {
        const failure = failuresByKey.get(item.key)
        return failure ? { ...item, failure: failure.code } : item
      })
    }))
  }

  async function editNote(card: ChangeCardState, canApply: () => boolean): Promise<void> {
    const note = card.note
    if (!note) return
    if (latest.current.isEditing(note.record.noteId)) {
      patch(card.id, (c) => ({ ...c, phase: 'failed', error: 'target_editing' }))
      return
    }
    // Kept for a retry, so a lost reply cannot apply the change twice.
    const request: OperationRequest = note.request ?? {
      contractVersion: 1,
      libraryId: note.record.libraryId,
      requestId: crypto.randomUUID(),
      useCaseVersion: 1,
      useCase: 'notes.update',
      input: {
        contractVersion: 1,
        libraryId: note.record.libraryId,
        noteId: note.record.noteId,
        changes: {
          body: { expectedRevision: note.record.bodyRevision, json: note.bodyJson },
          ...(note.title
            ? { title: { expectedRevision: note.record.titleRevision, value: note.title } }
            : {})
        }
      }
    }
    patch(card.id, (c) => ({
      ...c,
      phase: 'saving',
      error: undefined,
      note: { ...note, request }
    }))
    const sent = await sendNoteOperation(
      { record: latest.current.dispatching, canApply },
      card.proposalId,
      request,
      window.notes
    )
    if (!sent.sent) {
      // Nothing was sent: the same request can be retried.
      patch(card.id, (c) => ({ ...c, phase: 'failed', error: sent.reason }))
      return
    }
    const result = sent.result
    if (result.kind === 'committed') latest.current.notesChanged()
    patch(card.id, (c) =>
      result.kind === 'committed'
        ? { ...c, phase: 'saved', note: { ...c.note!, committed: result } }
        : {
            ...c,
            // A conflict means the note changed since the card read it: never retried.
            phase:
              result.kind === 'not_committed' ||
              result.reason === 'note_not_found' ||
              result.reason === 'record_newer'
                ? 'blocked'
                : 'failed',
            error: result.reason,
            note: result.kind === 'unresolved' ? c.note : { ...c.note!, request: undefined }
          }
    )
  }

  async function undo(id: string): Promise<void> {
    const card = find(id)
    if (!card || !canUndo(card)) return
    // A failed undo returns to where the card was (all ran, or partly).
    const back = card.phase
    // A11: after an undo attempt the original writes no longer tell the outcome;
    // the receipt stays as the undo sets it.
    latest.current.forgetDispatch(card.proposalId)
    patch(id, (c) => ({ ...c, phase: 'undoing', error: undefined }))
    if (card.kind === 'edit-note') {
      const note = card.note!
      const committed = note.committed!
      const result: NoteSaveResult = latest.current.isEditing(note.record.noteId)
        ? { kind: 'rejected', reason: 'target_editing' }
        : await window.notes
            .save({
              contractVersion: 1,
              libraryId: note.record.libraryId,
              requestId: crypto.randomUUID(),
              useCaseVersion: 1,
              useCase: 'notes.update',
              input: {
                contractVersion: 1,
                libraryId: note.record.libraryId,
                noteId: note.record.noteId,
                changes: {
                  body: { expectedRevision: committed.bodyRevision, json: note.record.bodyJson },
                  ...(note.title
                    ? {
                        title: {
                          expectedRevision: committed.titleRevision,
                          value: note.record.title
                        }
                      }
                    : {})
                }
              }
            })
            .catch((): NoteSaveResult => ({ kind: 'unresolved', reason: 'connection' }))
      if (result.kind === 'committed') latest.current.notesChanged()
      patch(id, (c) =>
        result.kind === 'committed'
          ? { ...c, phase: 'undone' }
          : {
              ...c,
              phase: 'saved',
              error:
                result.reason === 'note_not_found'
                  ? 'note_not_found'
                  : result.reason === 'record_newer'
                    ? 'record_newer'
                    : result.kind === 'not_committed' && result.reason === 'revision_conflict'
                      ? 'undo_changed'
                      : 'undo_failed'
            }
      )
      return
    }
    let error: string | undefined
    for (const item of card.items) {
      if (!undoable(item)) continue
      const result = await undoItem(card.kind, item).catch(() => ({ ok: false as const }))
      if (result.ok)
        patch(id, (c) => ({
          ...c,
          items: c.items.map((x) =>
            x.key === item.key ? { ...x, undone: true, undoFailure: undefined } : x
          )
        }))
      else {
        const code = 'code' in result ? result.code : undefined
        error = 'undo_failed'
        patch(id, (c) => ({
          ...c,
          items: c.items.map((x) =>
            x.key === item.key ? { ...x, undoFailure: code ?? 'undo_failed' } : x
          )
        }))
      }
    }
    if (card.kind === 'trash-notes') latest.current.notesChanged()
    else latest.current.wordsChanged()
    patch(id, (c) => ({ ...c, phase: error ? back : 'undone', error }))
  }

  async function undoItem(
    kind: ChangeKind,
    item: ChangeItem
  ): Promise<{ ok: boolean; code?: string }> {
    if (kind === 'add-words') {
      const result = await window.words.unsave(item.entryId!)
      return result.ok || result.code === 'not_found' ? { ok: true } : result
    }
    if (kind === 'remove-words') return window.words.restore(item.entryId!)
    return window.notes.life({
      requestId: crypto.randomUUID(),
      noteId: item.noteId!,
      revision: item.revision!,
      deleted: false
    })
  }

  return {
    cards,
    liveCards: () => current.current,
    propose,
    confirm,
    undo,
    toggle: (id: string, key: string) =>
      patch(id, (card) =>
        card.phase !== 'pending'
          ? card
          : {
              ...card,
              items: card.items.map((item) =>
                item.key === key &&
                item.failure !== 'note_not_found' &&
                item.failure !== 'record_newer' &&
                (!item.problem || item.problem === 'not_in_dictionary')
                  ? { ...item, selected: !item.selected }
                  : item
              )
            }
      ),
    discard: (id: string) =>
      patch(id, (card) =>
        ['pending', 'failed', 'blocked'].includes(card.phase) && !hasRun(card)
          ? { ...card, phase: 'discarded' }
          : card
      ),
    pendingCount: cards.filter((card) => ['loading', 'pending', 'failed'].includes(card.phase))
      .length,
    clear: () => {
      current.current = []
      setCards([])
    }
  }
}
