import Anthropic from '@anthropic-ai/sdk'
import type { AiErrorCode, AiModel } from '../../shared/contracts/ai'
import {
  maskDetail,
  EXAMPLE_TOOL,
  EXAMPLE_SCHEMA,
  EXAMPLE_DESCRIPTION,
  ASSISTANT_TOOLS,
  MAX_WEB_SEARCHES,
  TURN_DEADLINE_MS,
  searchRefused,
  statusCode,
  claudeErrorCode,
  claudeContent,
  type ChatInput
} from '../modules/ai'
import { aiFailure, type AiFetch } from './chatgpt'

// Claude API with the user's Anthropic key (0093), through the official SDK (the
// only file allowed to import it). The host's fetch is passed in, so tests use a
// fake service and the app uses Electron's network stack.

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export type ClaudeOutcome =
  | { kind: 'completed'; text: string; inputTokens: number | null; outputTokens: number | null }
  | { kind: 'failed'; code: AiErrorCode; detail: string | null }

// The SDK limit covers the wait for the response headers only (not a stream's
// body). A chat request waits up to the turn deadline (spec A12: never failed for
// silence before 120 s); a catalog read or a test, 120 s.
function client(key: string, fetch: AiFetch, timeout = 120_000): Anthropic {
  return new Anthropic({
    apiKey: key,
    baseURL: 'https://api.anthropic.com',
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== 'https://api.anthropic.com') throw aiFailure('invalid_request')
      return fetch(url.href, { ...init, redirect: 'error', credentials: 'omit' })
    },
    maxRetries: 0,
    timeout
  })
}

// The app's function tools, and Claude's own web search when the user switched
// it on (0109): basic version, called directly, a bounded number of times.
function claudeTools(input: ChatInput): {
  tools?: Anthropic.ToolUnion[]
  tool_choice?: Anthropic.ToolChoice
} {
  // Past the tool budget the definitions stay (earlier rounds hold tool_use
  // blocks, which need them) and tool_choice "none" stops further calls.
  const functions: Anthropic.ToolUnion[] = input.examples
    ? input.tools
      ? ASSISTANT_TOOLS.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters as Anthropic.Tool.InputSchema
        }))
      : [{ name: EXAMPLE_TOOL, description: EXAMPLE_DESCRIPTION, input_schema: EXAMPLE_SCHEMA }]
    : []
  const web: Anthropic.ToolUnion[] = input.webSearch
    ? [
        {
          type: 'web_search_20250305',
          name: 'web_search',
          max_uses: input.webSearchLimit ?? MAX_WEB_SEARCHES
        }
      ]
    : []
  if (!functions.length && !web.length) return {}
  return {
    tools: [...functions, ...web],
    ...(functions.length
      ? {
          // "none" would also stop web search; while search is still offered the
          // instructions ask for no more function calls and the host ignores any.
          tool_choice: input.toolsDisabled
            ? web.length
              ? { type: 'auto' as const }
              : { type: 'none' as const }
            : input.examples === 'required'
              ? { type: 'tool' as const, name: EXAMPLE_TOOL }
              : { type: 'auto' as const }
        }
      : {})
  }
}

// No finalMessage buffering: each SDK event is handed to the pure decoder.
export async function claudeChat(
  key: string,
  fetch: AiFetch,
  input: ChatInput,
  signal: AbortSignal,
  event: (value: unknown) => void
): Promise<void> {
  let handlerError: unknown = undefined
  try {
    const stream = await client(key, fetch, TURN_DEADLINE_MS).messages.create(
      {
        model: input.model,
        max_tokens:
          input.providerOutputDefault && input.maxOutputTokens
            ? Math.min(input.maxOutputTokens, 16_384)
            : 4096,
        stream: true,
        system: input.instructions,
        ...claudeTools(input),
        ...(input.effort
          ? { output_config: { effort: input.effort as (typeof EFFORTS)[number] } }
          : {}),
        messages: [
          ...input.turns.map((turn) => ({
            role: turn.role,
            content: claudeContent(turn.content, turn.files) as
              string | Anthropic.ContentBlockParam[]
          })),
          ...(input.exchanges ?? []).flatMap((exchange) => [
            {
              role: 'assistant' as const,
              content: exchange.output as Anthropic.ContentBlockParam[]
            },
            // A paused search turn (no calls) continues from the assistant message itself.
            ...(exchange.calls.length
              ? [
                  {
                    role: 'user' as const,
                    content: exchange.calls.map((call, index) => ({
                      type: 'tool_result' as const,
                      tool_use_id: call.id,
                      content: exchange.results[index]
                    }))
                  }
                ]
              : [])
          ])
        ]
      },
      { signal }
    )
    for await (const item of stream) {
      try {
        event(item)
      } catch (error) {
        handlerError = error
        throw error
      }
    }
  } catch (error) {
    // The app's own stop (such as the reply limit) passes through unchanged.
    if (error === handlerError) throw error
    const result = failure(error)
    throw aiFailure(
      input.webSearch && searchRefused(result.code, result.detail)
        ? 'search_unavailable'
        : result.code
    )
  }
}

// Spec A9: the SDK's errors by the error type in the body, then by status. A
// 404 is an unsupported model only when it names the model; a low credit
// balance (sent as 400) is the quota.
export function failure(error: unknown): ClaudeOutcome & { kind: 'failed' } {
  const detail = maskDetail(error instanceof Error ? error.message : null)
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return { kind: 'failed', code: 'timeout', detail: null }
  if (error instanceof Anthropic.APIConnectionError)
    return { kind: 'failed', code: 'network', detail: null }
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    const body = (error.error ?? {}) as { error?: { type?: unknown } }
    const named = claudeErrorCode(body.error?.type)
    const code: AiErrorCode = /credit balance/i.test(String(detail))
      ? 'usage_limit'
      : named === 'unsupported' || (!named && error.status === 404)
        ? /\bmodel\b/i.test(String(detail))
          ? 'unsupported'
          : 'request_rejected'
        : (named ?? statusCode(error.status))
    return { kind: 'failed', code, detail }
  }
  if (error instanceof Anthropic.APIUserAbortError)
    return { kind: 'failed', code: 'network', detail: null }
  // An `event: error` inside the stream: the SDK throws an APIError with no
  // status, the error type on the error itself and in its body.
  if (error instanceof Anthropic.APIError) {
    const body = (error.error ?? {}) as { error?: { type?: unknown } }
    const code =
      claudeErrorCode(error.type) ?? claudeErrorCode(body.error?.type) ?? 'service_unavailable'
    return {
      kind: 'failed',
      code: /credit balance/i.test(String(detail)) ? 'usage_limit' : code,
      detail
    }
  }
  return { kind: 'failed', code: 'unreadable_reply', detail }
}

export async function claudeModels(
  key: string,
  fetch: AiFetch
): Promise<AiModel[] | (ClaudeOutcome & { kind: 'failed' })> {
  try {
    const models: AiModel[] = []
    // Iterating the page fetches the following pages too.
    for await (const model of client(key, fetch).models.list({ limit: 100 })) {
      const effort = (model.capabilities?.effort ?? null) as Record<string, unknown> | null
      const supported = effort?.supported
        ? EFFORTS.filter(
            (level) => (effort[level] as { supported?: boolean } | undefined)?.supported === true
          )
        : []
      const search = model.capabilities?.server_tools?.web_search?.supported
      const limit = model.max_tokens
      models.push({
        id: model.id,
        name: model.display_name || model.id,
        efforts: supported,
        defaultEffort: null,
        ...(typeof search === 'boolean' ? { webSearch: search } : {}),
        ...(typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0
          ? { maxOutputTokens: limit }
          : {})
      })
      if (models.length >= 200) break
    }
    return models
  } catch (error) {
    return failure(error)
  }
}

// One short message. Thinking is left to the model's default; a supported effort
// is sent when the user chose one.
export async function claudeReply(
  key: string,
  fetch: AiFetch,
  input: { model: string; effort: string | null; prompt: string }
): Promise<ClaudeOutcome> {
  try {
    const message = await client(key, fetch)
      .messages.stream({
        model: input.model,
        max_tokens: 2048,
        ...(input.effort
          ? { output_config: { effort: input.effort as (typeof EFFORTS)[number] } }
          : {}),
        messages: [{ role: 'user', content: input.prompt }]
      })
      .finalMessage()
    if (message.stop_reason === 'refusal') return { kind: 'failed', code: 'refused', detail: null }
    const text = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('')
    return {
      kind: 'completed',
      text,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens
    }
  } catch (error) {
    return failure(error)
  }
}
