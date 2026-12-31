import type { AiErrorCode, AiModel } from '../../../shared/contracts/ai'
import {
  maskDetail,
  reportedTokens,
  statusCode,
  type AiHttpRequest,
  type StreamOutcome
} from './responses'

// Google Gemini API with an AI Studio key (0093): REST, the key in the
// x-goog-api-key header (never in the address). Pure request building and reading.

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta'

// GenerateContent uses named thinking levels for Gemini 3 and newer.
const standard = ['low', 'medium', 'high']
const reasoning = new Map<string, readonly [string[], string]>([
  ['gemini-4-carbon', [standard, 'medium']],
  ['gemini-4-argon', [standard, 'medium']],
  ['gemini-4-neon', [[...standard, 'xhigh'], 'high']],
  ['gemini-4-hydrogen', [[...standard, 'xhigh'], 'high']],
  ['gemini-3.8-flash', [standard, 'medium']],
  ['gemini-3.6-flash', [['minimal', ...standard], 'medium']],
  ['gemini-3.5-flash-lite', [['minimal', ...standard], 'minimal']],
  ['gemini-3.1-pro-preview', [standard, 'high']],
  ['gemini-3.1-flash-lite', [['minimal', ...standard], 'minimal']],
  ['gemini-3-flash-preview', [['minimal', ...standard], 'high']],
  ['gemini-3-pro-preview', [['low', 'high'], 'high']],
  ['gemini-robotics-er-2-preview', [['minimal', ...standard], 'high']]
])

export function geminiGenerationConfig(effort: string | null | undefined, limit?: number) {
  if (!effort && limit === undefined) return undefined
  return {
    ...(limit === undefined ? {} : { maxOutputTokens: limit }),
    ...(effort ? { thinkingConfig: { thinkingLevel: effort.toUpperCase() } } : {})
  }
}

export const geminiModelsRequest = (key: string): AiHttpRequest => ({
  url: `${GEMINI_BASE}/models?pageSize=1000`,
  method: 'GET',
  headers: { 'x-goog-api-key': key }
})

export function geminiGenerateRequest(
  key: string,
  model: string,
  prompt: string,
  effort?: string | null
): AiHttpRequest {
  if (!/^[\w.-]{1,100}$/.test(model)) throw new Error('Invalid Gemini model')
  return {
    url: `${GEMINI_BASE}/models/${model}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: geminiGenerationConfig(effort)
    })
  }
}

// Models that can generate text, newest names first as the service lists them.
export function readGeminiModels(value: unknown): AiModel[] | null {
  if (!value || typeof value !== 'object') return null
  const body = value as Record<string, unknown>
  if (!Array.isArray(body.models)) return null
  return body.models.flatMap((item) => {
    const model = (item ?? {}) as Record<string, unknown>
    const name = typeof model.name === 'string' ? model.name.replace(/^models\//, '') : ''
    const methods = Array.isArray(model.supportedGenerationMethods)
      ? model.supportedGenerationMethods
      : []
    const [efforts, defaultEffort] = reasoning.get(name) ?? [[], null]
    return /^gemini-[\w.-]{1,90}$/.test(name) &&
      methods.includes('generateContent') &&
      !/embedding|tts|image|live|audio/i.test(name)
      ? [
          {
            id: name,
            name:
              typeof model.displayName === 'string' && model.displayName
                ? model.displayName.slice(0, 100)
                : name,
            efforts,
            defaultEffort
          }
        ]
      : []
  })
}

// Spec A9: the kind of a Gemini error body. RESOURCE_EXHAUSTED is a daily quota
// when a quota violation names a per-day limit, otherwise a rate limit.
export function geminiErrorCode(status: number, error: Record<string, unknown>): AiErrorCode {
  const details = JSON.stringify(error.details ?? '')
  const state = String(error.status ?? '')
  const message = String(error.message ?? '')
  if (/API_KEY_INVALID|API key not valid/i.test(details + message) || state === 'UNAUTHENTICATED')
    return 'unauthorized'
  if (status === 429 || state === 'RESOURCE_EXHAUSTED')
    return /"quotaId":"[^"]*PerDay/.test(details) ? 'usage_limit' : 'rate_limited'
  if (state === 'PERMISSION_DENIED') return 'forbidden'
  if (state === 'DEADLINE_EXCEEDED') return 'timeout'
  if ((status === 404 || state === 'NOT_FOUND') && /\bmodels?\b/i.test(message))
    return 'unsupported'
  return statusCode(status)
}

// Reads a generateContent answer (or its error).
export function readGeminiAnswer(status: number, bodyText: string): StreamOutcome {
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(bodyText) as Record<string, unknown>
  } catch {
    body = {}
  }
  if (status < 200 || status >= 300) {
    const error = (body.error ?? {}) as Record<string, unknown>
    return {
      kind: 'failed',
      code: geminiErrorCode(status, error),
      detail: maskDetail(typeof error.message === 'string' ? error.message : null)
    }
  }
  const candidates = Array.isArray(body.candidates) ? body.candidates : []
  const first = (candidates[0] ?? {}) as Record<string, unknown>
  const blocked = (body.promptFeedback as Record<string, unknown> | undefined)?.blockReason
  if (!candidates.length && blocked)
    return { kind: 'failed', code: 'refused', detail: String(blocked).slice(0, 60) }
  const parts = ((first.content as Record<string, unknown> | undefined)?.parts ?? []) as unknown[]
  const output = parts
    .map((part) => (part && typeof part === 'object' ? (part as Record<string, unknown>).text : ''))
    .filter((value): value is string => typeof value === 'string')
    .join('')
  const usage = (body.usageMetadata ?? {}) as Record<string, unknown>
  if (!output && first.finishReason && first.finishReason !== 'STOP')
    return { kind: 'failed', code: 'refused', detail: String(first.finishReason).slice(0, 60) }
  return {
    kind: 'completed',
    text: output,
    inputTokens: reportedTokens(usage.promptTokenCount),
    outputTokens: reportedTokens(usage.candidatesTokenCount)
  }
}

// AI Studio issues authorization keys as well as older standard keys.
export const isGeminiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:AIza[\w-]{20,200}|AQ\.[\w.~\-]{16,397})$/.test(value)

export const isAnthropicKey = (value: unknown): value is string =>
  typeof value === 'string' && /^sk-ant-[\x21-\x7e]{16,300}$/.test(value)
