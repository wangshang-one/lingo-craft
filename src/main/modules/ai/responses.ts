import type { AiErrorCode, AiModel } from '../../../shared/contracts/ai'
import { responsesContent, type ChatFile } from './attachments'

// OpenAI requests (0091, 0093): the models list and the Responses API, the same
// for a ChatGPT plan token and for an API key. The plan route requires store:
// false, stream: true, the conversation in `input`, no system-role items and
// none of the fields OpenAI lists as unsupported (preview limitations).

export const API_BASE = 'https://api.openai.com/v1'
export const MODELS_URL = `${API_BASE}/models`
export const RESPONSES_URL = `${API_BASE}/responses`

export interface AiHttpRequest {
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
}

export const modelsRequest = (bearer: string): AiHttpRequest => ({
  url: MODELS_URL,
  method: 'GET',
  headers: { Authorization: `Bearer ${bearer}` }
})

export interface ChatTurn {
  readonly role: 'user' | 'assistant'
  readonly content: string
  // 0117: files sent with a user turn.
  readonly files?: readonly ChatFile[]
}

export function responsesRequest(
  bearer: string,
  input: {
    model: string
    effort?: string | null
    instructions?: string
    turns: readonly ChatTurn[]
  }
): AiHttpRequest {
  return {
    url: RESPONSES_URL,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    },
    body: JSON.stringify({
      model: input.model,
      ...(input.instructions ? { instructions: input.instructions } : {}),
      ...(input.effort ? { reasoning: { effort: input.effort } } : {}),
      input: input.turns.map((turn) => ({
        role: turn.role,
        content: responsesContent(turn.content, turn.files)
      })),
      store: false,
      stream: true
    })
  }
}

const EFFORT = /^[a-z]{2,16}$/
const text = (value: unknown, limit = 100) =>
  typeof value === 'string' && value ? value.slice(0, limit) : null

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

function effortRank(level: string): number {
  const rank = EFFORT_ORDER.indexOf(level)
  return rank === -1 ? EFFORT_ORDER.length : rank
}
function efforts(model: Record<string, unknown>): {
  efforts: string[]
  defaultEffort: string | null
} {
  const list =
    model.supported_reasoning_levels ??
    model.supportedReasoningLevels ??
    model.supported_reasoning_efforts ??
    model.supportedReasoningEfforts
  const found = (Array.isArray(list) ? list : [])
    .map((item) =>
      typeof item === 'string'
        ? item
        : item && typeof item === 'object'
          ? ((item as Record<string, unknown>).effort ??
            (item as Record<string, unknown>).reasoningEffort)
          : null
    )
    .filter((value): value is string => typeof value === 'string' && EFFORT.test(value))
  const supported = [...new Set(found)]
    .sort((left, right) => effortRank(left) - effortRank(right))
    .slice(0, 8)
  const preferred =
    model.default_reasoning_level ?? model.defaultReasoningLevel ?? model.defaultReasoningEffort
  return {
    efforts: supported,
    defaultEffort: typeof preferred === 'string' && supported.includes(preferred) ? preferred : null
  }
}

// The ChatGPT plan catalog: display models only, in the server's order.
export function readPlanModels(value: unknown): AiModel[] | null {
  if (!value || typeof value !== 'object') return null
  const body = value as Record<string, unknown>
  if (!Array.isArray(body.models)) return null
  return body.models.flatMap((item) => {
    const model = (item ?? {}) as Record<string, unknown>
    const id = text(model.slug)
    return model.visibility === 'list' && id
      ? [{ id, name: text(model.display_name) ?? id, ...efforts(model) }]
      : []
  })
}

// Text-generation models from an OpenAI API key's list; embeddings, speech,
// images and moderation models cannot answer in the assistant.
const NOT_CHAT =
  /embedding|tts|whisper|transcribe|dall-e|image|moderation|realtime|audio|search-api|codex-mini|babbage|davinci/i

// The Models API lists IDs, not the allowed effort values from the model guide.
// Keep new aliases on service defaults until their exact ID is documented.
const flagshipEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
const gpt5Efforts = ['none', 'low', 'medium', 'high', 'xhigh']
const apiReasoning = new Map<string, Pick<AiModel, 'efforts' | 'defaultEffort'>>([
  ['gpt-6.2-astra', { efforts: flagshipEfforts, defaultEffort: null }],
  ['gpt-6.2-sol', { efforts: flagshipEfforts, defaultEffort: null }],
  ['gpt-6.1-terra', { efforts: ['none', ...flagshipEfforts], defaultEffort: null }],
  ['gpt-6-luna', { efforts: ['none', ...flagshipEfforts], defaultEffort: null }],
  ['gpt-5.5', { efforts: gpt5Efforts, defaultEffort: 'medium' }],
  ['gpt-5.5-2026-04-23', { efforts: gpt5Efforts, defaultEffort: 'medium' }],
  ['gpt-5.4', { efforts: gpt5Efforts, defaultEffort: 'none' }]
])

export function readApiModels(value: unknown): AiModel[] | null {
  if (!value || typeof value !== 'object') return null
  const body = value as Record<string, unknown>
  if (!Array.isArray(body.data)) return null
  return body.data
    .flatMap((item) => {
      const model = (item ?? {}) as Record<string, unknown>
      const id = text(model.id) ?? ''
      return id && /^(gpt-|o\d)/.test(id) && !NOT_CHAT.test(id)
        ? [{ id, created: Number(model.created) || 0 }]
        : []
    })
    .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
    .map(({ id }) => ({
      id,
      name: id,
      ...(apiReasoning.get(id) ?? { efforts: [], defaultEffort: null })
    }))
}

// A token count as the service reported it; null when it did not (0107: missing
// counts are unknown, never zero).
export function reportedTokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export type StreamOutcome =
  | {
      readonly kind: 'completed'
      readonly text: string
      readonly inputTokens: number | null
      readonly outputTokens: number | null
    }
  | { readonly kind: 'failed'; readonly code: AiErrorCode; readonly detail: string | null }

const ERROR_CODES: Readonly<Record<string, AiErrorCode>> = {
  subscription_sharing_user_not_eligible: 'not_eligible',
  subscription_sharing_usage_limit_exceeded: 'usage_limit',
  subscription_sharing_usage_unavailable: 'service_unavailable',
  subscription_sharing_unsupported_capability: 'unsupported',
  subscription_sharing_route_not_supported: 'unsupported',
  subscription_sharing_invalid_user: 'unauthorized',
  subscription_sharing_user_unavailable: 'service_unavailable',
  chatpass_v2_scope_not_authorized: 'plan_usage_disabled',
  chatpass_v2_invalid_authorization_context: 'plan_usage_disabled',
  invalid_api_key: 'unauthorized',
  insufficient_quota: 'usage_limit',
  usage_limit_reached: 'usage_limit',
  rate_limit_exceeded: 'rate_limited',
  model_not_found: 'unsupported',
  server_error: 'service_unavailable',
  invalid_prompt: 'request_rejected'
}

// Short, key-free text that helps explain a failure (never the request).
export const maskDetail = (value: string | null): string | null =>
  value ? value.replace(/(sk-|AIza|AQ\.)[\w.~\-]{8,}/g, '$1…').slice(0, 300) : null

const detailOf = (error: Record<string, unknown> | null, fallback: string | null) => {
  const code = typeof error?.code === 'string' ? error.code : null
  const message = typeof error?.message === 'string' ? error.message : null
  return maskDetail([code, message ?? fallback].filter(Boolean).join(': ') || null)
}

// The kind an error code or type in the body names (OpenAI puts some in "type").
const namedKind = (error: Record<string, unknown> | null): AiErrorCode | undefined =>
  (typeof error?.code === 'string' ? ERROR_CODES[error.code] : undefined) ??
  (typeof error?.type === 'string' ? ERROR_CODES[error.type] : undefined)

// Reads an error answer received before the stream opened (spec A9).
export function failureFor(status: number, bodyText: string): StreamOutcome {
  let error: Record<string, unknown> | null = null
  let detail: string | null = null
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    if (parsed.error && typeof parsed.error === 'object')
      error = parsed.error as Record<string, unknown>
    else if (typeof parsed.detail === 'string') detail = parsed.detail
  } catch {
    detail = null
  }
  const text = detailOf(error, detail)
  // A 404 is an unsupported model only when the service says it is about the model.
  const code =
    namedKind(error) ??
    (status === 404 && /\bmodel\b/i.test(text ?? '') ? 'unsupported' : statusCode(status))
  return { kind: 'failed', code, detail: text }
}

// Spec A9: the kind an HTTP status stands for when the body names none.
export const statusCode = (status: number): AiErrorCode =>
  status === 401
    ? 'unauthorized'
    : status === 403
      ? 'forbidden'
      : status === 408
        ? 'timeout'
        : status === 429
          ? 'rate_limited'
          : status >= 500
            ? 'service_unavailable'
            : status >= 400
              ? 'request_rejected'
              : 'unreadable_reply'

function* events(textBody: string): Generator<Record<string, unknown>> {
  for (const block of textBody.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data || data === '[DONE]') continue
    try {
      const event = JSON.parse(data) as unknown
      if (event && typeof event === 'object') yield event as Record<string, unknown>
    } catch {
      continue
    }
  }
}

// Reads a server-sent event stream from the Responses API. Success only with
// response.completed (OpenAI: an ended stream without it is not a success).
export function readStream(textBody: string): StreamOutcome {
  let output = ''
  for (const event of events(textBody)) {
    const response = (event.response ?? {}) as Record<string, unknown>
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string')
      output += event.delta
    else if (event.type === 'response.completed') {
      const usage = (response.usage ?? {}) as Record<string, unknown>
      return {
        kind: 'completed',
        text: output,
        inputTokens: reportedTokens(usage.input_tokens),
        outputTokens: reportedTokens(usage.output_tokens)
      }
    } else if (event.type === 'response.failed' || event.type === 'error') {
      const error = ((event.type === 'error' ? event : response.error) ?? null) as Record<
        string,
        unknown
      > | null
      return {
        kind: 'failed',
        code: namedKind(error) ?? 'service_unavailable',
        detail: detailOf(error, null)
      }
    } else if (event.type === 'response.incomplete')
      return { kind: 'failed', code: 'unreadable_reply', detail: 'response.incomplete' }
  }
  return { kind: 'failed', code: 'network', detail: 'stream ended without response.completed' }
}

export const isApiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^sk-[\x21-\x7e]{16,300}$/.test(value)
