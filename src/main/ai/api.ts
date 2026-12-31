import {
  failureFor,
  geminiGenerateRequest,
  geminiModelsRequest,
  modelsRequest,
  PLAN_SCOPE,
  planFromIdToken,
  readApiModels,
  readGeminiAnswer,
  readGeminiModels,
  readPlanModels,
  readStream,
  responsesRequest,
  webSourceUrl,
  type AiHttpRequest,
  type StreamOutcome
} from '../modules/ai'
import {
  AI_PROVIDERS,
  isChatgptRegistrationId,
  type AiApi,
  type AiChoice,
  type AiErrorCode,
  type AiModel,
  type AiProvider,
  type AiTarget,
  type AiTestResult
} from '../../shared/contracts/ai'
import {
  aiFailure,
  createChatgptSession,
  failureCode,
  failureDetail,
  type AiFetch,
  type BoundChatgptAccess
} from './chatgpt'
import { claudeModels, claudeReply } from './anthropic'
import { CHATGPT_REGISTRATION_LIMIT, isProviderKey, type AiStore } from './store'
import { createChatHost } from './chat'
import { createHash } from 'node:crypto'
import type { LibraryReader } from './library-tools'
import { createAttachmentHost, type AttachmentHost } from './attachments'

// Host side of the AI connection (0091, 0093). Two modes: the ChatGPT account
// (plan usage, only when the user granted it) or API mode with one of three
// services (OpenAI, Claude, Gemini). Nothing ever falls back silently to another
// way of paying (OpenAI: plan errors stop inference).

import { REPLY_FILE_MAX_BYTES, replyFileExtension } from '../../shared/contracts/reply-files'

const MODEL = /^[\w.:-]{1,100}$/
const EFFORT = /^[a-z]{2,16}$/
const PROMPT = 'Reply with exactly: OK'
const isTarget = (value: unknown): value is AiTarget =>
  value === 'chatgpt' || AI_PROVIDERS.includes(value as AiProvider)

export function createAiHost(deps: {
  readonly store: AiStore
  readonly fetch: AiFetch
  readonly openExternal: (url: string) => Promise<void>
  readonly now?: () => number
  readonly signInLimitMs?: number
  // Tests use a short limit for catalog reads and connection tests.
  readonly requestLimitMs?: number
  readonly tools?: LibraryReader
  // 0117: files attached in the assistant (the system file dialog by default).
  readonly attachments?: AttachmentHost
  readonly saveReplyFile?: (name: string, extension: string, content: string) => Promise<boolean>
}) {
  const attachments = deps.attachments ?? createAttachmentHost({ pick: async () => [] })
  const { store } = deps
  const chatgpt = createChatgptSession(deps)
  // Spec C4: the catalog is read when the assistant opens (or on Refresh
  // models) and reused for sending and choosing, per service and account.
  const catalogs = new Map<AiTarget, { identity: string; models: AiModel[] }>()

  async function key(provider: AiProvider): Promise<string> {
    const value = await store.key(provider)
    if (!value) throw aiFailure('not_configured')
    return value
  }

  async function enabledKey(provider: AiProvider): Promise<string> {
    const credential = await key(provider)
    if (!(await store.settings()).api.enabled[provider]) throw aiFailure('not_configured')
    return credential
  }

  // The answer and its whole body, within `limitMs`. Spec A9: reaching the
  // limit, also while the body is read, is the timeout kind.
  async function send(
    request: AiHttpRequest,
    limitMs: number
  ): Promise<{ response: Response; text: string }> {
    const signal = AbortSignal.timeout(deps.requestLimitMs ?? limitMs)
    try {
      const response = await deps.fetch(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body ? { body: request.body } : {}),
        redirect: 'error',
        credentials: 'omit',
        signal
      })
      return { response, text: await response.text() }
    } catch {
      throw aiFailure(signal.aborted ? 'timeout' : 'network')
    }
  }
  const json = (text: string): unknown => {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  async function fetchModels(
    target: AiTarget,
    credential?: string | BoundChatgptAccess
  ): Promise<AiModel[]> {
    const plan =
      target === 'chatgpt'
        ? typeof credential === 'object'
          ? credential
          : await chatgpt.accessToken()
        : undefined
    const bearer =
      plan?.token ?? (typeof credential === 'string' ? credential : await key(target as AiProvider))
    if (target === 'anthropic') {
      const result = await claudeModels(bearer, deps.fetch)
      if (!Array.isArray(result)) throw aiFailure(result.code)
      return result
    }
    const request = target === 'gemini' ? geminiModelsRequest(bearer) : modelsRequest(bearer)
    plan?.authorize()
    const { response, text } = await send(request, 30_000)
    plan?.authorize()
    if (!response.ok) {
      const failure =
        target === 'gemini'
          ? readGeminiAnswer(response.status, text)
          : failureFor(response.status, text)
      throw aiFailure(failure.kind === 'failed' ? failure.code : 'failed')
    }
    const models =
      target === 'chatgpt'
        ? readPlanModels(json(text))
        : target === 'gemini'
          ? readGeminiModels(json(text))
          : readApiModels(json(text))
    if (!models) throw aiFailure('unreadable_reply')
    return models
  }

  async function listModels(
    target: AiTarget,
    credential?: string | BoundChatgptAccess,
    useRecent = false
  ): Promise<AiModel[]> {
    const bearer =
      target === 'chatgpt'
        ? undefined
        : typeof credential === 'string'
          ? credential
          : await key(target)
    const identity =
      target === 'chatgpt'
        ? `account:${(credential as BoundChatgptAccess | undefined)?.registrationId ?? ''}`
        : createHash('sha256').update(bearer!).digest('hex')
    const recent = catalogs.get(target)
    if (useRecent && recent?.identity === identity) return recent.models
    catalogs.delete(target)
    // Spec C4: no chatgpt-* or search-only models, at most 128 entries.
    const models = (await fetchModels(target, target === 'chatgpt' ? credential : bearer))
      .filter(({ id }) => !/^chatgpt-/i.test(id) && !/search/i.test(id))
      .slice(0, 128)
    catalogs.set(target, { identity, models })
    return models
  }

  function modelFromCatalog(
    models: readonly AiModel[],
    choice: AiChoice,
    useCatalogDefault = false
  ): AiChoice & Pick<AiModel, 'webSearch' | 'maxOutputTokens'> {
    const selected = choice.model ? models.find(({ id }) => id === choice.model) : models[0]
    if (!selected || (choice.effort && !selected.efforts.includes(choice.effort)))
      throw aiFailure('unsupported')
    return {
      model: selected.id,
      effort: choice.effort ?? (useCatalogDefault ? selected.defaultEffort : null),
      webSearch: selected.webSearch,
      maxOutputTokens: selected.maxOutputTokens
    }
  }

  async function resolveChoice(
    target: AiTarget,
    choice: AiChoice,
    credential: string | BoundChatgptAccess
  ): Promise<AiChoice & Pick<AiModel, 'webSearch' | 'maxOutputTokens'>> {
    if (typeof credential !== 'string')
      return modelFromCatalog(await listModels(target, credential, true), credential.choice, true)
    return modelFromCatalog(await listModels(target, credential, true), choice)
  }

  // One short message with the chosen model (or the first listed) and effort.
  // The credential is read first, so a missing key fails before anything is sent.
  async function reply(target: AiTarget): Promise<{ model: string; outcome: StreamOutcome }> {
    const plan = target === 'chatgpt' ? await chatgpt.accessToken() : undefined
    const credential = plan ?? (await enabledKey(target as AiProvider))
    const bearer = typeof credential === 'string' ? credential : credential.token
    const choice = plan?.choice ?? (await store.settings()).api.choices[target as AiProvider]
    const { model, effort } = await resolveChoice(target, choice, credential)
    if (!model) throw aiFailure('unsupported')
    plan?.authorize()
    if (target !== 'chatgpt' && (await enabledKey(target)) !== bearer)
      throw aiFailure('not_configured')
    const outcome = await generate(target, model, effort, bearer)
    plan?.authorize()
    return { model, outcome }
  }
  async function generate(
    target: AiTarget,
    model: string,
    effort: string | null,
    credential: string
  ): Promise<StreamOutcome> {
    if (target === 'anthropic')
      return claudeReply(credential, deps.fetch, { model, effort, prompt: PROMPT })
    if (target === 'gemini') {
      const { response, text } = await send(
        geminiGenerateRequest(credential, model, PROMPT, effort),
        120_000
      )
      return readGeminiAnswer(response.status, text)
    }
    const { response, text } = await send(
      responsesRequest(credential, { model, effort, turns: [{ role: 'user', content: PROMPT }] }),
      120_000
    )
    return response.ok ? readStream(text) : failureFor(response.status, text)
  }

  const done = (work: () => Promise<void>) =>
    work().then(
      () => ({ ok: true as const }),
      (error: unknown) => {
        const cause = (error as { code?: unknown } | null)?.code
        console.error(
          'AI configuration failed',
          failureCode(error),
          typeof cause === 'string' && /^[A-Z_]{1,30}$/.test(cause) ? cause : ''
        )
        const detail = failureDetail(error)
        return { ok: false as const, code: failureCode(error), ...(detail ? { detail } : {}) }
      }
    )

  async function connection(): Promise<{ target: AiTarget; choice: AiChoice }> {
    const saved = await store.settings()
    const account = saved.mode === 'api' ? null : await chatgpt.status()
    const mode = saved.mode ?? (account?.hasSelected || account?.unreadable ? 'chatgpt' : 'api')
    if (mode === 'chatgpt')
      return { target: 'chatgpt', choice: account?.choice ?? { model: null, effort: null } }
    const target = saved.api.provider
    if (!target || !saved.api.enabled[target]) throw aiFailure('not_configured')
    return { target, choice: saved.api.choices[target] }
  }

  const chat = createChatHost({
    fetch: deps.fetch,
    tools: deps.tools,
    connection,
    credential: (target, id) =>
      target === 'chatgpt' ? chatgpt.accessToken(id) : enabledKey(target),
    async authorizeApi(target, bearer) {
      const current = await connection()
      if (current.target !== target || (await enabledKey(target)) !== bearer)
        throw aiFailure('unauthorized')
    },
    resolveChoice,
    files: (ids) => attachments.files(ids),
    autoApply: async () => (await store.settings()).autoApply
  })
  const api: AiApi = {
    chatStart: chat.start,
    async readerPageResponse(turnId, requestId, page) {
      chat.readerPageResponse(turnId, requestId, page)
    },
    async proposalResponse(turnId, proposalId, status) {
      chat.proposalResponse(turnId, proposalId, status)
    },
    attachPick: (onFile) => attachments.pick(onFile),
    async saveReplyFile(name, content) {
      const extension = replyFileExtension(name)
      if (
        !extension ||
        Buffer.byteLength(content, 'utf8') > REPLY_FILE_MAX_BYTES ||
        !deps.saveReplyFile
      )
        return 'failed'
      try {
        return (await deps.saveReplyFile(name, extension, content)) ? 'saved' : 'cancelled'
      } catch {
        return 'failed'
      }
    },
    attachAdd: async (name, bytes) => attachments.add(name, bytes),
    attachTake: attachments.take,
    async attachRelease(ids) {
      attachments.release(ids)
    },
    async chatCancel(turnId) {
      chat.cancel(turnId)
    },
    onChatEvent: chat.subscribe,
    async status() {
      try {
        const saved = await store.settings()
        const record = await chatgpt.status()
        const tokens = record.tokens
        const signedIn = !!record.account && !!tokens
        const planUsage = signedIn && tokens!.scopes.includes(PLAN_SCOPE)
        const configured = Object.fromEntries(
          await Promise.all(
            AI_PROVIDERS.map(async (provider) => {
              const configured = !!(await store.key(provider))
              return [
                provider,
                {
                  ...saved.api.choices[provider],
                  configured,
                  enabled: configured && saved.api.enabled[provider]
                }
              ]
            })
          )
        ) as Record<
          AiProvider,
          {
            model: string | null
            effort: string | null
            configured: boolean
            enabled: boolean
          }
        >
        const mode =
          saved.mode ??
          (record.hasSelected || record.unreadable
            ? 'chatgpt'
            : AI_PROVIDERS.some((p) => configured[p].configured)
              ? 'api'
              : 'chatgpt')
        return {
          ok: true,
          encryption: await store.encryption(),
          mode,
          chatgpt: {
            ...(record.choice ?? { model: null, effort: null }),
            registrationId: record.activeId,
            registrations: record.registrations,
            canAdd: !record.unreadable && record.registrations.length < CHATGPT_REGISTRATION_LIMIT,
            signedIn,
            email: signedIn ? record.account!.email : null,
            plan: signedIn ? planFromIdToken(tokens!.idToken) : null,
            planUsage,
            planAvailable: record.planAvailable,
            signingIn: chatgpt.signingIn(),
            ...(record.revocationUnconfirmed ? { revocationUnconfirmed: true } : {}),
            ...(record.signOutRetry ? { signOutRetry: true } : {}),
            ...(record.unreadable ? { unreadable: true } : {})
          },
          api: {
            provider:
              saved.api.provider &&
              configured[saved.api.provider].configured &&
              configured[saved.api.provider].enabled
                ? saved.api.provider
                : null,
            providers: configured
          },
          autoApply: saved.autoApply
        }
      } catch {
        console.error('AI status failed')
        return { ok: false, code: 'failed' }
      }
    },
    signIn: (options) =>
      done(async () => {
        if (!(await store.encryption())) throw aiFailure('encryption_unavailable')
        if (
          (options?.registrationId !== undefined &&
            !isChatgptRegistrationId(options.registrationId)) ||
          (options?.otherAccount && (options.registrationId || options.enablePlan))
        )
          throw aiFailure('invalid_request')
        const changedActive = await chatgpt.signIn(
          options?.otherAccount === true,
          options?.enablePlan === true,
          options?.registrationId
        )
        if (changedActive) chat.cancelTarget('chatgpt')
      }),
    async cancelSignIn() {
      chatgpt.cancel()
    },
    signOut: (id) =>
      done(async () => {
        if (id !== undefined && !isChatgptRegistrationId(id)) throw aiFailure('invalid_request')
        await chatgpt.signOut(id, () => chat.cancelTarget('chatgpt'))
      }),
    selectChatgpt: (id) =>
      done(async () => {
        if (!isChatgptRegistrationId(id)) throw aiFailure('invalid_request')
        if (await chatgpt.select(id)) chat.cancelTarget('chatgpt')
      }),
    setChatgptEnabled: (id, enabled) =>
      done(async () => {
        if (!isChatgptRegistrationId(id) || typeof enabled !== 'boolean')
          throw aiFailure('invalid_request')
        if (await chatgpt.setEnabled(id, enabled)) chat.cancelTarget('chatgpt')
      }),
    forgetChatgpt: (id) =>
      done(async () => {
        if (!isChatgptRegistrationId(id)) throw aiFailure('invalid_request')
        await chatgpt.forget(id)
      }),
    setMode: (mode) =>
      done(async () => {
        if (mode !== 'chatgpt' && mode !== 'api') throw aiFailure('invalid_request')
        chat.cancel()
        await store.setMode(mode)
        chat.cancel()
      }),
    saveKey: (provider, value) =>
      done(async () => {
        const trimmed = typeof value === 'string' ? value.trim() : ''
        if (!AI_PROVIDERS.includes(provider)) throw aiFailure('invalid_request')
        if (!isProviderKey(provider, trimmed)) throw aiFailure('key_format')
        if (!(await store.encryption())) throw aiFailure('encryption_unavailable')
        chat.cancelTarget(provider)
        // Spec C6: no mode chosen yet and no ChatGPT account signed in: the
        // first key saved also saves API mode, so it never flips back by itself.
        const account = await chatgpt.status().catch(() => null)
        const noAccount =
          !!account && !account.unreadable && !account.registrations.some((entry) => entry.signedIn)
        try {
          await store.saveKey(provider, trimmed, noAccount)
          chat.cancelTarget(provider)
        } catch {
          throw aiFailure('failed')
        }
      }),
    clearKey: (provider) =>
      done(async () => {
        if (!AI_PROVIDERS.includes(provider)) throw aiFailure('invalid_request')
        chat.cancelTarget(provider)
        await store.saveKey(provider, null)
        chat.cancelTarget(provider)
      }),
    useProvider: (provider) =>
      done(async () => {
        if (!AI_PROVIDERS.includes(provider)) throw aiFailure('invalid_request')
        const result = await store.setProvider(provider)
        if (!result) throw aiFailure('not_configured')
        if (result.previous) chat.cancelTarget(result.previous)
      }),
    setApiEnabled: (provider, enabled) =>
      done(async () => {
        if (!AI_PROVIDERS.includes(provider) || typeof enabled !== 'boolean')
          throw aiFailure('invalid_request')
        if (!(await store.setApiEnabled(provider, enabled))) throw aiFailure('not_configured')
        if (!enabled) chat.cancelTarget(provider)
      }),
    async models(target, id) {
      try {
        if (
          !isTarget(target) ||
          (id !== undefined && (target !== 'chatgpt' || !isChatgptRegistrationId(id)))
        )
          throw aiFailure('invalid_request')
        const bound = target === 'chatgpt' ? await chatgpt.accessToken(id) : undefined
        return { ok: true, target, models: await listModels(target, bound) }
      } catch (error) {
        return { ok: false, code: failureCode(error) }
      }
    },
    setModel: (target, model, effort, id) =>
      done(async () => {
        if (
          !isTarget(target) ||
          typeof model !== 'string' ||
          !MODEL.test(model) ||
          (effort !== null && (typeof effort !== 'string' || !EFFORT.test(effort))) ||
          (id !== undefined && (target !== 'chatgpt' || !isChatgptRegistrationId(id)))
        )
          throw aiFailure('invalid_request')
        // "auto": no fixed model; the first one the service lists is used.
        const choice = {
          model: model === 'auto' ? null : model,
          effort: model === 'auto' ? null : effort
        }
        if (target === 'chatgpt') {
          const bound = await chatgpt.accessToken(id)
          if (choice.model) modelFromCatalog(await listModels(target, bound, true), choice)
          await chatgpt.saveChoice(bound, choice)
        } else {
          if (choice.model) modelFromCatalog(await listModels(target, undefined, true), choice)
          await store.setChoice(target, choice.model, choice.effort)
        }
      }),
    async test(target): Promise<AiTestResult> {
      if (!isTarget(target)) return { ok: false, code: 'invalid_request', detail: null }
      try {
        const { model, outcome } = await reply(target)
        if (outcome.kind === 'failed')
          return { ok: false, code: outcome.code, detail: outcome.detail }
        return { ok: true, target, model, text: outcome.text.slice(0, 500) }
      } catch (error) {
        const code: AiErrorCode = failureCode(error)
        return { ok: false, code, detail: null }
      }
    },
    // 0109: only a checked http/https address reaches the system browser.
    async openSource(url) {
      const checked = webSourceUrl(url)
      if (checked) await deps.openExternal(checked)
    },
    async setAutoApply(on) {
      try {
        await store.setAutoApply(on)
        return { ok: true }
      } catch {
        return { ok: false, code: 'failed' }
      }
    }
  }
  return { api, chatgpt, chat, attachments }
}
