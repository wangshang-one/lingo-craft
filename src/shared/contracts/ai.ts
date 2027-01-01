// AI connection (0091, 0093). Two ways to use AI:
// - "chatgpt": the user's ChatGPT account (Sign in with ChatGPT; requests count
//   toward the ChatGPT plan, shared with Codex);
// - "api": the user's own API key for one of three services (OpenAI, Anthropic
//   Claude, Google Gemini), billed by that service.
// Tokens and keys stay encrypted on this computer and never come back to the page.

export const aiChannels = {
  status: 'ai:status',
  signIn: 'ai:sign-in',
  cancelSignIn: 'ai:cancel-sign-in',
  signOut: 'ai:sign-out',
  selectChatgpt: 'ai:select-chatgpt',
  setChatgptEnabled: 'ai:set-chatgpt-enabled',
  forgetChatgpt: 'ai:forget-chatgpt',
  setMode: 'ai:set-mode',
  saveKey: 'ai:save-key',
  clearKey: 'ai:clear-key',
  useProvider: 'ai:use-provider',
  setApiEnabled: 'ai:set-api-enabled',
  models: 'ai:models',
  setModel: 'ai:set-model',
  test: 'ai:test',
  openSource: 'ai:open-source',
  saveReplyFile: 'ai:save-reply-file',
  chatStart: 'ai:chat-start',
  chatCancel: 'ai:chat-cancel',
  readerPageResponse: 'ai:reader-page-response',
  proposalResponse: 'ai:proposal-response',
  chatEvent: 'ai:chat-event',
  attachPick: 'ai:attach-pick',
  attachAdd: 'ai:attach-add',
  attachRelease: 'ai:attach-release',
  attachTake: 'ai:attach-take',
  setAutoApply: 'ai:set-auto-apply'
} as const

export type AiMode = 'chatgpt' | 'api'
export type AiProvider = 'openai' | 'anthropic' | 'gemini'
export const AI_PROVIDERS: readonly AiProvider[] = ['openai', 'anthropic', 'gemini']
// Where a model or a test belongs. Usage is reported by the local usage page (0107).
export type AiTarget = 'chatgpt' | AiProvider

export interface AiChoice {
  readonly model: string | null
  // A reasoning effort the model supports (e.g. "low", "medium", "high"); null = service default.
  readonly effort: string | null
}

export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage'

export const isChatgptRegistrationId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)

export type AiStatusResult =
  | {
      readonly ok: true
      readonly encryption: boolean
      readonly mode: AiMode
      readonly chatgpt: AiChoice & {
        readonly registrationId: string | null
        readonly registrations: readonly {
          readonly id: string
          readonly number: number
          readonly email: string | null
          readonly signedIn: boolean
          readonly enabled: boolean
          readonly planUsage: boolean
          readonly planAvailable: boolean
          // Waiting for the service's renewal back-off; recovers without signing in.
          readonly planWaiting?: true
          // Spec C5: the last renewal's outcome is unknown; sign in again.
          readonly renewalUnconfirmed?: true
          readonly clientInvalid?: true
          readonly signOutRetry: boolean
          readonly revocationUnconfirmed: boolean
        }[]
        readonly canAdd: boolean
        readonly signedIn: boolean
        readonly email: string | null
        // e.g. "plus", "pro", when the sign-in says so.
        readonly plan: string | null
        // The user allowed this app to use their ChatGPT plan.
        readonly planUsage: boolean
        readonly planAvailable: boolean
        // A browser sign-in is waiting for its callback.
        readonly signingIn: boolean
        readonly revocationUnconfirmed?: true
        readonly signOutRetry?: true
        readonly unreadable?: true
      }
      readonly api: {
        // The service API mode uses.
        readonly provider: AiProvider | null
        // Each service keeps its own model and effort.
        readonly providers: Readonly<
          Record<AiProvider, AiChoice & { readonly configured: boolean; readonly enabled: boolean }>
        >
      }
      // 0118: changes that can be undone run without asking first.
      readonly autoApply: boolean
    }
  | { readonly ok: false; readonly code: 'failed' }

// Spec A9: a provider error is read from its body and mapped to one kind; the
// interface shows that kind's text and action. Kinds of the specification:
// unauthorized (sign in again), forbidden, usage_limit (quota), rate_limited,
// service_unavailable (busy), search_unavailable, request_rejected (the spec's
// Invalid request), network, timeout and unreadable_reply. The others are
// application-owned.
export type AiErrorCode =
  // The app itself refused the call (bad arguments, another turn running).
  | 'invalid_request'
  // The service did not accept the request (HTTP 400 and other 4xx).
  | 'request_rejected'
  // Spec C3: a saved key does not have the provider's prefix.
  | 'key_format'
  | 'client_configuration'
  | 'no_compatible_models'
  | 'encryption_unavailable'
  | 'not_configured'
  // Signed in, but the ChatGPT plan permission was not granted.
  | 'plan_usage_disabled'
  | 'sign_in_cancelled'
  // Spec C5: the user declined the authorization in the browser.
  | 'sign_in_declined'
  | 'sign_in_timeout'
  | 'sign_in_failed'
  // Sign in again, or the key was refused.
  | 'unauthorized'
  // HTTP 403: the service denied access for this account, key or model.
  | 'forbidden'
  // ChatGPT plan only: plan use is not available for this account or workspace.
  | 'not_eligible'
  // The usage quota is used up (plan, credits or billing limit).
  | 'usage_limit'
  // HTTP 429: too many requests for now.
  | 'rate_limited'
  // The service said the chosen model does not exist or cannot be used.
  | 'unsupported'
  | 'refused'
  | 'network'
  // Spec A12: the turn deadline passed, or the service reported a timeout.
  | 'timeout'
  // The service's answer could not be read.
  | 'unreadable_reply'
  | 'service_unavailable'
  // 0109: web search was on and the service refused it for this account or model.
  | 'search_unavailable'
  // A file needed by this request cannot be read.
  | 'attachment_missing'
  | 'failed'

export type AiResult =
  | { readonly ok: true }
  // `detail`: a sign-in step label for "Technical details" (spec C5).
  | { readonly ok: false; readonly code: AiErrorCode; readonly detail?: string }

export interface AiModel {
  readonly id: string
  readonly name: string
  // Supported reasoning efforts in menu order. Empty when unavailable.
  readonly efforts: readonly string[]
  // A default supplied by the catalog, or null to use the service's default.
  readonly defaultEffort: string | null
  readonly webSearch?: boolean
  readonly maxOutputTokens?: number
}

export type AiModelsResult =
  | { readonly ok: true; readonly target: AiTarget; readonly models: readonly AiModel[] }
  | { readonly ok: false; readonly code: AiErrorCode }

export type AiTestResult =
  | {
      readonly ok: true
      readonly target: AiTarget
      readonly model: string
      readonly text: string
    }
  | { readonly ok: false; readonly code: AiErrorCode; readonly detail: string | null }

export interface AiApi {
  chatStart(request: AiChatRequest): Promise<AiResult>
  // 0117: files for the assistant. The app reads and checks them; the page only
  // learns an ID, the name, the type and the size, never where the file is.
  // Chosen in a system file dialog (several at once).
  attachPick(onFile?: (file: AiChosenFile) => void): Promise<AiAttachResult>
  // Dropped on the input or pasted (a screenshot): the bytes themselves.
  attachAdd(name: string, bytes: Uint8Array): Promise<AiAttachResult>
  // Name only files discarded by the page. Take a whole question for resending.
  attachRelease(ids: readonly string[]): Promise<void>
  attachTake(
    ids: readonly string[]
  ): Promise<
    { ok: true } | { ok: false; code: 'attachment_missing' | 'failed'; missing: readonly string[] }
  >
  chatCancel(turnId: string): Promise<void>
  readerPageResponse(turnId: string, requestId: string, page: AiReaderPage | null): Promise<void>
  proposalResponse(turnId: string, proposalId: string, status: AiProposalStatus): Promise<void>
  onChatEvent(listener: (event: AiChatEvent) => void): () => void
  status(): Promise<AiStatusResult>
  // Opens the system browser and waits for the user to finish there.
  signIn(options?: {
    readonly otherAccount?: boolean
    readonly enablePlan?: boolean
    readonly registrationId?: string
  }): Promise<AiResult>
  cancelSignIn(): Promise<void>
  signOut(registrationId?: string): Promise<AiResult>
  selectChatgpt(id: string): Promise<AiResult>
  setChatgptEnabled(id: string, enabled: boolean): Promise<AiResult>
  forgetChatgpt(id: string): Promise<AiResult>
  setMode(mode: AiMode): Promise<AiResult>
  saveKey(provider: AiProvider, key: string): Promise<AiResult>
  clearKey(provider: AiProvider): Promise<AiResult>
  // Which service API mode uses.
  useProvider(provider: AiProvider): Promise<AiResult>
  setApiEnabled(provider: AiProvider, enabled: boolean): Promise<AiResult>
  // The models this account or key can use, as the service lists them.
  models(target: AiTarget, registrationId?: string): Promise<AiModelsResult>
  // "auto" = no fixed model (the first the service lists); effort null = default.
  setModel(
    target: AiTarget,
    model: string,
    effort: string | null,
    registrationId?: string
  ): Promise<AiResult>
  // Sends one short message with the account or key of `target` and its chosen model.
  test(target: AiTarget): Promise<AiTestResult>
  // 0109: a web source of an answer, in the system browser (http/https only).
  openSource(url: string): Promise<void>
  saveReplyFile(name: string, content: string): Promise<'saved' | 'cancelled' | 'failed'>
  // 0118: let the assistant run changes that can be undone without asking.
  setAutoApply(on: boolean): Promise<AiResult>
}

export type AiPurpose = 'chat' | 'explain' | 'analyze' | 'examples'

// 0117: files the user attached for the assistant to read (images and PDFs).
// The file itself stays in the main process; the page holds this description.
export const AI_ATTACHMENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf'
] as const
export type AiAttachmentType = (typeof AI_ATTACHMENT_TYPES)[number]
const MB = 1024 * 1024
export const AI_ATTACHMENT_LIMITS = {
  // Files with one question.
  perMessage: 5,
  // Claude counts an image's encoded (base64) form against 5 MB: 3.75 MB of file.
  imageBytes: (5 * MB * 3) / 4,
  pdfBytes: 20 * MB,
  // All files sent with one request (later questions resend earlier files).
  requestBytes: 20 * MB,
  // Room for accepting new files. Retrying an accepted question may exceed it.
  heldBytes: 70 * MB
} as const

export interface AiAttachment {
  readonly id: string
  readonly name: string
  readonly type: AiAttachmentType
  readonly size: number
  // Reopened from history without its content (removed to stay within the
  // space limit): shown, never sent.
  readonly missing?: boolean
}

export type AiAttachProblem = 'unsupported' | 'too_large' | 'unreadable' | 'full' | 'too_many'

// Multi-selection announces names before reading. Each answer belongs to its own
// slot in that selection. Paths stay with the dialog.
export type AiChosenFile =
  | { readonly names: readonly string[] }
  | { readonly index: number; readonly result: AiAttachResult }

export type AiAttachResult =
  | {
      readonly ok: true
      readonly added: readonly AiAttachment[]
      readonly rejected: readonly { readonly name: string; readonly code: AiAttachProblem }[]
    }
  | { readonly ok: false; readonly code: 'invalid_request' | 'failed' }

// Only explicitly attached text and files cross the bridge, never credentials.
export interface AiContext {
  readonly id: string
  readonly kind: 'selection' | 'dictionary' | 'word'
  readonly text: string
  readonly originalLength?: number
  readonly reading?: string
  readonly definition?: string
  readonly sourceName?: string
  readonly page?: number
  readonly anchor?: import('./reader').ReaderAnchor
  // Local identity for a confirmation card. prepareChat never sends this field.
  readonly wordTarget?: import('./words').ExampleTarget
  readonly source?: import('./reader').ReaderSource
}

export type AskAssistant = (purpose: Exclude<AiPurpose, 'chat'>, context: AiContext) => void

export interface AiChatTurn {
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly contexts?: readonly AiContext[]
  // 0117: files sent with this question (user turns only).
  readonly attachments?: readonly AiAttachment[]
}

export interface AiChatRequest {
  readonly turnId: string
  readonly purpose: AiPurpose
  readonly turns: readonly AiChatTurn[]
  readonly expectedTarget?: AiTarget
  // Bind a turn prepared in the renderer to the ChatGPT registration it displayed.
  readonly registrationId?: string
  // 0109: this turn may search the web (the user switched it on). ChatGPT, OpenAI
  // and Claude only; Gemini is refused with 'search_unavailable'.
  readonly webSearch?: boolean
  // 0118: the PDF page open in the reader when the question was sent. It goes to
  // the service only when the model reads it with read_current_page.
  readonly readerPage?: AiReaderPage
}

export interface AiReaderPage {
  readonly sourceName: string
  readonly page: number
  readonly text: string
  readonly pageCount?: number
  readonly assetId?: string
  readonly edition?: string
}
export const AI_READER_PAGE_LIMIT = 20_000
// The open reader offers its current page; the returned function withdraws it.
export type ReadAssistantPage = (page?: number) => Promise<AiReaderPage | null>
export type ShareReaderPage = (read: ReadAssistantPage) => () => void

// A web page an answer cites (0109). Shown as a link; opened only in the system browser.
export interface AiWebCitation {
  readonly url: string
  // UTF-16 offsets in the retained answer text.
  readonly start: number
  readonly end: number
}

export interface AiWebSource {
  readonly url: string
  readonly title: string
}

// Targets that can search the web from the assistant (0109).
export const AI_WEB_SEARCH_TARGETS: readonly AiTarget[] = ['chatgpt', 'openai', 'anthropic']

export interface AiExample {
  readonly ja: string
  readonly reading: string
  readonly zh: string
}
export interface AiExamples {
  readonly examples: readonly AiExample[]
  readonly note?: string
}
export interface AiNoteProposal {
  readonly title: string
  readonly text: string
  readonly noteId: string | null
}
export type AiSaveProposal =
  | { readonly kind: 'note'; readonly note: AiNoteProposal }
  | { readonly kind: 'examples'; readonly examples: AiExamples; readonly entryId: string | null }
  | AiChangeProposal
// 0118: changes that can be undone, which the setting lets run without asking.
// Deleting examples cannot be undone, so it always asks.
export function undoableProposal(proposal: AiSaveProposal): boolean {
  return proposal.kind !== 'delete-examples'
}
// 0118: further changes the assistant may propose. Permanent deletion is never one.
export type AiChangeProposal =
  | {
      readonly kind: 'add-words'
      readonly words: readonly { readonly headword: string; readonly reading: string }[]
    }
  | { readonly kind: 'remove-words'; readonly entryIds: readonly string[] }
  | {
      readonly kind: 'edit-note'
      readonly noteId: string
      // null keeps the title.
      readonly title: string | null
      // Markdown that replaces the whole body.
      readonly text: string
    }
  | { readonly kind: 'trash-notes'; readonly noteIds: readonly string[] }
  | {
      readonly kind: 'delete-examples'
      readonly entryId: string
      readonly exampleIds: readonly string[]
    }
// 0118: what a read tool looked at, shown under the answer.
export type AiConsultedKind =
  'word' | 'note' | 'dictionary' | 'analysis' | 'review' | 'excerpts' | 'library' | 'page'
export const AI_CONSULTED_KINDS: readonly AiConsultedKind[] = [
  'word',
  'note',
  'dictionary',
  'analysis',
  'review',
  'excerpts',
  'library',
  'page'
]
export interface AiConsultedSource {
  readonly kind: AiConsultedKind
  readonly id: string
  readonly title: string
  readonly pdfLocation?: {
    readonly edition?: string
    readonly assetId: string
    readonly page: number
  }
}

export interface AiProviderReply {
  readonly model: string | null
  readonly finishReason: string | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
}

export const AI_PROPOSAL_STATUSES = [
  'awaiting_user_confirmation',
  'completed',
  'partially_completed',
  'failed',
  'outcome_unknown'
] as const
export type AiProposalStatus = (typeof AI_PROPOSAL_STATUSES)[number]

export type AiChatEvent = { readonly turnId: string } & (
  | {
      readonly kind: 'started'
      readonly target: AiTarget
      readonly model: string
      readonly historyTruncated: boolean
    }
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'consulted'; readonly sources: readonly AiConsultedSource[] }
  | { readonly kind: 'readerPageRequest'; readonly requestId: string; readonly page: number }
  | { readonly kind: 'providerReply'; readonly reply: AiProviderReply }
  | {
      readonly kind: 'proposal'
      readonly proposalId: string
      readonly proposal: AiSaveProposal
      // 0118: run it at once (the setting is on and the change can be undone).
      readonly auto?: boolean
    }
  | {
      readonly kind: 'done'
      readonly stopped: boolean
      readonly examples?: AiExamples
      readonly examplesFailed?: boolean
      readonly toolLimit?: boolean
      // The reply ended early (length limit or another non-safety reason); its text is kept.
      readonly incomplete?: boolean
      // 0109: pages the answer cites, and how many searches the service reported.
      readonly webSources?: readonly AiWebSource[]
      readonly webCitations?: readonly AiWebCitation[]
      readonly webSearches?: number
      // The service paused its searching more times than the app continues it.
      readonly searchIncomplete?: boolean
      // Links written in the answer text when the service marked no citations;
      // shown apart, as not confirmed by the service.
      readonly webLinks?: readonly AiWebSource[]
    }
  | { readonly kind: 'error'; readonly code: AiErrorCode; readonly missing?: readonly string[] }
)
