import {
  AI_ATTACHMENT_LIMITS,
  type AiAttachment,
  type AiExamples,
  type AiChatEvent,
  type AiChatTurn,
  type AiContext,
  type AiErrorCode,
  type AiPurpose,
  type AiTarget,
  type AiWebCitation
} from '../../../../shared/contracts/ai'

import type {
  ChatDispatchedWrite,
  ChatProposalDispatch,
  ChatProposalStatus,
  ChatRecipient
} from '../../../../shared/contracts/chats'
import { examplePayload } from '../../../../shared/contracts/example-output'

export function sameRecipient(
  left: ChatRecipient | null | undefined,
  right: ChatRecipient
): boolean {
  return left?.target === right.target && left.registrationId === right.registrationId
}

export function replyBody(
  content: string,
  examples?: AiExamples,
  citations: readonly AiWebCitation[] = []
) {
  const payload = examples && examplePayload(content, true)
  if (!payload || JSON.stringify(payload.examples) !== JSON.stringify(examples))
    return { text: content, citations }
  const { start, end } = payload
  return {
    text: content.slice(0, start) + content.slice(end),
    citations: citations.flatMap((citation) =>
      citation.end <= start
        ? [citation]
        : citation.start >= end
          ? [
              {
                ...citation,
                start: citation.start - (end - start),
                end: citation.end - (end - start)
              }
            ]
          : []
    )
  }
}

export interface AssistantMessage extends AiChatTurn {
  id: string
  purpose: AiPurpose
  state: 'streaming' | 'done' | 'stopped' | 'error'
  model?: string
  providerReplies?: readonly import('../../../../shared/contracts/ai').AiProviderReply[]
  target?: AiTarget
  recipient?: ChatRecipient
  code?: AiErrorCode
  examples?: AiExamples
  exampleGroup?: number
  examplesFailed?: boolean
  consulted?: readonly import('../../../../shared/contracts/ai').AiConsultedSource[]
  proposals?: readonly import('../../../../shared/contracts/ai').AiSaveProposal[]
  proposalIds?: readonly string[]
  proposalStatuses?: readonly (ChatProposalStatus | null)[]
  // A11: writes sent and not settled yet, kept so a reopened conversation can
  // look their outcome up.
  proposalDispatches?: readonly (ChatProposalDispatch | null)[]
  toolLimit?: boolean
  incomplete?: boolean
  // 0109: a user turn sent with web search on; an answer's cited pages and searches.
  webSearch?: boolean
  webSources?: readonly import('../../../../shared/contracts/ai').AiWebSource[]
  webCitations?: readonly import('../../../../shared/contracts/ai').AiWebCitation[]
  webSearches?: number
  searchIncomplete?: boolean
  webLinks?: readonly import('../../../../shared/contracts/ai').AiWebSource[]
  // 0110: reopened from saved history (its save cards cannot be confirmed again).
  restored?: boolean
}
export interface AssistantState {
  messages: AssistantMessage[]
  pending: AiContext[]
  // 0117: files attached for the next question.
  coming: { id: string; name: string; order: number }[]
  files: (AiAttachment & { order: number })[]
  active: string | null
  truncated: boolean
  // Spec A14: the saved conversation left out some of its earliest rounds.
  omitted: boolean
  // Spec A14: nothing more can be left out; a new chat is needed to go on.
  full: boolean
  groups: number
}
export const emptyAssistant = (): AssistantState => ({
  messages: [],
  pending: [],
  files: [],
  coming: [],
  active: null,
  truncated: false,
  omitted: false,
  full: false,
  groups: 0
})

// Spec A13: Regenerate for a completed reply; Retry for one that failed, was
// stopped or is incomplete.
export const replyAgain = (
  message: Pick<AssistantMessage, 'state' | 'incomplete'>
): 'retry' | 'regenerate' =>
  message.state === 'done' && !message.incomplete ? 'regenerate' : 'retry'

// Spec A14: the saved copy left out the messages `droppedIds` (the oldest
// removable rounds; rounds holding a dispatch record or a busy card are never
// left out). They leave the transcript too, so it shows what reopening shows.
// A card opened during the save protects just its own round. The store no
// longer has that round's attachments.
export function omitEarlier(
  state: AssistantState,
  droppedIds: ReadonlySet<string>,
  busy: (messageIds: ReadonlySet<string>) => boolean
): AssistantState {
  const marked = state.omitted && !state.full ? state : { ...state, omitted: true, full: false }
  const remove = new Set<string>()
  let round: AssistantMessage[] = []
  function finishRound() {
    if (!round.length || round.some((message) => message.proposalDispatches?.some(Boolean))) return
    const ids = new Set(round.map((message) => message.id))
    if (!busy(ids)) for (const id of ids) remove.add(id)
  }
  for (const message of state.messages) {
    if (message.role === 'user') {
      finishRound()
      round = []
    }
    if (droppedIds.has(message.id)) round.push(message)
  }
  finishRound()
  return remove.size
    ? { ...marked, messages: state.messages.filter((message) => !remove.has(message.id)) }
    : marked
}

// A11: the proposals whose dispatch records a save confirmed stored, from its
// [position in `sent`, proposal index] pairs.
export function storedProposalIds(
  sent: readonly Pick<AssistantMessage, 'proposalIds'>[],
  records: readonly (readonly [number, number])[] = []
): Set<string> {
  return new Set(
    records.flatMap(([position, proposal]) => {
      const proposalId = sent[position]?.proposalIds?.[proposal]
      return proposalId ? [proposalId] : []
    })
  )
}

export function markMissing(messages: AssistantMessage[], ids: readonly string[]) {
  if (!ids.length) return messages
  const missing = new Set(ids)
  return messages.map((message) =>
    message.attachments?.some((file) => missing.has(file.id))
      ? {
          ...message,
          attachments: message.attachments.map((file) =>
            missing.has(file.id) ? { ...file, missing: true } : file
          )
        }
      : message
  )
}

export function receiveChat(state: AssistantState, event: AiChatEvent): AssistantState {
  if (state.active !== event.turnId || event.kind === 'readerPageRequest') return state
  const messages = state.messages.map((message): AssistantMessage => {
    if (message.id !== event.turnId) return message
    if (event.kind === 'started') return { ...message, model: event.model, target: event.target }
    if (event.kind === 'delta') return { ...message, content: message.content + event.text }
    if (event.kind === 'consulted')
      return {
        ...message,
        consulted: [
          ...new Map(
            [...(message.consulted ?? []), ...event.sources].map((source) => [
              `${source.kind}:${source.id}`,
              source
            ])
          ).values()
        ]
      }
    if (event.kind === 'proposal')
      return {
        ...message,
        proposals: [...(message.proposals ?? []), event.proposal],
        proposalIds: [...(message.proposalIds ?? []), event.proposalId],
        proposalStatuses: [
          ...(message.proposalStatuses ?? []),
          event.auto ? null : 'awaiting_user_confirmation'
        ]
      }
    if (event.kind === 'providerReply')
      return { ...message, providerReplies: [...(message.providerReplies ?? []), event.reply] }
    if (event.kind === 'done')
      return {
        ...message,
        state: event.stopped ? ('stopped' as const) : ('done' as const),
        examples: event.examples,
        examplesFailed: event.examplesFailed,
        toolLimit: event.toolLimit,
        incomplete: event.incomplete,
        webSources: event.webSources,
        webCitations: event.webCitations,
        webSearches: event.webSearches,
        searchIncomplete: event.searchIncomplete,
        webLinks: event.webLinks,
        exampleGroup: event.examples ? state.groups + 1 : undefined
      }
    return { ...message, state: 'error' as const, code: event.code }
  })
  return {
    ...state,
    messages: event.kind === 'error' ? markMissing(messages, event.missing ?? []) : messages,
    groups: state.groups + (event.kind === 'done' && event.examples ? 1 : 0),
    active: event.kind === 'done' || event.kind === 'error' ? null : state.active,
    truncated: state.truncated || (event.kind === 'started' && event.historyTruncated)
  }
}

// A11: a settled outcome needs no lookup later, so its dispatch record goes.
const pendingOutcome = (status: ChatProposalStatus | null) =>
  status === null || status === 'outcome_unknown'
export function withoutSettledDispatches(message: AssistantMessage): AssistantMessage {
  const dispatches = message.proposalDispatches
  if (!dispatches) return message
  const kept = dispatches.map((dispatch, index) =>
    dispatch && pendingOutcome(message.proposalStatuses?.[index] ?? null) ? dispatch : null
  )
  if (kept.every((dispatch, index) => dispatch === dispatches[index])) return message
  if (kept.every((dispatch) => dispatch === null)) {
    const { proposalDispatches: _settled, ...rest } = message
    return rest
  }
  return { ...message, proposalDispatches: kept }
}

export function recordProposalStatuses(
  state: AssistantState,
  observed: ReadonlyMap<string, ChatProposalStatus>
): AssistantState {
  let changed = false
  const messages = state.messages.map((message) => {
    if (!message.proposalIds?.length) return message
    const proposalStatuses = message.proposalIds.map(
      (id, index) => observed.get(id) ?? message.proposalStatuses?.[index] ?? null
    )
    if (proposalStatuses.every((status, index) => status === message.proposalStatuses?.[index]))
      return message
    changed = true
    return withoutSettledDispatches({ ...message, proposalStatuses })
  })
  return changed ? { ...state, messages } : state
}

// A11: given by the assistant to its cards. True once the record is confirmed
// stored; only then do the cards send the writes.
export type RecordDispatch = (
  proposalId: string,
  writes: readonly ChatDispatchedWrite[]
) => Promise<boolean>

// A11: once undo was attempted the original writes no longer tell the outcome.
export function clearProposalDispatch(state: AssistantState, proposalId: string): AssistantState {
  let changed = false
  const messages = state.messages.map((message) => {
    const index = message.proposalIds?.indexOf(proposalId) ?? -1
    if (index < 0 || !message.proposalDispatches?.[index]) return message
    changed = true
    const kept = message.proposalDispatches.map((dispatch, i) => (i === index ? null : dispatch))
    if (kept.every((dispatch) => dispatch === null)) {
      const { proposalDispatches: _cleared, ...rest } = message
      return rest
    }
    return { ...message, proposalDispatches: kept }
  })
  return changed ? { ...state, messages } : state
}

// A11: stored before the writes are sent. The status turns unknown at the same
// time, so the record and the status reach the saved conversation together.
export function recordProposalDispatch(
  state: AssistantState,
  proposalId: string,
  dispatch: ChatProposalDispatch
): AssistantState {
  let changed = false
  const messages = state.messages.map((message) => {
    const index = message.proposalIds?.indexOf(proposalId) ?? -1
    if (index < 0) return message
    changed = true
    const count = message.proposalIds!.length
    return {
      ...message,
      proposalStatuses: Array.from({ length: count }, (_, i) =>
        i === index ? 'outcome_unknown' : (message.proposalStatuses?.[i] ?? null)
      ),
      proposalDispatches: Array.from({ length: count }, (_, i) =>
        i === index ? dispatch : (message.proposalDispatches?.[i] ?? null)
      )
    }
  })
  return changed ? { ...state, messages } : state
}

export function chatHistory(messages: readonly AssistantMessage[]): {
  turns: AiChatTurn[]
  trimmed: boolean
} {
  const turns = messages.map(
    ({
      role,
      content,
      contexts,
      attachments,
      examples,
      exampleGroup,
      proposals,
      proposalStatuses
    }) => ({
      role,
      content: (
        [
          proposals?.length &&
            `应用提案回执（null 表示没有可核实的回执，再次修改前先用读取工具核对现状）：\n` +
              proposals
                .map((proposal, i) =>
                  JSON.stringify({ status: proposalStatuses?.[i] ?? null, proposal })
                )
                .join('\n'),
          replyBody(content, examples).text,
          examples &&
            `第 ${exampleGroup} 组例句：\n` +
              examples.examples
                .map((item, index) => `${exampleGroup}-${index + 1}: ${JSON.stringify(item)}`)
                .join('\n')
        ]
          .filter(Boolean)
          .join('\n\n') || (role === 'assistant' ? '（上一轮没有完整回答）' : '')
      ).slice(0, 24000),
      contexts,
      // Files whose content is gone (history over its space limit) are never sent.
      ...(attachments?.some((file) => !file.missing)
        ? { attachments: attachments.filter((file) => !file.missing) }
        : {})
    })
  )
  let trimmed = false
  const size = (turn: AiChatTurn) =>
    turn.content.length + JSON.stringify(turn.contexts ?? []).length
  let total = turns.reduce((sum, turn) => sum + size(turn), 0)
  while (turns.length > 1 && (total > 24000 || turns.length > 100)) {
    total -= size(turns.shift()!)
    while (turns.length && turns[0].role !== 'user') total -= size(turns.shift()!)
    trimmed = true
  }
  return { turns, trimmed }
}

// 0117: the service keeps nothing between requests, so later questions send the
// earlier files again: newest first while they fit the request limit. Once one
// does not fit, it and every older file are left out of this request (counted,
// so the user is told).
export function fitAttachments(
  turns: readonly AiChatTurn[],
  limit: number = AI_ATTACHMENT_LIMITS.requestBytes
): { turns: AiChatTurn[]; leftOut: number } {
  let room = limit
  let leftOut = 0
  let full = false
  const fitted = [...turns]
    .reverse()
    .map((turn) => {
      if (!turn.attachments?.length) return turn
      const kept = [...turn.attachments].reverse().filter((file) => {
        if (!full && file.size <= room) {
          room -= file.size
          return true
        }
        full = true
        leftOut++
        return false
      })
      const { attachments: _all, ...rest } = turn
      return kept.length ? { ...rest, attachments: kept.reverse() } : rest
    })
    .reverse()
  return { turns: fitted, leftOut }
}
