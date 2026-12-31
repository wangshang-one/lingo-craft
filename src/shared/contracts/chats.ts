// Saved assistant conversations (0110). They stay on this computer only: not in
// the learning library, not synced, not in backups. Each conversation is kept
// for good (null, the default) or until it has had no activity for the number
// of days the user chose — always within the CHAT_LIMITS below.

import { AI_PROPOSAL_STATUSES } from './ai'
import type {
  AiAttachment,
  AiConsultedSource,
  AiErrorCode,
  AiExamples,
  AiPurpose,
  AiProvider,
  AiProviderReply,
  AiSaveProposal,
  AiTarget,
  AiWebCitation,
  AiWebSource
} from './ai'

export const CHAT_PROPOSAL_STATUSES = [
  ...AI_PROPOSAL_STATUSES,
  'discarded',
  'undone',
  'partially_undone'
] as const
export type ChatProposalStatus = (typeof CHAT_PROPOSAL_STATUSES)[number]

export const chatChannels = {
  list: 'chats:list',
  open: 'chats:open',
  save: 'chats:save',
  remove: 'chats:remove',
  clear: 'chats:clear',
  settings: 'chats:settings',
  previewRetention: 'chats:preview-retention',
  setRetention: 'chats:set-retention'
} as const

// Days without activity after which a conversation is deleted; null keeps it.
// The user chose these options (2026-11-15): one day, week, month, half year,
// year, or for good.
export const CHAT_RETENTION_PRESETS = [1, 7, 30, 182, 365] as const
export type ChatRetention = (typeof CHAT_RETENTION_PRESETS)[number] | null
// Spec B1 (0133): conversations are kept until the user chooses a period (was
// 30 days). Only a period the user chose is stored, so a stored 30 stays 30.
export const DEFAULT_CHAT_RETENTION: ChatRetention = null

// Growth bounds (0106): beyond these the oldest conversations go first.
export const CHAT_LIMITS = {
  conversations: 1000,
  messagesPerChat: 400,
  // UTF-8 bytes of one stored conversation.
  bytesPerChat: 2 * 1024 * 1024,
  titleLength: 40,
  // 0117: attached files kept with conversations (the user chose these). Over
  // them, the oldest files go first; the conversation text stays.
  attachmentBytesPerChat: 50 * 1024 * 1024,
  attachmentBytesTotal: 1024 * 1024 * 1024,
  // A11: identities kept for one dispatched proposal (a proposal names at most
  // 30 items); anything over is not stored.
  dispatchWrites: 30
} as const

// A11: the fixed identities of the writes a proposal sent, stored with the
// conversation before they are sent. A conversation reopened while one is still
// `dispatched` (the reply was lost, or the app closed) looks each up read-only.
// Only identifiers are kept: never the note text or examples a second time.
export type ChatDispatchedWrite =
  | { readonly kind: 'word-save'; readonly requestId: string; readonly sourceId: number | null }
  | { readonly kind: 'word-remove'; readonly entryId: string }
  | { readonly kind: 'example-delete'; readonly entryId: string; readonly exampleId: string }
  | { readonly kind: 'note-trash'; readonly noteId: string; readonly requestId: string }
  | { readonly kind: 'examples-save'; readonly requestId: string }
  | {
      readonly kind: 'note-operation'
      readonly useCase: 'notes.create' | 'notes.update' | 'notes.append'
      readonly requestId: string
      // The note an update or append changes (absent for a new note).
      readonly noteId?: string
    }
export interface ChatProposalDispatch {
  readonly state: 'dispatched'
  // The library the writes went to; another library cannot answer for them.
  readonly libraryId: string
  readonly writes: readonly ChatDispatchedWrite[]
}

// What an attached item keeps: its text and where it came from, nothing else.
export interface SavedChatContext {
  readonly kind: 'selection' | 'dictionary' | 'word'
  readonly text: string
  readonly reading?: string
  readonly definition?: string
  readonly sourceName?: string
  readonly page?: number
}

export type ChatRecipient =
  | { readonly target: 'chatgpt'; readonly registrationId: string }
  | { readonly target: AiProvider; readonly registrationId?: never }

export interface SavedChatMessage {
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly purpose: AiPurpose
  readonly state: 'done' | 'stopped' | 'error'
  readonly model?: string
  readonly providerReplies?: readonly AiProviderReply[]
  readonly target?: AiTarget
  readonly recipient?: ChatRecipient
  readonly code?: AiErrorCode
  readonly contexts?: readonly SavedChatContext[]
  // 0117: files sent with a question. Their content is stored beside the
  // conversation; `missing` marks one removed to stay within the limits.
  readonly attachments?: readonly AiAttachment[]
  readonly examples?: AiExamples
  readonly exampleGroup?: number
  readonly examplesFailed?: boolean
  readonly consulted?: readonly AiConsultedSource[]
  // Save cards that were offered. Shown as content only: a card cannot be
  // confirmed from history (the words or notes may have changed since).
  readonly proposals?: readonly AiSaveProposal[]
  readonly proposalStatuses?: readonly (ChatProposalStatus | null)[]
  // A11: per proposal, the writes sent and not yet settled (null when none).
  readonly proposalDispatches?: readonly (ChatProposalDispatch | null)[]
  readonly toolLimit?: boolean
  readonly incomplete?: boolean
  readonly webSearch?: boolean
  readonly webSources?: readonly AiWebSource[]
  readonly webCitations?: readonly AiWebCitation[]
  readonly webLinks?: readonly AiWebSource[]
  readonly webSearches?: number
  readonly searchIncomplete?: boolean
  // Spec A14: set by the store only, on the first stored message, once earlier
  // rounds were omitted to stay within CHAT_LIMITS. A page cannot set it, and
  // opening returns it as SavedChat.omitted instead.
  readonly omittedBefore?: true
}

export interface ChatSummary {
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly messages: number
}

export interface SavedChat extends ChatSummary {
  readonly items: readonly SavedChatMessage[]
  // Spec A14: earlier messages of this conversation were omitted.
  readonly omitted?: true
}

// `full` (spec A14): over the limits, and every older round holds records the
// app must keep, so nothing can be left out; a new chat is needed.
export type ChatProblem =
  'unavailable' | 'invalid_request' | 'not_found' | 'too_large' | 'full' | 'failed'

export type ChatListResult =
  | { readonly ok: true; readonly chats: readonly ChatSummary[] }
  | { readonly ok: false; readonly code: ChatProblem }

export type ChatOpenResult =
  | { readonly ok: true; readonly chat: SavedChat }
  | { readonly ok: false; readonly code: ChatProblem }

export type ChatResult = { readonly ok: true } | { readonly ok: false; readonly code: ChatProblem }

// `removed`: older conversations deleted to stay within the limits (shown once).
// Spec A14: `omitted`: the stored copy no longer holds some of the earliest
// messages; `dropped`: positions in `items` this save left out (oldest
// removable rounds first). `records`: [position in `items`, proposal index] of
// every A11 dispatch record the stored copy holds, so a card sends its writes
// only once its own record is confirmed stored.
export type ChatSaveResult =
  | {
      readonly ok: true
      readonly missing?: readonly string[]
      readonly removed: number
      readonly omitted?: true
      readonly dropped?: readonly number[]
      readonly records?: readonly (readonly [number, number])[]
    }
  | { readonly ok: false; readonly code: ChatProblem }

export type ChatSettingsResult =
  | { readonly ok: true; readonly retention: ChatRetention }
  | { readonly ok: false; readonly code: ChatProblem }

export type ChatRetentionPreview =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly code: ChatProblem }

export type ChatRetentionResult =
  | { readonly ok: true; readonly removed: number; readonly removedIds: readonly string[] }
  | { readonly ok: false; readonly code: ChatProblem }

export interface ChatsApi {
  // Newest activity first.
  list(): Promise<ChatListResult>
  // Read only: what a conversation holds (a removed file is marked missing).
  open(id: string): Promise<ChatOpenResult>
  // Replaces the stored messages of this conversation (creating it if new). A
  // conversation over the per-chat limits keeps its newest rounds that fit, and
  // every round holding records it must keep (spec A14).
  // `retain` (never stored): the message has a card still waiting or writing;
  // its round is kept like one holding a dispatch record (spec A14).
  save(chat: {
    readonly id: string
    readonly items: readonly (SavedChatMessage & { readonly retain?: true })[]
  }): Promise<ChatSaveResult>
  remove(id: string): Promise<ChatResult>
  clear(
    ids: readonly string[]
  ): Promise<
    | { readonly ok: true; readonly removedIds: readonly string[] }
    | { readonly ok: false; readonly code: ChatProblem }
  >
  settings(): Promise<ChatSettingsResult>
  // Which conversations a shorter retention would delete now (nothing changes).
  previewRetention(retention: ChatRetention): Promise<ChatRetentionPreview>
  setRetention(retention: ChatRetention, ids: readonly string[]): Promise<ChatRetentionResult>
}
