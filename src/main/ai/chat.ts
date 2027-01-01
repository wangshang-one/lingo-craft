import { randomUUID } from 'node:crypto'
import { REPLY_FILE_INSTRUCTIONS } from '../../shared/contracts/reply-files'
import {
  AI_WEB_SEARCH_TARGETS,
  AI_PROPOSAL_STATUSES,
  undoableProposal,
  type AiChatEvent,
  type AiChatRequest,
  type AiChoice,
  type AiModel,
  type AiProvider,
  type AiTarget,
  type AiResult,
  type AiReaderPage,
  type AiProposalStatus,
  type AiWebCitation,
  type AiWebSource
} from '../../shared/contracts/ai'
import {
  chatRequest,
  createChatStream,
  failureFor,
  mergeWebSources,
  prepareChat,
  readGeminiAnswer,
  searchRefused,
  validChatRequest,
  validReaderPage,
  WEB_SEARCH_INSTRUCTIONS,
  MAX_WEB_SEARCHES,
  linkedWebSources
} from '../modules/ai'

// Times a paused Claude search turn is continued (0109).
const MAX_PAUSES = 2
// Characters of one reply shown and kept (spec A3).
const MAX_REPLY_CHARACTERS = 100_000
// Thrown when a reply reaches MAX_REPLY_CHARACTERS: the turn ends as incomplete.
class ReplyLimit extends Error {}
import { readExamplesJson, requestAttachmentIds, type ChatInput } from '../modules/ai'
import {
  TOOL_INSTRUCTIONS,
  readToolRequest,
  readSaveProposal,
  readExamples,
  MAX_TOOL_CALLS,
  TURN_DEADLINE_MS,
  type ChatExchange
} from '../modules/ai'
import type { LibraryReader } from './library-tools'
import { aiFailure, failureCode, type AiFetch, type BoundChatgptAccess } from './chatgpt'
import { claudeChat } from './anthropic'

// Only one current request; transcript ownership stays in renderer memory.
export function createChatHost(deps: {
  fetch: AiFetch
  connection(): Promise<{ target: AiTarget; choice: AiChoice }>
  credential(target: AiTarget, registrationId?: string): Promise<string | BoundChatgptAccess>
  authorizeApi?(provider: AiProvider, bearer: string): Promise<void>
  resolveChoice(
    target: AiTarget,
    choice: AiChoice,
    credential: string | BoundChatgptAccess
  ): Promise<AiChoice & Pick<AiModel, 'webSearch' | 'maxOutputTokens'>>
  tools?: LibraryReader
  files?: import('./attachments').AttachmentHost['files']
  // 0118: the user lets changes that can be undone run without asking.
  autoApply?: () => Promise<boolean>
  // Tests use a short deadline; the app always uses TURN_DEADLINE_MS.
  turnDeadlineMs?: number
}) {
  const listeners = new Set<(event: AiChatEvent) => void>()
  let active: {
    id: string
    controller: AbortController
    target: AiTarget | null
    finish(): void
    clientReply?: {
      id: string
      kind: 'readerPageRequest' | 'proposal'
      accept(value: unknown): void
    }
  } | null = null
  function emit(event: AiChatEvent): void {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        /* A closed page cannot affect cleanup. */
      }
    }
  }
  function cancel(id?: string): void {
    if (!active || (id !== undefined && id !== active.id)) return
    const current = active
    active = null
    current.controller.abort()
    current.finish()
  }
  async function waitForClient(
    event: Extract<AiChatEvent, { kind: 'readerPageRequest' | 'proposal' }>,
    id: string,
    controller: AbortController,
    timeout: number
  ): Promise<unknown> {
    const running = active
    if (!running || running.id !== event.turnId || running.controller !== controller) return null
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop = () => {}
    try {
      return await new Promise<unknown>((resolve) => {
        stop = () => resolve(null)
        running.clientReply = { id, kind: event.kind, accept: resolve }
        signal.addEventListener('abort', stop, { once: true })
        timer = setTimeout(stop, timeout)
        emit(event)
      })
    } finally {
      delete running.clientReply
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }
  async function requestedPage(
    turnId: string,
    controller: AbortController,
    page: number
  ): Promise<AiReaderPage | null> {
    const id = randomUUID()
    const value = await waitForClient(
      { turnId, kind: 'readerPageRequest', requestId: id, page },
      id,
      controller,
      3000
    )
    return validReaderPage(value) ? value : null
  }
  async function run(request: AiChatRequest, controller: AbortController): Promise<void> {
    let target: AiTarget | null = null
    // 0109: the user switched web search on for this turn.
    const webSearch = request.webSearch === true
    // Search is offered while the turn's budget lasts, and never again once the
    // user's own data has been read in this turn: a page could otherwise lead
    // the model to carry that data out in a search or page address.
    let searchAllowed = webSearch
    let searchIncomplete = false
    let webSources: AiWebSource[] = []
    const webCitations: AiWebCitation[] = []
    let webSearches = 0
    let pauses = 0
    let streamedText = 0
    // Past the reply limit the text received is kept and the turn ends as
    // incomplete, not failed (spec A3).
    let replyCut = false
    function emitText(text: string): void {
      if (replyCut) return
      const room = MAX_REPLY_CHARACTERS - streamedText
      const part = text.length > room ? text.slice(0, room) : text
      if (part) {
        streamedText += part.length
        send({ turnId: request.turnId, kind: 'delta', text: part })
      }
      if (text.length > room) {
        replyCut = true
        throw new ReplyLimit()
      }
    }
    // Answer text of the whole turn, to find cited links when no markers came.
    let answerText = ''
    // Spec A12: one deadline for the whole turn; reaching it is the timeout kind.
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(deps.turnDeadlineMs ?? TURN_DEADLINE_MS)
    ])
    const send = (event: AiChatEvent) => {
      if (active?.controller === controller && !controller.signal.aborted) emit(event)
    }
    // An OpenAI stream is complete when it ends, so no search call seen means 0;
    // Claude reports its own count.
    const reportedSearches = (value: number | null | undefined) =>
      value ?? (target === 'anthropic' ? null : 0)
    const citationOffset = (citation: AiWebCitation, start: number): AiWebCitation => ({
      ...citation,
      start: citation.start + start,
      end: citation.end + start
    })
    let pendingEvidence:
      | (() => {
          webSources?: readonly AiWebSource[]
          webCitations?: readonly AiWebCitation[]
        })
      | undefined
    if (webSearch && active?.controller === controller) {
      active.finish = () => {
        const pending = pendingEvidence?.()
        const sources = mergeWebSources(webSources, pending?.webSources)
        const citations = [...webCitations, ...(pending?.webCitations ?? [])].slice(0, 64)
        emit({
          turnId: request.turnId,
          kind: 'done',
          stopped: true,
          ...(sources.length ? { webSources: sources } : {}),
          ...(citations.length ? { webCitations: citations } : {})
        })
      }
    }
    const webResult = () => {
      // Links written in the text are shown apart from confirmed sources: the
      // service did not mark them as citations, so they may not come from a search.
      const webLinks = webSearch && !webSources.length ? linkedWebSources(answerText) : []
      return webSearch
        ? {
            webSearches,
            ...(webSources.length ? { webSources } : {}),
            ...(webCitations.length ? { webCitations } : {}),
            ...(webLinks.length ? { webLinks } : {}),
            ...(searchIncomplete ? { searchIncomplete } : {})
          }
        : {}
    }
    let callsUsed = 0
    let toolExamples: import('../../shared/contracts/ai').AiExamples | undefined
    // An early end keeps the candidates and limits found so far (spec A3, A8).
    const sendIncomplete = () =>
      send({
        turnId: request.turnId,
        kind: 'done',
        stopped: false,
        incomplete: true,
        ...webResult(),
        ...(toolExamples ? { examples: toolExamples } : {}),
        ...(!toolExamples && request.purpose === 'examples' ? { examplesFailed: true } : {}),
        ...(callsUsed >= MAX_TOOL_CALLS ? { toolLimit: true } : {})
      })
    try {
      const connection = await deps.connection()
      target = connection.target
      if (active?.controller === controller) active.target = target
      if (
        (request.expectedTarget && target !== request.expectedTarget) ||
        (request.registrationId && target !== 'chatgpt')
      )
        throw aiFailure('unauthorized')
      const credential = await deps.credential(target, request.registrationId)
      const bound = typeof credential === 'string' ? undefined : credential
      const bearer = typeof credential === 'string' ? credential : credential.token
      const {
        model,
        effort,
        maxOutputTokens,
        webSearch: modelSearch
      } = await deps.resolveChoice(target, connection.choice, credential)
      if (!model) throw aiFailure('unsupported')
      // Gemini's search needs its suggestions shown as Google requires: not yet.
      if (webSearch && (!AI_WEB_SEARCH_TARGETS.includes(target) || modelSearch === false))
        throw aiFailure('search_unavailable')
      signal.throwIfAborted()
      const ids = requestAttachmentIds(request)
      const result = ids.length ? await deps.files?.(ids) : undefined
      signal.throwIfAborted()
      if (ids.length && !result?.ok) {
        send({
          turnId: request.turnId,
          kind: 'error',
          code: 'attachment_missing',
          missing: result?.missing ?? ids
        })
        return
      }
      const prepared = prepareChat(request, result?.ok ? result.files : new Map())
      send({
        turnId: request.turnId,
        kind: 'started',
        target,
        model,
        historyTruncated: prepared.truncated
      })
      const input: ChatInput = {
        model,
        effort,
        instructions:
          prepared.instructions +
          `\n本轮请求发送给已选择的模型 ID ${JSON.stringify(model)}。用户提到模型时可以用此信息理解指代。训练数据截止日等服务元数据需要有可靠出处。` +
          '\n生成或修改例句时调用 example_candidates。' +
          (deps.tools ? TOOL_INSTRUCTIONS : '') +
          (deps.tools && request.readerPage?.pageCount
            ? '\n这轮打开了 PDF。read_current_page 返回发送时所在页及总页数，read_document_page(page) 读取同一份 PDF 的其他页。'
            : '') +
          (webSearch ? WEB_SEARCH_INSTRUCTIONS : '') +
          (request.purpose === 'chat' ? `\n${REPLY_FILE_INSTRUCTIONS}` : ''),
        turns: prepared.turns,
        providerOutputDefault: request.purpose === 'chat',
        maxOutputTokens,
        webSearch,
        // With search on, examples are not forced on the first request, so the
        // model can search before it gives them.
        examples: request.purpose === 'examples' && !webSearch ? 'required' : 'auto'
      }
      const exchanges: ChatExchange[] = []
      const proposed = new Map<string, string>()
      const baseInstructions = input.instructions
      for (;;) {
        input.tools = !!deps.tools
        input.toolsDisabled = callsUsed >= MAX_TOOL_CALLS
        input.webSearch = searchAllowed && webSearches < MAX_WEB_SEARCHES
        input.webSearchLimit = MAX_WEB_SEARCHES - webSearches
        // Spec A5: at a budget the model is told to answer from what it has.
        input.instructions =
          baseInstructions +
          (callsUsed >= MAX_TOOL_CALLS
            ? '\n本轮工具次数已经用完。不要再调用工具，直接用已取得的资料回答。'
            : '') +
          (webSearch && searchAllowed && webSearches >= MAX_WEB_SEARCHES
            ? '\n本轮联网搜索次数已经用完。不要再搜索，直接用已取得的资料回答。'
            : '')
        input.exchanges = exchanges
        if (exchanges.length) input.examples = 'auto'
        const roundStart = streamedText
        let rawText = ''
        const parser = createChatStream(target, (text) => {
          rawText += text
          emitText(text)
          if (webSearch) answerText += text
        })
        if (webSearch)
          pendingEvidence = () => {
            const result = parser.evidence()
            return {
              webSources: result.webSources,
              webCitations: result.webCitations?.map((citation) =>
                citationOffset(citation, roundStart)
              )
            }
          }
        signal.throwIfAborted()
        // Recheck the route right before sending.
        bound?.authorize()
        if (target !== 'chatgpt' && deps.authorizeApi) await deps.authorizeApi(target, bearer)
        signal.throwIfAborted()
        if (target === 'anthropic') {
          await claudeChat(bearer, deps.fetch, input, signal, (event) => {
            parser.event(event)
          })
        } else {
          const wire = chatRequest(target, bearer, input)
          const response = await deps
            .fetch(wire.url, {
              method: wire.method,
              headers: wire.headers,
              body: wire.body,
              redirect: 'error',
              credentials: 'omit',
              signal
            })
            .catch(() => {
              throw aiFailure('network')
            })
          if (!response.ok) {
            const text = await response.text()
            const error =
              target === 'gemini'
                ? readGeminiAnswer(response.status, text)
                : failureFor(response.status, text)
            if (error.kind !== 'failed') throw aiFailure('failed')
            const code =
              input.webSearch && searchRefused(error.code, error.detail)
                ? 'search_unavailable'
                : error.code
            throw aiFailure(code)
          }
          if (!response.body) throw aiFailure('network')
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          const abort = () => {
            void reader.cancel().catch(() => undefined)
          }
          signal.addEventListener('abort', abort, { once: true })
          let ended = false
          try {
            while (true) {
              signal.throwIfAborted()
              const chunk = await reader.read().catch(() => {
                throw aiFailure('network')
              })
              bound?.authorize()
              if (chunk.done) {
                ended = true
                break
              }
              parser.push(decoder.decode(chunk.value, { stream: true }))
            }
            parser.push(decoder.decode())
          } finally {
            signal.removeEventListener('abort', abort)
            // Stopped reading early (reply limit or an error): close the response.
            if (!ended) await reader.cancel().catch(() => undefined)
            reader.releaseLock()
          }
        }
        signal.throwIfAborted()
        const result = parser.finish()
        const reply = parser.details()
        if (Object.values(reply).some((value) => value !== null))
          send({ turnId: request.turnId, kind: 'providerReply', reply })
        if (!result.ok) throw aiFailure(result.code)
        pendingEvidence = undefined
        webSources = mergeWebSources(webSources, result.webSources)
        for (const citation of result.webCitations ?? []) {
          if (webCitations.length === 64) break
          webCitations.push(citationOffset(citation, roundStart))
        }
        webSearches += reportedSearches(result.webSearches) ?? 0
        searchIncomplete ||= result.searchIncomplete === true
        if (result.incomplete) {
          sendIncomplete()
          break
        }
        // Claude paused a long search turn: send its output back to continue
        // (recorded as a further round, like a tool round).
        if (result.paused) {
          if (pauses < MAX_PAUSES) {
            pauses++
            exchanges.push({ output: result.output ?? [], calls: [], results: [] })
            continue
          }
          searchIncomplete = true
        }
        const calls = result.calls ?? []
        // A round sent without tools ends the turn even if the model still asks for one.
        if (calls.length && deps.tools && !input.toolsDisabled) {
          const results: string[] = []
          for (const call of calls) {
            // Calls past the budget get a limit result; the next round has no tools (spec A5).
            if (callsUsed >= MAX_TOOL_CALLS) {
              results.push(JSON.stringify({ error: 'tool_limit_reached' }))
              continue
            }
            callsUsed++
            signal.throwIfAborted()
            let value: unknown
            try {
              value = JSON.parse(call.json)
            } catch {
              value = null
            }
            const proposal = readSaveProposal(call.name, value)
            const read = readToolRequest(call.name, value)
            const candidates = call.name === 'example_candidates' ? readExamples(value) : null
            if (proposal) {
              const proposalKey = JSON.stringify(proposal)
              const sent = proposed.get(proposalKey)
              if (sent) {
                results.push(sent)
                continue
              }
              const auto =
                undoableProposal(proposal) &&
                ((await deps.autoApply?.().catch(() => false)) ?? false)
              signal.throwIfAborted()
              const proposalId = `${request.turnId}:${callsUsed}`
              const event = {
                turnId: request.turnId,
                kind: 'proposal' as const,
                proposalId,
                proposal,
                ...(auto ? { auto } : {})
              }
              let status: unknown = 'awaiting_user_confirmation'
              if (auto) {
                searchAllowed = false
                status =
                  (await waitForClient(event, proposalId, controller, 10_000)) ?? 'outcome_unknown'
                signal.throwIfAborted()
              } else send(event)
              const receipt = JSON.stringify({
                status,
                ...(status === 'awaiting_user_confirmation' ? { saved: false } : {})
              })
              proposed.set(proposalKey, receipt)
              results.push(receipt)
            } else if (read) {
              searchAllowed = false
              let page = request.readerPage
              if (read.name === 'read_document_page') {
                if (!page?.pageCount || read.page > page.pageCount) {
                  results.push(
                    JSON.stringify({ error: page ? 'page_out_of_range' : 'no_page_open' })
                  )
                  continue
                }
                if (read.page !== page.page) {
                  const fetched = await requestedPage(request.turnId, controller, read.page)
                  signal.throwIfAborted()
                  if (
                    !fetched ||
                    fetched.page !== read.page ||
                    fetched.sourceName !== page.sourceName ||
                    fetched.assetId !== page.assetId ||
                    fetched.edition !== page.edition ||
                    fetched.pageCount !== page.pageCount
                  ) {
                    results.push(JSON.stringify({ error: 'page_unavailable' }))
                    continue
                  }
                  page = fetched
                }
              }
              const found = await deps
                .tools(read, page)
                .catch(() => ({ data: { error: 'database_unavailable' }, sources: [] }))
              signal.throwIfAborted()
              send({ turnId: request.turnId, kind: 'consulted', sources: found.sources })
              results.push(JSON.stringify(found.data))
            } else if (candidates) {
              toolExamples = candidates
              results.push(JSON.stringify({ status: 'candidates_ready' }))
            } else {
              results.push(JSON.stringify({ error: 'invalid_tool_request' }))
              if (call.name === 'example_candidates') emitText(call.json)
            }
          }
          exchanges.push({ output: result.output ?? [], calls, results })
          continue
        }
        // A model may still answer with the candidates as one JSON block.
        const examples =
          result.examples ??
          toolExamples ??
          readExamplesJson(rawText, { withSources: webSearch }) ??
          undefined
        if (result.rawTool) emitText(result.rawTool)
        send({
          turnId: request.turnId,
          kind: 'done',
          stopped: false,
          ...webResult(),
          ...(callsUsed >= MAX_TOOL_CALLS ? { toolLimit: true } : {}),
          ...(examples ? { examples } : {}),
          ...(!examples && (request.purpose === 'examples' || result.examplesFailed)
            ? { examplesFailed: true }
            : {})
        })
        break
      }
    } catch (error) {
      if (error instanceof ReplyLimit && !controller.signal.aborted) {
        const pending = pendingEvidence?.()
        webSources = mergeWebSources(webSources, pending?.webSources)
        for (const citation of pending?.webCitations ?? [])
          if (webCitations.length < 64) webCitations.push(citation)
        sendIncomplete()
        return
      }
      const reported = failureCode(error)
      // Stopped by the user (or by leaving/closing) is not a failure of the service.
      if (!controller.signal.aborted) {
        // Spec A9, A13: no automatic retry; the reply offers Retry.
        send({ turnId: request.turnId, kind: 'error', code: signal.aborted ? 'timeout' : reported })
      }
    } finally {
      if (active?.controller === controller) active = null
    }
  }
  return {
    readerPageResponse(turnId: string, requestId: string, page: unknown): void {
      const pending = active?.id === turnId ? active.clientReply : undefined
      if (pending?.id === requestId && pending.kind === 'readerPageRequest') pending.accept(page)
    },
    proposalResponse(turnId: string, proposalId: string, status: AiProposalStatus): void {
      const pending = active?.id === turnId ? active.clientReply : undefined
      if (
        pending?.id === proposalId &&
        pending.kind === 'proposal' &&
        AI_PROPOSAL_STATUSES.includes(status)
      )
        pending.accept(status)
    },
    start(request: AiChatRequest): Promise<AiResult> {
      if (active || !validChatRequest(request))
        return Promise.resolve({ ok: false, code: 'invalid_request' })
      const controller = new AbortController()
      active = {
        id: request.turnId,
        controller,
        target: null,
        finish: () => emit({ turnId: request.turnId, kind: 'done', stopped: true })
      }
      void run(request, controller)
      return Promise.resolve({ ok: true })
    },
    cancel,
    cancelTarget(target: AiTarget) {
      if (active?.target === target) cancel()
    },
    subscribe(listener: (event: AiChatEvent) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}
