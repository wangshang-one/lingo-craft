import type {
  AiErrorCode,
  AiTarget,
  AiExamples,
  AiProviderReply,
  AiWebCitation,
  AiWebSource
} from '../../../shared/contracts/ai'
import { failureFor, reportedTokens } from './responses'
import { geminiErrorCode } from './gemini'
import { EXAMPLE_TOOL, readExamples } from './examples'
import type { ChatToolCall } from './tools'
import { mergeWebSources, webSource } from './web'

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
// Gemini finish reasons counted as a refusal; any other early end is incomplete (spec A8).
const GEMINI_REFUSALS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY'
])
// Spec A9: the kinds of Claude's error types (an error event inside the stream).
const CLAUDE_ERRORS: Readonly<Record<string, AiErrorCode>> = {
  invalid_request_error: 'request_rejected',
  request_too_large: 'request_rejected',
  authentication_error: 'unauthorized',
  permission_error: 'forbidden',
  not_found_error: 'unsupported',
  billing_error: 'usage_limit',
  rate_limit_error: 'rate_limited',
  timeout_error: 'timeout',
  api_error: 'service_unavailable',
  overloaded_error: 'service_unavailable'
}
export const claudeErrorCode = (type: unknown): AiErrorCode | undefined =>
  typeof type === 'string' && Object.hasOwn(CLAUDE_ERRORS, type) ? CLAUDE_ERRORS[type] : undefined
export type ChatOutcome =
  | {
      ok: true
      inputTokens: number | null
      outputTokens: number | null
      examples?: AiExamples
      rawTool?: string
      examplesFailed?: boolean
      calls?: readonly ChatToolCall[]
      output?: readonly unknown[]
      // 0109: cited web pages, and searches the service reported (null: not reported).
      webSources?: readonly AiWebSource[]
      webCitations?: readonly AiWebCitation[]
      webSearches?: number | null
      searchIncomplete?: boolean
      // Claude paused a long search turn; send the output back to continue.
      paused?: boolean
      // The service ended early (length limit or another non-safety reason):
      // the text received is kept and marked incomplete (spec A3, A8).
      incomplete?: boolean
    }
  | { ok: false; code: AiErrorCode }

// Incremental SSE framing, independent of network chunk boundaries. SDK events
// use event() directly. Completion must be explicit, never inferred from EOF.
export function createChatStream(target: AiTarget, delta: (text: string) => void) {
  let pending = ''
  let outcome: ChatOutcome | null = null
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  let stopReason: string | null = null
  let returnedModel: string | null = null
  const providerLabel = (value: unknown) =>
    typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value) ? value : null
  const tools = new Map<string, { id: string; name: string; json: string }>()
  const output = new Map<string, Record<string, unknown>>()
  const geminiParts: unknown[] = []
  let webSources: AiWebSource[] = []
  let webSearches: number | null = null
  let searchIncomplete = false
  let paused = false
  let incomplete = false
  // Claude's own search call: its query arrives as JSON pieces.
  const serverInputs = new Map<string, string>()
  // OpenAI search calls by item id, with their action type once known. They are
  // gathered from every place a stream may report them (item events and the
  // final response), so each call counts once however the service reports it.
  const searchCalls = new Map<string, unknown>()
  const textParts = new Map<string, { start: number; text: string; contiguous: boolean }>()
  const completedText = new Map<string, string>()
  const claims = new Map<string, { part: string; url: string; start: number; end: number }>()
  const textAliases = new Map<string, string>()
  const textIdentities = new Map<string, string>()
  const textPositions = new Map<string, { output: number; content: number }>()
  let delivered = ''
  const partKey = (id: unknown, index: unknown) =>
    typeof id === 'string' || typeof id === 'number' ? `${id}:${index ?? 0}` : null
  function openAiPart(id: unknown, outputIndex: unknown, contentIndex: unknown): string | null {
    const idPart = partKey(id, contentIndex)
    const indexPart = partKey(outputIndex, contentIndex)
    const idKey = idPart === null ? null : 'id:' + idPart
    const indexKey = indexPart === null ? null : 'index:' + indexPart
    const byId = idKey === null ? undefined : textAliases.get(idKey)
    const byIndex = indexKey === null ? undefined : textAliases.get(indexKey)
    if (byId && byIndex && byId !== byIndex) {
      fail('unreadable_reply')
      return null
    }
    const part = byId ?? byIndex ?? idKey ?? indexKey
    if (!part) return null
    if (idKey) {
      const identity = textIdentities.get(part)
      if (identity && identity !== idKey) {
        fail('unreadable_reply')
        return null
      }
      textIdentities.set(part, idKey)
      textAliases.set(idKey, part)
    }
    if (indexKey) textAliases.set(indexKey, part)
    if (typeof outputIndex === 'number')
      textPositions.set(part, {
        output: outputIndex,
        content: typeof contentIndex === 'number' ? contentIndex : 0
      })
    return part
  }
  function completeOpenAiText(finalParts: ReadonlyMap<string, string>): boolean {
    let parts = [...finalParts]
    if (!parts.length && completedText.size) {
      // Account streams may omit the output list at completion. Keep delivered
      // parts and merge any final blocks supplied by the earlier item events.
      const known = new Map([...textParts].map(([key, block]) => [key, block.text]))
      for (const [key, text] of completedText) known.set(key, text)
      parts = [...known]
      if (parts.every(([key]) => textPositions.has(key)))
        parts.sort(([left], [right]) => {
          const a = textPositions.get(left)!
          const b = textPositions.get(right)!
          return a.output - b.output || a.content - b.content
        })
    }
    if (!parts.length) return true
    const text = parts.map(([, content]) => content).join('')
    // The renderer receives append-only updates. A contradictory completion is
    // an error, while an exact prefix can be completed without repeating text.
    if (!text.startsWith(delivered)) return false
    const suffix = text.slice(delivered.length)
    completedText.clear()
    textParts.clear()
    let start = 0
    for (const [part, content] of parts) {
      completedText.set(part, content)
      textParts.set(part, { start, text: content, contiguous: true })
      start += content.length
    }
    delivered = text
    if (suffix) delta(suffix)
    return true
  }
  function citeOpenAi(part: string | null, annotation: Record<string, unknown>) {
    if (annotation.type !== 'url_citation') return
    const source = cite(annotation.url, annotation.title)
    const start = annotation.start_index
    const end = annotation.end_index
    if (
      !source ||
      !part ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      claims.size >= 64
    )
      return
    claims.set(JSON.stringify([part, source.url, start, end]), {
      part,
      url: source.url,
      start,
      end
    })
  }
  function locatedCitations(): AiWebCitation[] {
    return [...claims.values()].flatMap(({ part, url, start, end }) => {
      const block = textParts.get(part)
      if (!block?.contiguous || end > block.text.length) return []
      const complete = completedText.get(part)
      if (complete !== undefined && complete !== block.text) return []
      const characters = Array.from(block.text)
      if (end > characters.length) return []
      const from = block.start + characters.slice(0, start).join('').length
      const to = from + characters.slice(start, end).join('').length
      return [{ url, start: from, end: to }]
    })
  }
  const noteOpenAiItem = (
    entry: Record<string, unknown>,
    outputIndex: unknown,
    finalParts?: Map<string, string>
  ) => {
    if (entry.type === 'function_call') {
      const key = String(entry.id ?? outputIndex)
      const prior = tools.get(key)
      tools.set(key, {
        id: String(entry.call_id ?? prior?.id ?? key),
        name: String(entry.name),
        json:
          typeof entry.arguments === 'string' && entry.arguments
            ? entry.arguments
            : (prior?.json ?? '')
      })
    }
    if (entry.type === 'web_search_call') {
      const id = String(entry.id ?? outputIndex)
      const action = object(entry.action).type
      searchCalls.set(id, action ?? searchCalls.get(id))
    }
    if (entry.type === 'message' && Array.isArray(entry.content))
      entry.content.forEach((content, index) => {
        const block = object(content)
        const part = openAiPart(entry.id, outputIndex, index)
        if (part && block.type === 'output_text' && typeof block.text === 'string')
          finalParts?.set(part, block.text)
        if (Array.isArray(block.annotations))
          for (const note of block.annotations) citeOpenAi(part, object(note))
      })
  }
  const cite = (url: unknown, title: unknown) => {
    const source = webSource(url, title)
    if (source) webSources = mergeWebSources(webSources, [source])
    return source
  }
  const fail = (code: AiErrorCode) => {
    outcome = { ok: false, code }
  }
  const usage = (value: unknown, input: string, output: string) => {
    const data = object(value)
    inputTokens = reportedTokens(data[input]) ?? inputTokens
    outputTokens = reportedTokens(data[output]) ?? outputTokens
  }
  function evidence(): Pick<Extract<ChatOutcome, { ok: true }>, 'webSources' | 'webCitations'> {
    const webCitations = locatedCitations()
    return {
      ...(webSources.length ? { webSources } : {}),
      ...(webCitations.length ? { webCitations } : {})
    }
  }
  const done = () => {
    outcome = {
      ok: true,
      inputTokens,
      outputTokens,
      ...evidence(),
      ...(webSearches !== null ? { webSearches } : {}),
      ...(searchIncomplete ? { searchIncomplete } : {}),
      ...(paused ? { paused } : {}),
      ...(incomplete ? { incomplete } : {})
    }
  }
  // An early end that is not a refusal keeps what was received (spec A3, A8).
  const cut = () => {
    incomplete = true
    done()
  }
  function event(value: unknown): void {
    if (outcome && !outcome.ok) return
    const item = object(value)
    if (target === 'anthropic') {
      if (item.type === 'message_start') {
        const message = object(item.message)
        returnedModel = providerLabel(message.model)
        usage(message.usage, 'input_tokens', 'output_tokens')
      }
      if (item.type === 'content_block_delta') {
        const part = object(item.delta)
        if (part.type === 'text_delta' && typeof part.text === 'string') delta(part.text)
        if (part.type === 'input_json_delta' && typeof part.partial_json === 'string') {
          const tool = tools.get(String(item.index))
          if (tool) tool.json += part.partial_json
          const server = serverInputs.get(String(item.index))
          if (server !== undefined) serverInputs.set(String(item.index), server + part.partial_json)
        }
        // Citations of a text block: shown as sources, and kept on the block so a
        // later round can send it back as the service gave it.
        if (part.type === 'citations_delta') {
          const citation = object(part.citation)
          if (citation.type === 'web_search_result_location') cite(citation.url, citation.title)
          const cited = output.get(String(item.index))
          if (cited)
            cited.citations = [...(Array.isArray(cited.citations) ? cited.citations : []), citation]
        }
        const block = output.get(String(item.index))
        if (block && part.type === 'text_delta')
          block.text = String(block.text ?? '') + String(part.text ?? '')
        if (block && part.type === 'thinking_delta')
          block.thinking = String(block.thinking ?? '') + String(part.thinking ?? '')
        if (block && part.type === 'signature_delta')
          block.signature = String(block.signature ?? '') + String(part.signature ?? '')
      }
      if (item.type === 'content_block_start') {
        const block = object(item.content_block)
        output.set(String(item.index), { ...block })
        if (block.type === 'tool_use')
          tools.set(String(item.index), {
            id: String(block.id ?? item.index),
            name: String(block.name),
            json: ''
          })
        if (block.type === 'server_tool_use') serverInputs.set(String(item.index), '')
        if (
          block.type === 'web_search_tool_result' &&
          object(block.content).type === 'web_search_tool_result_error'
        ) {
          searchIncomplete = true
        }
      }
      if (item.type === 'content_block_stop') {
        const json = serverInputs.get(String(item.index))
        const block = output.get(String(item.index))
        if (json !== undefined && block) {
          try {
            block.input = JSON.parse(json || '{}')
          } catch {
            block.input = {}
          }
        }
      }
      if (item.type === 'message_delta') {
        usage(item.usage, 'input_tokens', 'output_tokens')
        const searches = reportedTokens(
          object(object(item.usage).server_tool_use).web_search_requests
        )
        if (searches !== null) webSearches = searches
        stopReason = String(object(item.delta).stop_reason ?? '')
      }
      if (item.type === 'message_stop') {
        if (stopReason === 'refusal') fail('refused')
        else if (stopReason === 'pause_turn') {
          paused = true
          done()
        } else if (
          stopReason === 'end_turn' ||
          stopReason === 'tool_use' ||
          stopReason === 'stop_sequence'
        )
          done()
        else cut()
      }
      if (item.type === 'error')
        fail(claudeErrorCode(object(item.error).type) ?? 'service_unavailable')
    } else if (target === 'gemini') {
      returnedModel = providerLabel(item.modelVersion) ?? returnedModel
      if (item.error) {
        const error = object(item.error)
        const status = Number(error.code)
        fail(geminiErrorCode(Number.isSafeInteger(status) && status >= 400 ? status : 500, error))
        return
      }
      usage(item.usageMetadata, 'promptTokenCount', 'candidatesTokenCount')
      if (object(item.promptFeedback).blockReason) {
        fail('refused')
        return
      }
      const candidate = object(Array.isArray(item.candidates) ? item.candidates[0] : null)
      const parts = object(candidate.content).parts
      if (Array.isArray(parts))
        for (const part of parts) {
          const block = object(part)
          geminiParts.push(block)
          if (typeof block.text === 'string' && !block.thought) delta(block.text)
          if (block.functionCall) {
            const call = object(block.functionCall)
            tools.set(String(tools.size), {
              id: String(call.id ?? `gemini-${tools.size}`),
              name: String(call.name),
              json: JSON.stringify(call.args ?? {})
            })
          }
        }
      if (candidate.finishReason) stopReason = providerLabel(candidate.finishReason)
      if (candidate.finishReason === 'STOP') done()
      else if (candidate.finishReason)
        if (GEMINI_REFUSALS.has(String(candidate.finishReason))) fail('refused')
        else cut()
      // Gemini may send a final usage-only event after the finish event.
      if (outcome?.ok) done()
    } else {
      if (outcome?.ok) return
      const response = object(item.response)
      returnedModel = providerLabel(response.model) ?? returnedModel
      if (item.type === 'response.output_item.added' || item.type === 'response.output_item.done') {
        const call = object(item.item)
        if (item.type === 'response.output_item.done' || call.type === 'function_call')
          output.set(String(call.id ?? item.output_index), call)
        noteOpenAiItem(
          call,
          item.output_index,
          item.type === 'response.output_item.done' ? completedText : undefined
        )
      }
      if (
        item.type === 'response.function_call_arguments.delta' &&
        typeof item.delta === 'string'
      ) {
        const tool = tools.get(String(item.item_id ?? item.output_index))
        if (tool) tool.json += item.delta
      }
      if (item.type === 'response.function_call_arguments.done') {
        const tool = tools.get(String(item.item_id ?? item.output_index))
        if (tool && typeof item.arguments === 'string') tool.json = item.arguments
      }
      if (item.type === 'response.output_text.delta' && typeof item.delta === 'string') {
        const key = openAiPart(item.item_id, item.output_index, item.content_index)
        if (outcome) return
        if (key) {
          const block = textParts.get(key) ?? {
            start: delivered.length,
            text: '',
            contiguous: true
          }
          block.contiguous =
            block.contiguous && block.start + block.text.length === delivered.length
          block.text += item.delta
          textParts.set(key, block)
        }
        delivered += item.delta
        delta(item.delta)
      }
      if (item.type === 'response.output_text.done' && typeof item.text === 'string') {
        const key = openAiPart(item.item_id, item.output_index, item.content_index)
        if (key) completedText.set(key, item.text)
      }
      // 0109: citations may come as their own events while the text streams.
      if (item.type === 'response.output_text.annotation.added') {
        citeOpenAi(
          openAiPart(item.item_id, item.output_index, item.content_index),
          object(item.annotation)
        )
      }
      if (
        typeof item.type === 'string' &&
        item.type.startsWith('response.web_search_call.') &&
        typeof item.item_id === 'string' &&
        !searchCalls.has(item.item_id)
      )
        searchCalls.set(item.item_id, undefined)
      if (item.type === 'response.refusal.delta') fail('refused')
      if (item.type === 'response.completed') {
        const completed = response.output
        const finalParts = new Map<string, string>()
        // The ChatGPT plan route sends an empty list here when web search is
        // offered (seen 2026-11-17); the items already received then stay.
        if (Array.isArray(completed) && completed.length) {
          output.clear()
          tools.clear()
          completed.forEach((part, index) => {
            output.set(String(index), object(part))
            noteOpenAiItem(object(part), index, finalParts)
          })
        }
        if (outcome) return
        if (response.status !== undefined && response.status !== 'completed') {
          stopReason =
            providerLabel(object(response.incomplete_details).reason) ??
            providerLabel(response.status)
          if (response.status === 'incomplete') {
            usage(response.usage, 'input_tokens', 'output_tokens')
            if (stopReason === 'content_filter') fail('refused')
            else cut()
          } else {
            const failure = failureFor(500, JSON.stringify({ error: response.error ?? null }))
            fail(failure.kind === 'failed' ? failure.code : 'unreadable_reply')
          }
          return
        }
        if (!completeOpenAiText(finalParts)) {
          fail('unreadable_reply')
          return
        }
        stopReason = 'completed'
        // 0109: searches seen anywhere in the stream; opening or reading a page
        // is not a search. None seen: the host decides (0 when it asked to search).
        if (searchCalls.size)
          webSearches = [...searchCalls.values()].filter(
            (action) => action === undefined || action === 'search'
          ).length
        usage(response.usage, 'input_tokens', 'output_tokens')
        done()
      }
      if (item.type === 'response.failed' || item.type === 'error') {
        stopReason = 'failed'
        const failure = failureFor(
          500,
          JSON.stringify({ error: item.type === 'error' ? item : object(item.response).error })
        )
        fail(failure.kind === 'failed' ? failure.code : 'unreadable_reply')
      }
      if (item.type === 'response.incomplete') {
        stopReason = providerLabel(object(response.incomplete_details).reason) ?? 'incomplete'
        usage(response.usage, 'input_tokens', 'output_tokens')
        if (stopReason === 'content_filter') fail('refused')
        else cut()
      }
    }
  }
  function block(value: string): void {
    const data = value
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data || data === '[DONE]') return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      fail('unreadable_reply')
      return
    }
    // The host's own stop (such as the reply limit) passes through unchanged.
    event(parsed)
  }
  return {
    event,
    push(text: string) {
      pending += text
      if (pending.length > 1_000_000) {
        fail('unreadable_reply')
        pending = ''
        return
      }
      let match: RegExpExecArray | null
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        block(pending.slice(0, match.index))
        pending = pending.slice(match.index + match[0].length)
      }
    },
    evidence,
    details(): AiProviderReply {
      return {
        model: returnedModel,
        finishReason: providerLabel(stopReason),
        inputTokens,
        outputTokens
      }
    },
    finish(): ChatOutcome {
      if (pending.trim()) return { ok: false, code: 'network' }
      if (!outcome) return { ok: false, code: 'network' }
      // A cut-off reply never runs its (possibly partial) tool calls.
      if (outcome.ok && outcome.incomplete) return outcome
      if (!outcome.ok || outcome.paused) {
        if (outcome.ok && target === 'anthropic')
          return { ...outcome, output: [...output.values()] }
        return outcome
      }
      if (!tools.size) return outcome
      const calls = [...tools.values()]
      if (calls.some((call) => call.name !== EXAMPLE_TOOL)) {
        if (target === 'anthropic') {
          for (const [index, call] of tools) {
            const block = output.get(index)
            if (block) {
              try {
                block.input = JSON.parse(call.json || '{}')
              } catch {
                block.input = {}
              }
            }
          }
        }
        return {
          ...outcome,
          calls,
          output:
            target === 'gemini'
              ? geminiParts
              : [...output.values()].map((item) => {
                  if (item.type !== 'function_call') return item
                  const call = calls.find((call) => call.id === item.call_id)
                  return call ? { ...item, arguments: call.json } : item
                })
        }
      }
      let examples: AiExamples | null = null
      if (calls.length === 1 && calls[0].name === EXAMPLE_TOOL) {
        try {
          examples = readExamples(JSON.parse(calls[0].json))
        } catch {
          /* Keep invalid candidates as text. */
        }
      }
      return examples
        ? { ...outcome, examples }
        : { ...outcome, rawTool: calls.map((tool) => tool.json).join('\n'), examplesFailed: true }
    }
  }
}
