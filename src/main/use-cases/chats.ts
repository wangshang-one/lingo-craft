import {
  MAX_TOOL_CALLS,
  readExamples,
  readSavedChange,
  validAttachment,
  webSource
} from '../modules/ai'
import {
  CHAT_LIMITS,
  CHAT_PROPOSAL_STATUSES,
  CHAT_RETENTION_PRESETS,
  type ChatDispatchedWrite,
  type ChatProposalDispatch,
  type ChatRecipient,
  type ChatProposalStatus,
  type ChatRetention,
  type SavedChatContext,
  type SavedChatMessage
} from '../../shared/contracts/chats'
import {
  AI_ATTACHMENT_LIMITS,
  AI_CONSULTED_KINDS,
  AI_PROVIDERS,
  isChatgptRegistrationId,
  type AiAttachment,
  type AiConsultedSource,
  type AiSaveProposal,
  type AiWebSource
} from '../../shared/contracts/ai'

// Saved assistant conversations (0110): what a stored message may contain. Only
// known fields of the right type are kept, so a page cannot store anything else.

const ID = /^[A-Za-z0-9-]{1,64}$/
const PURPOSES = ['chat', 'explain', 'analyze', 'examples'] as const
const STATES = ['done', 'stopped', 'error'] as const
const TARGETS = ['chatgpt', 'openai', 'anthropic', 'gemini'] as const
const CODE = /^[a-z][a-z0-9_]{0,39}$/
const MODEL = /^[\w.:/-]{1,100}$/
const MAX_CONTENT = 120_000
const MAX_CONTEXT_TEXT = 100_000

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
const oneOf = <T>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value)
const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length <= max ? value : undefined
// Longer text is shortened rather than dropped (what the app sends is bounded the
// same way, so nothing the model saw is lost).
const shortened = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' ? value.slice(0, max) : undefined

export const validChatId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value)

// One of the offered options only (null = keep for good).
export const validRetention = (value: unknown): value is ChatRetention =>
  value === null || (CHAT_RETENTION_PRESETS as readonly unknown[]).includes(value)

function contextOf(value: unknown): SavedChatContext | null {
  const item = object(value)
  if (!item || !oneOf(['selection', 'dictionary', 'word'] as const, item.kind)) return null
  const body = shortened(item.text, MAX_CONTEXT_TEXT)
  if (body === undefined) return null
  const reading = shortened(item.reading, 2000)
  const definition = shortened(item.definition, 8000)
  const sourceName = shortened(item.sourceName, 200)
  const page = Number.isSafeInteger(item.page) && (item.page as number) > 0 ? item.page : undefined
  return {
    kind: item.kind,
    text: body,
    ...(reading !== undefined ? { reading } : {}),
    ...(definition !== undefined ? { definition } : {}),
    ...(sourceName !== undefined ? { sourceName } : {}),
    ...(page !== undefined ? { page: page as number } : {})
  }
}

function sourcesOf(value: unknown): AiWebSource[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value
    .slice(0, 20)
    .map((item) => webSource(object(item)?.url, object(item)?.title))
    .filter((source): source is AiWebSource => source !== null)
}

function consultedOf(value: unknown): AiConsultedSource[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.slice(0, 50).flatMap((item) => {
    const source = object(item)
    const id = text(source?.id, 100)
    const title = text(source?.title, 300)
    const location = source?.kind === 'page' ? object(source.pdfLocation) : null
    const assetId = location?.assetId
    const page = location?.page
    const pdfLocation =
      typeof assetId === 'string' &&
      /^[A-Za-z0-9-]{1,64}$/.test(assetId) &&
      typeof page === 'number' &&
      Number.isSafeInteger(page) &&
      page >= 1 &&
      page <= 100_000
        ? {
            assetId,
            page,
            ...(typeof location?.edition === 'string' && /^[a-f0-9]{64}$/.test(location.edition)
              ? { edition: location.edition }
              : {})
          }
        : null
    return source && oneOf(AI_CONSULTED_KINDS, source.kind) && id && title !== undefined
      ? [{ kind: source.kind, id, title, ...(pdfLocation ? { pdfLocation } : {}) }]
      : []
  })
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/
const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' && REQUEST_ID.test(value)
const recordId = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 200
// Which writes each kind of proposal sends.
const DISPATCHED_KIND: Readonly<Record<AiSaveProposal['kind'], ChatDispatchedWrite['kind']>> = {
  'add-words': 'word-save',
  'remove-words': 'word-remove',
  'delete-examples': 'example-delete',
  'trash-notes': 'note-trash',
  'edit-note': 'note-operation',
  note: 'note-operation',
  examples: 'examples-save'
}

function dispatchedWrite(value: unknown, proposal: AiSaveProposal): ChatDispatchedWrite | null {
  const write = object(value)
  if (!write || write.kind !== DISPATCHED_KIND[proposal.kind]) return null
  if (write.kind === 'word-save')
    return validRequestId(write.requestId) &&
      (write.sourceId === null ||
        (Number.isSafeInteger(write.sourceId) && (write.sourceId as number) > 0))
      ? {
          kind: 'word-save',
          requestId: write.requestId as string,
          sourceId: write.sourceId as number | null
        }
      : null
  // Removals, deletions and trash moves name only items of their proposal.
  if (write.kind === 'word-remove')
    return proposal.kind === 'remove-words' &&
      recordId(write.entryId) &&
      proposal.entryIds.includes(write.entryId)
      ? { kind: 'word-remove', entryId: write.entryId }
      : null
  if (write.kind === 'example-delete')
    return proposal.kind === 'delete-examples' &&
      write.entryId === proposal.entryId &&
      recordId(write.exampleId) &&
      proposal.exampleIds.includes(write.exampleId)
      ? { kind: 'example-delete', entryId: proposal.entryId, exampleId: write.exampleId }
      : null
  if (write.kind === 'note-trash')
    return proposal.kind === 'trash-notes' &&
      recordId(write.noteId) &&
      proposal.noteIds.includes(write.noteId) &&
      validRequestId(write.requestId)
      ? { kind: 'note-trash', noteId: write.noteId, requestId: write.requestId as string }
      : null
  if (write.kind === 'examples-save')
    return validRequestId(write.requestId)
      ? { kind: 'examples-save', requestId: write.requestId as string }
      : null
  // An update changes the proposed note; an append, the note the card chose;
  // a new note has no ID yet.
  const useCase = write.useCase
  const noteId = write.noteId
  const validNote =
    proposal.kind === 'edit-note'
      ? useCase === 'notes.update' && noteId === proposal.noteId
      : (useCase === 'notes.append' && recordId(noteId)) ||
        (useCase === 'notes.create' && noteId === undefined)
  return validNote && validRequestId(write.requestId)
    ? {
        kind: 'note-operation',
        useCase: useCase as 'notes.create' | 'notes.update' | 'notes.append',
        requestId: write.requestId as string,
        ...(typeof noteId === 'string' ? { noteId } : {})
      }
    : null
}

// A11: kept only while its outcome is not known yet, within CHAT_LIMITS.
// One write that does not fit drops the record (the status stays unknown).
function dispatchOf(
  value: unknown,
  proposal: AiSaveProposal,
  status: ChatProposalStatus | null
): ChatProposalDispatch | null {
  const dispatch = object(value)
  if (
    !dispatch ||
    (status !== null && status !== 'outcome_unknown') ||
    dispatch.state !== 'dispatched' ||
    !recordId(dispatch.libraryId) ||
    !Array.isArray(dispatch.writes) ||
    !dispatch.writes.length ||
    dispatch.writes.length > CHAT_LIMITS.dispatchWrites ||
    // One write for an example save, a note save and a note rewrite.
    (['examples', 'note', 'edit-note'].includes(proposal.kind) && dispatch.writes.length !== 1)
  )
    return null
  const writes = dispatch.writes.map((write) => dispatchedWrite(write, proposal))
  return writes.every((write) => write !== null)
    ? { state: 'dispatched', libraryId: dispatch.libraryId, writes }
    : null
}

// Offered save cards: kept for display and for the history sent with a later
// question; never confirmable from history.
function proposalsOf(value: unknown, statuses: unknown, dispatches: unknown) {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_TOOL_CALLS).flatMap((item, index) => {
    const status = Array.isArray(statuses) ? statuses[index] : null
    const cleanStatus = oneOf(CHAT_PROPOSAL_STATUSES, status)
      ? (status as ChatProposalStatus)
      : null
    const dispatched = Array.isArray(dispatches) ? dispatches[index] : null
    const keep = (proposal: AiSaveProposal) => [
      { proposal, status: cleanStatus, dispatch: dispatchOf(dispatched, proposal, cleanStatus) }
    ]
    const proposal = object(item)
    if (proposal?.kind === 'examples') {
      const examples = readExamples(proposal.examples)
      const entryId = proposal.entryId === null ? null : text(proposal.entryId, 200)
      return examples && entryId !== undefined ? keep({ kind: 'examples', examples, entryId }) : []
    }
    // 0118: the further kinds of change, checked the same way as from a tool.
    const change = readSavedChange(proposal)
    if (change) return keep(change)
    const note = object(proposal?.note)
    const title = text(note?.title, 300)
    const body = text(note?.text, MAX_CONTENT)
    const noteId = note?.noteId === null ? null : text(note?.noteId, 200)
    return proposal?.kind === 'note' &&
      title !== undefined &&
      body !== undefined &&
      noteId !== undefined
      ? keep({ kind: 'note', note: { title, text: body, noteId } })
      : []
  })
}

export function savedMessage(value: unknown): SavedChatMessage | null {
  const item = object(value)
  if (!item) return null
  const content = shortened(item.content, MAX_CONTENT)
  if (
    !oneOf(['user', 'assistant'] as const, item.role) ||
    content === undefined ||
    !oneOf(PURPOSES, item.purpose) ||
    !oneOf(STATES, item.state)
  )
    return null
  // Attached items belong to questions; answers carry the rest. A field in the
  // wrong place is dropped, so a reopened conversation can always be sent again.
  const asked = item.role === 'user'
  const savedRecipient = asked ? object(item.recipient) : null
  const recipient: ChatRecipient | null =
    savedRecipient?.target === 'chatgpt' && isChatgptRegistrationId(savedRecipient.registrationId)
      ? { target: 'chatgpt', registrationId: savedRecipient.registrationId }
      : oneOf(AI_PROVIDERS, savedRecipient?.target)
        ? { target: savedRecipient.target }
        : null
  const contexts =
    asked && Array.isArray(item.contexts)
      ? item.contexts
          .slice(0, 8)
          .map(contextOf)
          .filter((ctx) => ctx !== null)
      : undefined
  // 0117: a file's description only; whether its content is still kept is
  // decided when the conversation is opened.
  const attachments: AiAttachment[] | undefined =
    asked && Array.isArray(item.attachments)
      ? item.attachments
          .filter(validAttachment)
          .slice(0, AI_ATTACHMENT_LIMITS.perMessage)
          .map(({ id, name, type, size }) => ({ id, name, type, size }))
      : undefined
  const group =
    !asked && Number.isSafeInteger(item.exampleGroup) && (item.exampleGroup as number) >= 1
      ? (item.exampleGroup as number)
      : null
  const examples =
    !asked && group !== null && item.examples !== undefined ? readExamples(item.examples) : null
  const webSources = asked ? undefined : sourcesOf(item.webSources)
  const webLinks = asked ? undefined : sourcesOf(item.webLinks)
  const acceptedSourceUrls = new Set(webSources?.map((source) => source.url))
  const webCitations =
    !asked && Array.isArray(item.webCitations)
      ? item.webCitations.slice(0, 64).flatMap((value) => {
          const citation = object(value)
          if (!citation) return []
          const { url, start, end } = citation
          return typeof url === 'string' &&
            acceptedSourceUrls.has(url) &&
            typeof start === 'number' &&
            Number.isSafeInteger(start) &&
            start >= 0 &&
            typeof end === 'number' &&
            Number.isSafeInteger(end) &&
            end > start &&
            end <= content.length
            ? [{ url, start, end }]
            : []
        })
      : []
  const consulted = asked ? undefined : consultedOf(item.consulted)
  const proposals = asked
    ? []
    : proposalsOf(item.proposals, item.proposalStatuses, item.proposalDispatches)
  const providerReplies =
    !asked && Array.isArray(item.providerReplies)
      ? item.providerReplies.slice(0, 16).flatMap((value) => {
          const row = object(value)
          if (!row) return []
          const label = (value: unknown) =>
            typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value) ? value : null
          const tokens = (value: unknown) =>
            typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
          return [
            {
              model: label(row.model),
              finishReason: label(row.finishReason),
              inputTokens: tokens(row.inputTokens),
              outputTokens: tokens(row.outputTokens)
            }
          ]
        })
      : []
  const flag = (key: string, allowed: boolean) =>
    allowed && item[key] === true ? { [key]: true } : {}
  const webSearches =
    !asked &&
    Number.isSafeInteger(item.webSearches) &&
    (item.webSearches as number) >= 0 &&
    (item.webSearches as number) <= 1000
      ? { webSearches: item.webSearches as number }
      : {}
  return {
    role: item.role,
    content,
    purpose: item.purpose,
    state: item.state,
    ...(!asked && typeof item.model === 'string' && MODEL.test(item.model)
      ? { model: item.model }
      : {}),
    ...(providerReplies.length ? { providerReplies } : {}),
    ...(!asked && oneOf(TARGETS, item.target) ? { target: item.target } : {}),
    ...(recipient ? { recipient } : {}),
    ...(!asked && typeof item.code === 'string' && CODE.test(item.code)
      ? { code: item.code as SavedChatMessage['code'] }
      : {}),
    ...(contexts?.length ? { contexts } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(examples ? { examples, exampleGroup: group! } : {}),
    ...flag('examplesFailed', !asked),
    ...(consulted?.length ? { consulted } : {}),
    ...(proposals.length ? { proposals: proposals.map(({ proposal }) => proposal) } : {}),
    ...(proposals.some(({ status }) => status !== null)
      ? { proposalStatuses: proposals.map(({ status }) => status) }
      : {}),
    ...(proposals.some(({ dispatch }) => dispatch !== null)
      ? { proposalDispatches: proposals.map(({ dispatch }) => dispatch) }
      : {}),
    ...flag('toolLimit', !asked),
    ...flag('incomplete', !asked),
    // The switch belongs to the question; what was found, to the answer.
    ...flag('webSearch', asked),
    ...(webSources?.length ? { webSources } : {}),
    ...(webCitations.length ? { webCitations } : {}),
    ...(webLinks?.length ? { webLinks } : {}),
    ...webSearches,
    ...flag('searchIncomplete', !asked)
  }
}

// `omitted`: some of the earliest rounds were left out (spec A14). `dropped`:
// the positions in the page's `items` this save left out. `origins`: for each
// stored item, its position in the page's `items`.
export type SaveChatInput = {
  id: string
  title: string
  items: SavedChatMessage[]
  json: string
  omitted?: boolean
  dropped?: number[]
  origins?: number[]
}

// 0117: the files a stored conversation names, once each, oldest first.
export const savedAttachmentIds = (items: readonly SavedChatMessage[]): string[] => [
  ...new Set(items.flatMap((item) => (item.attachments ?? []).map((file) => file.id)))
]

const sizeOf = (items: readonly SavedChatMessage[]) =>
  new TextEncoder().encode(JSON.stringify(items)).length

// Spec A14: room kept within CHAT_LIMITS.bytesPerChat for the omitted mark the
// store may add later (`,"omittedBefore":true`), so a marked copy stays within it.
export const OMITTED_MARK_BYTES = ',"omittedBefore":true'.length

type Entry = { item: SavedChatMessage; origin: number; retain: boolean }

// Spec A14: a round the app must keep: it holds an A11 dispatch record, or the
// page says a card of it still waits or writes.
const retained = (round: readonly Entry[]) =>
  round.some((entry) => entry.retain || !!entry.item.proposalDispatches?.some(Boolean))

// A conversation to store, or why not. Messages that do not fit the shape are
// dropped. Over the per-chat limits, the oldest removable whole rounds go first
// and the newest round always stays, so the stored copy keeps following the
// conversation; the title stays the first one. When every older round must be
// kept, the conversation is full (spec A14) and nothing is stored.
export function chatToSave(
  value: unknown
): { kind: 'ok'; chat: SaveChatInput } | { kind: 'rejected'; reason: 'invalid_request' | 'full' } {
  const chat = object(value)
  if (!chat || !validChatId(chat.id) || !Array.isArray(chat.items) || chat.items.length > 5000)
    return { kind: 'rejected', reason: 'invalid_request' }
  const entries: Entry[] = chat.items.flatMap((raw, origin) => {
    const item = savedMessage(raw)
    return item ? [{ item, origin, retain: object(raw)?.retain === true }] : []
  })
  const first = entries.find((entry) => entry.item.role === 'user')
  if (!first) return { kind: 'rejected', reason: 'invalid_request' }
  const title =
    Array.from(first.item.content.replace(/\s+/g, ' ').trim())
      .slice(0, CHAT_LIMITS.titleLength)
      .join('') || '…'
  // A round runs up to the next question after its first message.
  const rounds: Entry[][] = []
  for (const entry of entries)
    if (!rounds.length || (entry.item.role === 'user' && rounds.at(-1)!.length))
      rounds.push([entry])
    else rounds.at(-1)!.push(entry)
  const limit = CHAT_LIMITS.bytesPerChat - OMITTED_MARK_BYTES
  let omitted = false
  const stored = () => {
    const items = rounds.flat().map((entry) => entry.item)
    return omitted ? markedFirst(items) : items
  }
  let items = stored()
  while (items.length > CHAT_LIMITS.messagesPerChat || sizeOf(items) > limit) {
    const oldest = rounds.findIndex((round, index) => index < rounds.length - 1 && !retained(round))
    if (oldest < 0) {
      if (rounds.length > 1 || retained(rounds[0])) return { kind: 'rejected', reason: 'full' }
      // One round alone is too large: keep the question and shorten it.
      rounds[0] = rounds[0].slice(0, 1).map((entry) => ({
        ...entry,
        item: { ...entry.item, content: entry.item.content.slice(0, 100_000) }
      }))
      omitted = true
      items = stored()
      break
    }
    rounds.splice(oldest, 1)
    omitted = true
    // The mark counts toward the size, so it is set before measuring again.
    items = stored()
  }
  const origins = rounds.flat().map((entry) => entry.origin)
  const kept = new Set(origins)
  return {
    kind: 'ok',
    chat: {
      id: chat.id,
      title,
      items,
      json: JSON.stringify(items),
      omitted,
      dropped: entries.map((entry) => entry.origin).filter((origin) => !kept.has(origin)),
      origins
    }
  }
}

// A11: [position in the page's items, proposal index] of each dispatch record
// the stored copy holds.
export function storedRecords(chat: SaveChatInput): [number, number][] {
  return chat.items.flatMap((item, index) =>
    (item.proposalDispatches ?? []).flatMap((dispatch, proposal) =>
      dispatch ? [[chat.origins?.[index] ?? index, proposal] as [number, number]] : []
    )
  )
}

// Spec A14: the first stored message says earlier ones were omitted.
const markedFirst = (items: readonly SavedChatMessage[]): SavedChatMessage[] =>
  items.map((item, index) => (index === 0 ? { ...item, omittedBefore: true as const } : item))

// The store keeps the mark once set: a page that reopened the conversation
// sends only what it was given, so a later save would otherwise lose it. The
// mark fits within the size limit (OMITTED_MARK_BYTES is kept free for it).
export function withOmittedMark(chat: SaveChatInput): SaveChatInput {
  if (chat.items[0]?.omittedBefore) return { ...chat, omitted: true }
  const items = markedFirst(chat.items)
  return { ...chat, items, json: JSON.stringify(items), omitted: true }
}
