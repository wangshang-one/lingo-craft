import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import {
  AUTH_ISSUER,
  AUTHORIZE_URL,
  authorizeUrl,
  base64url,
  CALLBACK_PATH,
  checkIdTokenClaims,
  decodeJwt,
  JWKS_URL,
  PLAN_SCOPE,
  readCallback,
  readTokenResponse,
  refreshRequestBody,
  revokeRequestBody,
  TOKEN_URL,
  tokenRequestBody,
  UNUSABLE_REFRESH,
  type TokenSet
} from '../modules/ai'
import type { AiChoice, AiErrorCode } from '../../shared/contracts/ai'
import {
  activeRegistration,
  CHATGPT_REGISTRATION_LIMIT,
  registrationId,
  type AiStore,
  type ChatgptRecord,
  type ChatgptRegistration,
  type ChatgptTokens
} from './store'

// Sign in with ChatGPT (0091), following OpenAI's guide for locally hosted apps:
// a one-shot HTTP listener on 127.0.0.1 receives the browser's callback; the code
// is exchanged with PKCE; the ID token's RS256 signature is checked against
// OpenAI's JWKS and its claims against the pending attempt. Tokens are refreshed
// one at a time and revoked on sign-out. Nothing here is logged with a token.

export type AiFetch = (url: string, init: RequestInit) => Promise<Response>
export type BoundChatgptAccess = {
  readonly token: string
  readonly registrationId: string
  readonly choice: AiChoice
  readonly authorize: () => void
}

// One entry of OpenAI's JWKS (RSA public key).
type Jwk = { readonly kid?: unknown; readonly kty?: unknown; readonly [field: string]: unknown }

const PREFERRED_PORT = 1455
const SIGN_IN_LIMIT = 5 * 60_000
const REFRESH_MARGIN = 5 * 60_000
const OAUTH_RESPONSE_LIMIT = 64 * 1024

async function oauthBody(response: Response): Promise<Buffer | null> {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, length)
      length += value.byteLength
      if (length > OAUTH_RESPONSE_LIMIT) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

async function oauthJson(response: Response): Promise<unknown> {
  const body = await oauthBody(response)
  if (!body) return null
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return null
  }
}

// `detail`: the step that failed, shown under "Technical details" (spec C5).
class AiFailure extends Error {
  constructor(
    readonly code: AiErrorCode,
    readonly detail?: string
  ) {
    super(code)
  }
}
export const aiFailure = (code: AiErrorCode, detail?: string) => new AiFailure(code, detail)
export const failureDetail = (error: unknown): string | undefined =>
  error instanceof AiFailure ? error.detail : undefined
export const failureCode = (error: unknown): AiErrorCode =>
  error instanceof AiFailure ? error.code : 'failed'

const PAGE = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Lingo Craft</title>` +
  `<body style="font-family:system-ui,sans-serif;padding:3rem;text-align:center">` +
  `<p>${message}</p></body>`

// Listens on 127.0.0.1 (never "localhost"), preferring OpenAI's example port.
function listen(onRequest: Parameters<typeof createServer>[1]): Promise<Server> {
  const attempt = (port: number) =>
    new Promise<Server>((resolve, reject) => {
      const server = createServer(onRequest)
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve(server))
    })
  return attempt(PREFERRED_PORT).catch(() => attempt(0))
}

export function createChatgptSession(deps: {
  readonly store: AiStore
  readonly fetch: AiFetch
  readonly openExternal: (url: string) => Promise<void>
  readonly now?: () => number
  readonly signInLimitMs?: number
}) {
  const now = deps.now ?? Date.now
  type Attempt = {
    controller: AbortController
    done: Promise<boolean>
    intent: string
    registrationId: string | null | undefined
  }
  let pending: Attempt | null = null
  let refreshing: { generation: number; result: Promise<ChatgptTokens> } | null = null
  let signingOut: { id: string | null; done: Promise<void> } | null = null
  let changingRegistration = false
  let generation = 0
  const signOutRetries = new Set<string | null>()
  const rejectedRefreshes = new Map<
    string,
    { tokens: ChatgptTokens; generation: number; code: AiErrorCode }
  >()
  // Only the process that recorded a renewal attempt may keep using the old
  // access token after an ambiguous outcome. A restarted host may have lost a
  // definitive refusal when final persistence failed.
  const localRenewals = new Map<string, ChatgptTokens>()
  let jwks: { keys: Jwk[]; at: number } | null = null
  let revocationEndpoint: string | null = null

  async function getJson(url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let response: Response
    try {
      response = await deps.fetch(url, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000)
      })
    } catch {
      throw aiFailure('network')
    }
    const value = response.ok ? await oauthJson(response) : null
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw aiFailure('sign_in_failed', 'token_response')
    return value as Record<string, unknown>
  }

  async function discover(signal?: AbortSignal) {
    if (revocationEndpoint) return revocationEndpoint
    const value = await getJson(AUTH_ISSUER + '/.well-known/openid-configuration', signal)
    const revoke =
      typeof value.revocation_endpoint === 'string' && URL.canParse(value.revocation_endpoint)
        ? new URL(value.revocation_endpoint)
        : null
    if (
      value.issuer !== AUTH_ISSUER ||
      value.authorization_endpoint !== AUTHORIZE_URL ||
      value.token_endpoint !== TOKEN_URL ||
      value.jwks_uri !== JWKS_URL ||
      !revoke ||
      revoke.origin !== AUTH_ISSUER ||
      revoke.username ||
      revoke.password ||
      revoke.search ||
      revoke.hash
    )
      throw aiFailure('sign_in_failed', 'discovery')
    revocationEndpoint = revoke.href
    return revocationEndpoint
  }

  async function post(url: string, body: URLSearchParams, signal?: AbortSignal): Promise<Response> {
    try {
      return await deps.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        redirect: 'error',
        credentials: 'omit',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000)
      })
    } catch {
      throw aiFailure('network')
    }
  }

  async function signingKeys(force = false, signal?: AbortSignal): Promise<Jwk[]> {
    if (!force && jwks && now() - jwks.at < 3_600_000) return jwks.keys
    const body = await getJson(JWKS_URL, signal)
    if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > 32)
      throw aiFailure('sign_in_failed', 'signing_keys')
    jwks = { keys: body.keys as Jwk[], at: now() }
    return jwks.keys
  }

  // Signature (RS256, OpenAI's JWKS), then issuer, audience, expiry and nonce.
  async function verifyIdToken(
    idToken: string,
    clientId: string,
    nonce: string,
    signal?: AbortSignal,
    original?: ChatgptTokens
  ) {
    await discover(signal)
    const jwt = decodeJwt(idToken)
    if (!jwt || jwt.header.alg !== 'RS256' || typeof jwt.header.kid !== 'string')
      throw aiFailure('sign_in_failed', 'id_token_format')
    const matching = (keys: Jwk[]) => keys.filter((item) => item && item.kid === jwt.header.kid)
    let keys = matching(await signingKeys(false, signal))
    if (!keys.length) keys = matching(await signingKeys(true, signal))
    const key = keys[0]
    if (keys.length !== 1 || key.kty !== 'RSA') throw aiFailure('sign_in_failed', 'signing_key')
    const valid = verify(
      'RSA-SHA256',
      Buffer.from(jwt.signed),
      createPublicKey({
        key: key as Parameters<typeof createPublicKey>[0] extends { key: infer K } ? K : never,
        format: 'jwk'
      }),
      jwt.signature
    )
    const claims = valid
      ? checkIdTokenClaims(jwt.payload, {
          clientId,
          nonce,
          now: now(),
          ...(original ? { refresh: true, authenticationTime: original.authenticationTime } : {})
        })
      : null
    if (!claims) throw aiFailure('sign_in_failed', 'id_token_claims')
    return claims
  }

  const toStored = (
    tokens: TokenSet,
    nonce: string,
    authenticationTime: number | null,
    previousIdToken: string | null,
    receivedAt: number
  ): ChatgptTokens => ({
    accessToken: tokens.accessToken,
    // Rotating refresh token: always keep the newest one.
    refreshToken: tokens.refreshToken,
    idToken: tokens.idToken ?? previousIdToken,
    expiresAt: receivedAt + tokens.expiresIn * 1000,
    earliestRefreshAt: tokens.earliestRefreshAt,
    nonce,
    authenticationTime,
    scopes: tokens.scopes,
    savedAt: new Date(receivedAt).toISOString()
  })

  async function completeSignIn(
    attempt: Attempt,
    otherAccount: boolean,
    consent: boolean,
    selectedId?: string
  ) {
    const signal = attempt.controller.signal
    const saved = await deps.store.chatgpt()
    const record = selectedId
      ? saved.registrations.find((entry) => entry.id === selectedId)
      : otherAccount
        ? null
        : (activeRegistration(saved) ??
          (saved.registrations.length === 1 ? saved.registrations[0] : null))
    if ((selectedId || consent) && !record) throw aiFailure('invalid_request')
    if (record && invalidClient(record)) throw aiFailure('client_configuration')
    if (!record && saved.registrations.length >= CHATGPT_REGISTRATION_LIMIT)
      throw aiFailure('invalid_request')
    attempt.registrationId = record?.id ?? null
    const account = record?.account
    const previous =
      record && !accountBlocked(record.id) && !refreshWasRejected(record.id, record.tokens)
        ? record.tokens
        : null
    const hostId = await deps.store.hostId()
    signal.throwIfAborted()
    const state = base64url(randomBytes(32))
    const nonce = base64url(randomBytes(32))
    const verifier = base64url(randomBytes(48))
    const challenge = base64url(createHash('sha256').update(verifier).digest())

    type Callback = ReturnType<typeof readCallback>
    let settle!: (result: Callback | AiFailure) => void
    const callback = new Promise<Callback | AiFailure>((resolve) => (settle = resolve))
    let consumed = false
    let redirectUri = ''
    const cancelCallback = () => settle(signal.reason)
    signal.addEventListener('abort', cancelCallback, { once: true })
    if (signal.aborted) cancelCallback()
    const server = await listen((request, response) => {
      const target = request.url ?? ''
      const url =
        redirectUri && URL.canParse(target, redirectUri) ? new URL(target, redirectUri) : null
      if (
        request.method !== 'GET' ||
        !target.startsWith(CALLBACK_PATH + '?') ||
        target.length > 8192 ||
        !url ||
        request.headers.host !== new URL(redirectUri).host ||
        url.pathname !== CALLBACK_PATH ||
        consumed ||
        signal.aborted
      ) {
        response.writeHead(400).end()
        return
      }
      const result = readCallback(url.searchParams, state)
      if (result.kind === 'invalid') {
        response.writeHead(400).end()
        return
      }
      consumed = true
      server.close()
      response
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          Connection: 'close'
        })
        .end(
          PAGE(
            result.kind === 'code'
              ? '已收到授权，请回到 Lingo Craft 查看结果。 / Authorization received. Return to Lingo Craft to check the result.'
              : '没有完成登录，请回到 Lingo Craft 查看。 / Sign-in did not complete; see Lingo Craft.'
          )
        )
      settle(result)
    })
    const port = (server.address() as { port: number }).port
    redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
    try {
      signal.throwIfAborted()
      const browser = deps.openExternal(
        authorizeUrl({
          clientId: record?.clientId ?? null,
          hostId,
          redirectUri,
          state,
          nonce,
          codeChallenge: challenge,
          idTokenHint: previous?.idToken ?? null,
          loginHint: account?.email ?? null,
          consent
        })
      )
      await Promise.race([browser, callback])
      const result = await callback
      if (result instanceof AiFailure) throw result
      if (result.kind === 'denied') throw aiFailure('sign_in_declined')
      // Spec C5: any other callback error is a failure whose technical details
      // name the provider's error code (an OAuth code, never free text).
      if (result.kind !== 'code')
        throw aiFailure(
          'sign_in_failed',
          result.kind === 'error' && /^[\w.-]{1,64}$/.test(result.error) ? result.error : 'callback'
        )
      // Reauthorization keeps its client; a different one is refused.
      if (record && result.clientId && result.clientId !== record.clientId)
        throw aiFailure('sign_in_failed', 'client_changed')
      const clientId = record?.clientId ?? result.clientId
      if (!clientId) throw aiFailure('sign_in_failed', 'client_missing')
      const id = registrationId(clientId)
      attempt.registrationId = id
      const check = () => signal.throwIfAborted()
      if (!record) {
        // Keep an issued registration even if its one-use code cannot be exchanged.
        await deps.store.updateChatgpt((current) => {
          if (
            current.registrations.some((entry) => entry.id === id) ||
            current.registrations.length >= CHATGPT_REGISTRATION_LIMIT
          )
            throw aiFailure('sign_in_failed', 'registration_limit')
          let number = 1
          while (current.registrations.some((entry) => entry.number === number)) number += 1
          const issued: ChatgptRegistration = {
            id,
            number,
            clientId,
            account: null,
            choice: { model: null, effort: null },
            enabled: true,
            tokens: null,
            refreshUncertain: false,
            revocationUnconfirmed: false
          }
          return { ...current, registrations: [...current.registrations, issued] }
        }, check)
      }
      check()
      const response = await post(
        TOKEN_URL,
        tokenRequestBody({ clientId, code: result.code, codeVerifier: verifier, redirectUri }),
        signal
      )
      const receivedAt = now()
      const tokens = readTokenResponse(await oauthJson(response), true)
      if (
        !response.ok ||
        !tokens?.idToken ||
        (tokens.scopes.includes('offline_access') && !tokens.refreshToken) ||
        (tokens.scopes.includes(PLAN_SCOPE) && !tokens.accessToken)
      )
        throw aiFailure('sign_in_failed', 'token_fields')
      const claims = await verifyIdToken(tokens.idToken, clientId, nonce, signal)
      // Signing in again must be the same account before anything is replaced.
      if (account && claims.subject !== account.subject)
        throw aiFailure('sign_in_failed', 'different_account')
      let changedSelection = false
      await saveRegistration(
        id,
        {
          account: { clientId, subject: claims.subject, email: claims.email },
          tokens: toStored(tokens, nonce, claims.authenticationTime, null, receivedAt),
          refreshUncertain: false,
          revocationUnconfirmed: false,
          clientInvalid: false
        },
        check,
        (active) => {
          changedSelection = active
          if (active) generation += 1
          rejectedRefreshes.delete(id)
          localRenewals.delete(id)
        },
        true
      )
      return changedSelection
    } finally {
      signal.removeEventListener('abort', cancelCallback)
      server.close()
    }
  }

  function signIn(otherAccount = false, consent = false, selectedId?: string): Promise<boolean> {
    if (
      signingOut ||
      changingRegistration ||
      signOutRetries.has(null) ||
      (selectedId !== undefined && signOutRetries.has(selectedId))
    )
      return Promise.reject(aiFailure('sign_in_failed', 'busy'))
    const intent = `${otherAccount ? 'new' : (selectedId ?? 'current')}:${consent}`
    if (pending)
      return intent === pending.intent ? pending.done : Promise.reject(aiFailure('invalid_request'))
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort(aiFailure('sign_in_timeout'))
    }, deps.signInLimitMs ?? SIGN_IN_LIMIT)
    const attempt: Attempt = {
      controller,
      intent,
      registrationId: otherAccount ? null : selectedId,
      done: Promise.resolve()
        .then(() => completeSignIn(attempt, otherAccount, consent, selectedId))
        .catch((error) => {
          if (controller.signal.aborted) throw controller.signal.reason
          throw error
        })
        .finally(() => {
          clearTimeout(timer)
          if (pending === attempt) pending = null
        })
    }
    pending = attempt
    return attempt.done
  }

  function cancel() {
    pending?.controller.abort(aiFailure('sign_in_cancelled'))
  }

  function isSigningOut(id: string) {
    return signingOut !== null && (signingOut.id === null || signingOut.id === id)
  }

  function accountBlocked(id: string) {
    return isSigningOut(id) || signOutRetries.has(null) || signOutRetries.has(id)
  }

  function requireCurrent(expected: number, id?: string) {
    if (generation !== expected || (id && accountBlocked(id))) throw aiFailure('unauthorized')
  }

  const sameSession = (first: ChatgptTokens | null, second: ChatgptTokens) =>
    first?.nonce === second.nonce && first.refreshToken === second.refreshToken

  function refreshRejection(id: string, tokens: ChatgptTokens | null) {
    const rejected = rejectedRefreshes.get(id)
    return rejected && sameSession(tokens, rejected.tokens) ? rejected.code : null
  }

  function refreshWasRejected(id: string, tokens: ChatgptTokens | null) {
    return refreshRejection(id, tokens) !== null
  }

  function invalidClient(record: ChatgptRegistration) {
    return (
      record.clientInvalid === true ||
      refreshRejection(record.id, record.tokens) === 'client_configuration'
    )
  }

  function interruptedRenewal(record: ChatgptRegistration, tokens: ChatgptTokens) {
    return record.refreshUncertain && !sameSession(localRenewals.get(record.id) ?? null, tokens)
  }

  function saveRegistration(
    id: string,
    record: ChatgptRecord,
    check: () => void,
    afterCommit?: (active: boolean) => void,
    completingSignIn = false
  ) {
    let active = false
    return deps.store.updateChatgpt(
      (current) => {
        const existing = current.registrations.find((entry) => entry.id === id)
        if (!existing || accountBlocked(id) || (!completingSignIn && current.activeId !== id))
          throw aiFailure('unauthorized')
        const first = completingSignIn && !current.hasSelected && existing.enabled
        const activeId = first ? id : current.activeId
        active = activeId === id
        return {
          activeId,
          hasSelected: completingSignIn || current.hasSelected,
          registrations: current.registrations.map((entry) =>
            entry.id === id ? { ...entry, ...record } : entry
          )
        }
      },
      check,
      () => afterCommit?.(active),
      completingSignIn
    )
  }

  async function changeRegistration(id: string, action: 'select' | 'forget' | boolean) {
    if (changingRegistration || accountBlocked(id) || (pending && action === 'forget'))
      throw aiFailure('invalid_request')
    changingRegistration = true
    try {
      let changedActive = false
      await deps.store.updateChatgpt(
        (current) => {
          const record = current.registrations.find((entry) => entry.id === id)
          if (
            !record ||
            (action === 'forget' ? !!record.tokens : !record.tokens) ||
            (action === 'select' && !record.enabled) ||
            refreshWasRejected(id, record.tokens)
          )
            throw aiFailure('invalid_request')
          const clears = (action === 'forget' || action === false) && current.activeId === id
          const activeId = action === 'select' ? id : clears ? null : current.activeId
          changedActive = activeId !== current.activeId
          return {
            activeId,
            hasSelected: action === 'select' || current.hasSelected,
            registrations:
              action === 'forget'
                ? current.registrations.filter((entry) => entry.id !== id)
                : typeof action === 'boolean'
                  ? current.registrations.map((entry) =>
                      entry.id === id ? { ...entry, enabled: action } : entry
                    )
                  : current.registrations
          }
        },
        undefined,
        () => {
          if (changedActive) generation += 1
        }
      )
      return changedActive
    } finally {
      changingRegistration = false
    }
  }

  async function stopPlan(
    id: string,
    original: ChatgptTokens,
    record: ChatgptRecord,
    expected: number,
    code: 'unauthorized' | 'plan_usage_disabled' | 'client_configuration'
  ): Promise<never> {
    const rejected = { tokens: original, generation: expected, code }
    if ((rejectedRefreshes.get(id)?.generation ?? -1) <= expected)
      rejectedRefreshes.set(id, rejected)
    const clearRejection = () => {
      if (rejectedRefreshes.get(id) === rejected) rejectedRefreshes.delete(id)
    }
    try {
      await finishRenewal(id, original, record, (selected) => {
        // This registration may have become active again since dispatch.
        if (selected && !isSigningOut(id)) generation += 1
        clearRejection()
      })
    } catch (error) {
      // A failed local write cannot restore authorization the provider removed.
      if (error instanceof AiFailure && error.code === 'unauthorized') clearRejection()
    }
    throw aiFailure(code)
  }

  function finishRenewal(
    id: string,
    original: ChatgptTokens,
    record: ChatgptRecord,
    afterCommit?: (selected: boolean) => void
  ) {
    let selected = false
    return deps.store.updateChatgpt(
      (saved) => {
        const entry = saved.registrations.find((candidate) => candidate.id === id)
        if (!entry?.refreshUncertain || !sameSession(entry.tokens, original))
          throw aiFailure('unauthorized')
        selected = saved.activeId === id
        return {
          ...saved,
          registrations: saved.registrations.map((candidate) =>
            candidate.id === id ? { ...candidate, ...record } : candidate
          )
        }
      },
      () => {
        if (isSigningOut(id)) throw aiFailure('unauthorized')
      },
      () => {
        localRenewals.delete(id)
        afterCommit?.(selected)
      }
    )
  }

  async function refresh(
    record: ChatgptRegistration,
    current: ChatgptTokens,
    expected: number
  ): Promise<ChatgptTokens> {
    const account = record.account!
    const lifecycle = {
      account,
      tokens: record.tokens,
      refreshUncertain: record.refreshUncertain,
      revocationUnconfirmed: record.revocationUnconfirmed
    }
    const check = () => requireCurrent(expected, record.id)
    await saveRegistration(record.id, { ...lifecycle, refreshUncertain: true }, check)
    localRenewals.set(record.id, current)
    check()
    const response = await post(
      TOKEN_URL,
      refreshRequestBody(account.clientId, current.refreshToken!)
    )
    const receivedAt = now()
    const payload = await oauthJson(response)
    if (!response.ok) {
      const code =
        payload &&
        typeof payload === 'object' &&
        'error' in payload &&
        typeof payload.error === 'string'
          ? payload.error
          : ''
      const oauthRejection = response.status === 400 || response.status === 401
      if (oauthRejection && UNUSABLE_REFRESH.has(code))
        return stopPlan(
          record.id,
          current,
          { ...lifecycle, tokens: null, refreshUncertain: false },
          expected,
          'unauthorized'
        )
      if (oauthRejection && code === 'invalid_client')
        return stopPlan(
          record.id,
          current,
          { ...lifecycle, tokens: null, refreshUncertain: false, clientInvalid: true },
          expected,
          'client_configuration'
        )
      throw aiFailure(response.status >= 500 ? 'service_unavailable' : 'failed')
    }
    const tokens = readTokenResponse(payload)
    if (
      !tokens?.refreshToken ||
      tokens.refreshToken === current.refreshToken ||
      !tokens.scopes.every((scope) => current.scopes.includes(scope))
    )
      throw aiFailure('failed')
    if (
      tokens.idToken &&
      (await verifyIdToken(tokens.idToken, account.clientId, current.nonce, undefined, current))
        .subject !== account.subject
    ) {
      throw aiFailure('sign_in_failed', 'different_account')
    }
    const next = toStored(
      tokens,
      current.nonce,
      current.authenticationTime,
      current.idToken,
      receivedAt
    )
    const renewed = { ...lifecycle, tokens: next, refreshUncertain: false }
    if (!next.scopes.includes(PLAN_SCOPE))
      return stopPlan(record.id, current, renewed, expected, 'plan_usage_disabled')
    await finishRenewal(record.id, current, renewed)
    return next
  }

  async function accessToken(expectedId?: string): Promise<BoundChatgptAccess> {
    const expected = generation
    const record = activeRegistration(await deps.store.chatgpt())
    requireCurrent(expected, record?.id)
    if (expectedId !== undefined && expectedId !== record?.id) throw aiFailure('unauthorized')
    if (!record || !record.enabled) throw aiFailure('not_configured')
    if (invalidClient(record)) throw aiFailure('client_configuration')
    const current = record.tokens
    if (!record.account || !current) throw aiFailure('not_configured')
    if (refreshWasRejected(record.id, current) || interruptedRenewal(record, current))
      throw aiFailure('unauthorized')
    if (!current.scopes.includes(PLAN_SCOPE)) throw aiFailure('plan_usage_disabled')
    let usable = current
    let inFlight = refreshing?.generation === expected ? refreshing.result : null
    if (
      !inFlight &&
      !record.refreshUncertain &&
      current.refreshToken &&
      current.expiresAt - now() <= REFRESH_MARGIN &&
      (current.earliestRefreshAt === null || current.earliestRefreshAt <= now())
    ) {
      const result = refresh(record, current, expected).finally(() => {
        if (refreshing?.result === result) refreshing = null
      })
      refreshing = { generation: expected, result }
      inFlight = result
    }
    if (inFlight) {
      try {
        usable = await inFlight
      } catch (error) {
        const code = failureCode(error)
        if (
          code === 'unauthorized' ||
          code === 'plan_usage_disabled' ||
          code === 'client_configuration' ||
          current.expiresAt <= now()
        )
          throw error
      }
    }
    const authorize = () => {
      requireCurrent(expected, record.id)
      if (usable.expiresAt <= now() || refreshWasRejected(record.id, usable))
        throw aiFailure('unauthorized')
    }
    authorize()
    if (!usable.accessToken) throw aiFailure('unauthorized')
    return {
      token: usable.accessToken,
      registrationId: record.id,
      choice: record.choice,
      authorize
    }
  }

  async function finishSignOut(id: string | null, onActive?: () => void) {
    const saved = await deps.store.chatgpt().catch((error: unknown) => {
      signOutRetries.add(id)
      throw error
    })
    const record =
      id === null ? activeRegistration(saved) : saved.registrations.find((entry) => entry.id === id)
    if (!record) {
      if (id !== null) throw aiFailure('invalid_request')
      signOutRetries.delete(null)
      return
    }
    if (saved.activeId === record.id) {
      generation += 1
      onActive?.()
    }
    const refreshToken = record.tokens?.refreshToken
    const signedOut = {
      account: record.account,
      tokens: null,
      refreshUncertain: false,
      revocationUnconfirmed:
        !!refreshToken ||
        record.revocationUnconfirmed ||
        (!!record.tokens?.accessToken && record.tokens.expiresAt > now())
    }
    const saveSignedOut = (revocationUnconfirmed: boolean) =>
      deps.store.updateChatgpt((current) => ({
        ...current,
        activeId: current.activeId === record.id ? null : current.activeId,
        registrations: current.registrations.map((entry) =>
          entry.id === record.id ? { ...entry, ...signedOut, revocationUnconfirmed } : entry
        )
      }))
    try {
      await saveSignedOut(signedOut.revocationUnconfirmed)
    } catch (error) {
      signOutRetries.add(record.id)
      signOutRetries.delete(null)
      throw error
    }
    signOutRetries.delete(record.id)
    signOutRetries.delete(null)
    rejectedRefreshes.delete(record.id)
    localRenewals.delete(record.id)
    if (!record.account || !refreshToken) return
    const body = revokeRequestBody(record.account.clientId, refreshToken)
    const deadline = AbortSignal.timeout(5000)
    let backoff = 250
    for (let round = 0; round < 2 && !deadline.aborted; round++) {
      let response: Response | null = null
      try {
        if (round) await delay(backoff, undefined, { signal: deadline })
        response = await post(await discover(deadline), body, deadline)
      } catch {
        continue
      }
      if (response.status === 200 && (await oauthBody(response))?.length === 0) {
        if (!record.refreshUncertain) await saveSignedOut(false).catch(() => undefined)
        return
      }
      if (response.status < 500) return
      const retryAfter = response.headers.get('retry-after')
      if (retryAfter && /^\d{1,6}$/.test(retryAfter)) {
        const seconds = Number(retryAfter)
        if (seconds >= 5) return
        backoff = Math.max(backoff, seconds * 1000)
      }
    }
  }

  function accountStatus(entry: ChatgptRegistration) {
    const rejected = refreshWasRejected(entry.id, entry.tokens)
    const tokens = accountBlocked(entry.id) || rejected ? null : entry.tokens
    const planUsage = !!tokens?.scopes.includes(PLAN_SCOPE)
    const instant = now()
    const planAvailable =
      planUsage &&
      !!tokens &&
      !interruptedRenewal(entry, tokens) &&
      ((!!tokens.accessToken && tokens.expiresAt > instant) ||
        (!entry.refreshUncertain &&
          !!tokens.refreshToken &&
          (tokens.earliestRefreshAt === null || tokens.earliestRefreshAt <= instant)))
    // Only the service's renewal back-off stands in the way; it recovers by itself.
    const planWaiting =
      planUsage &&
      !planAvailable &&
      !!tokens &&
      !interruptedRenewal(entry, tokens) &&
      !entry.refreshUncertain &&
      !!tokens.refreshToken &&
      tokens.earliestRefreshAt !== null &&
      tokens.earliestRefreshAt > instant
    // Spec C5: the last renewal's outcome is unknown (after a restart, or its
    // access token has run out meanwhile); only a new sign-in recovers.
    const renewalUnconfirmed = planUsage && !planAvailable && !!tokens && entry.refreshUncertain
    return {
      id: entry.id,
      number: entry.number,
      email: entry.account?.email ?? null,
      signedIn: !!tokens,
      enabled: !!tokens && entry.enabled,
      planUsage,
      planAvailable,
      ...(planWaiting ? { planWaiting: true as const } : {}),
      ...(renewalUnconfirmed ? { renewalUnconfirmed: true as const } : {}),
      ...(invalidClient(entry) ? { clientInvalid: true as const } : {}),
      revocationUnconfirmed: entry.revocationUnconfirmed,
      signOutRetry: signOutRetries.has(entry.id) || signOutRetries.has(null) || rejected
    }
  }

  return {
    signIn,
    signingIn: () => pending !== null,
    cancel,
    accessToken,
    select: (id: string) => changeRegistration(id, 'select'),
    setEnabled: (id: string, enabled: boolean) => changeRegistration(id, enabled),
    forget: (id: string) => changeRegistration(id, 'forget'),
    saveChoice: async (bound: BoundChatgptAccess, choice: AiChoice) =>
      deps.store.updateChatgpt(
        (saved) => ({
          ...saved,
          registrations: saved.registrations.map((entry) =>
            entry.id === bound.registrationId ? { ...entry, choice } : entry
          )
        }),
        bound.authorize
      ),
    async status() {
      const saved = await deps.store.chatgpt().catch(() => null)
      if (!saved)
        return {
          account: null,
          tokens: null,
          choice: null,
          activeId: null,
          registrations: [],
          hasSelected: false,
          planAvailable: false,
          revocationUnconfirmed: false,
          signOutRetry: signOutRetries.size > 0,
          unreadable: true as const
        }
      const record = activeRegistration(saved)
      const active = record && accountStatus(record)
      const tokens = active?.enabled ? (record?.tokens ?? null) : null
      return {
        activeId: tokens ? saved.activeId : null,
        hasSelected: saved.hasSelected,
        registrations: saved.registrations.map(accountStatus),
        account: record?.account ?? null,
        choice: record?.choice ?? null,
        revocationUnconfirmed: active?.revocationUnconfirmed ?? false,
        tokens,
        planAvailable: !!active?.enabled && active.planAvailable,
        signOutRetry: active?.signOutRetry ?? signOutRetries.has(null),
        unreadable: false as const
      }
    },
    signOut(registrationId?: string, onActive?: () => void) {
      const id = registrationId ?? null
      if (signingOut)
        return signingOut.id === id ? signingOut.done : Promise.reject(aiFailure('invalid_request'))
      if (changingRegistration) return Promise.reject(aiFailure('invalid_request'))
      if (
        pending &&
        (id === null || pending.registrationId === id || pending.registrationId === undefined)
      )
        cancel()
      const done = Promise.resolve()
        .then(() => finishSignOut(id, onActive))
        .finally(() => {
          signingOut = null
        })
      signingOut = { id, done }
      return done
    }
  }
}

export type ChatgptSession = ReturnType<typeof createChatgptSession>
