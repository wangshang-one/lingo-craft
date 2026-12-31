// Sign in with ChatGPT for locally hosted apps (0091), as OpenAI documents it at
// developers.openai.com/siwc/token-sharing-open-source: OAuth authorization code
// with PKCE, a public client without a secret, a 127.0.0.1 loopback callback,
// dynamic client registration on the first sign-in. Pure: the host supplies
// random values, hashing, the network and the ID-token signature check.

export const AUTH_ISSUER = 'https://auth.openai.com'
export const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
export const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
export const JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json'
export const RESOURCE = 'https://api.openai.com/v1'
export const DYNAMIC_CLIENT = 'dynamic_agent_client'
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
export const SCOPES =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
export const CALLBACK_PATH = '/auth/callback'
export const APP_NAME = 'Lingo Craft'

export interface AuthorizeInput {
  // Saved issued client ID; null for the first sign-in (dynamic registration).
  readonly clientId: string | null
  readonly hostId: string
  readonly redirectUri: string
  readonly state: string
  readonly nonce: string
  readonly codeChallenge: string
  readonly idTokenHint?: string | null
  readonly loginHint?: string | null
  readonly consent?: boolean
}

export function authorizeUrl(input: AuthorizeInput): string {
  const params = new URLSearchParams({
    client_id: input.clientId ?? DYNAMIC_CLIENT,
    ...(input.clientId ? {} : { agent_name_hint: APP_NAME }),
    ext_agent_host_id: input.hostId,
    response_type: 'code',
    redirect_uri: input.redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state: input.state,
    nonce: input.nonce,
    code_challenge_method: 'S256',
    code_challenge: input.codeChallenge
  })
  if (input.clientId && input.idTokenHint) params.set('id_token_hint', input.idTokenHint)
  if (input.clientId && input.loginHint) params.set('login_hint', input.loginHint)
  if (input.clientId && input.consent) params.set('prompt', 'consent')
  return `${AUTHORIZE_URL}?${params.toString()}`
}

export const isHostId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

export const isIssuedClientId = (value: unknown): value is string =>
  typeof value === 'string' && /^oaiapp_[\w.-]{1,193}$/.test(value)

// base64url without padding, as PKCE wants it.
export const base64url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export type CallbackResult =
  | { readonly kind: 'code'; readonly code: string; readonly clientId: string | null }
  | { readonly kind: 'denied' }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'invalid' }

// Reads the loopback callback. The state must match the pending attempt before
// anything else in it is used.
export function readCallback(query: URLSearchParams, expectedState: string): CallbackResult {
  if (['state', 'code', 'client_id', 'error'].some((key) => query.getAll(key).length > 1))
    return { kind: 'invalid' }
  if (query.get('state') !== expectedState) return { kind: 'invalid' }
  const error = query.get('error')
  if (error === 'access_denied') return { kind: 'denied' }
  if (error) return { kind: 'error', error: error.slice(0, 100) }
  const code = query.get('code')
  if (!code || code.length > 4096) return { kind: 'invalid' }
  const clientId = query.get('client_id')
  if (clientId !== null && !isIssuedClientId(clientId)) return { kind: 'invalid' }
  return {
    kind: 'code',
    code,
    clientId
  }
}

export const tokenRequestBody = (input: {
  clientId: string
  code: string
  codeVerifier: string
  redirectUri: string
}): URLSearchParams =>
  new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    resource: RESOURCE
  })

// Scope is left out so the grant stays as it was.
export const refreshRequestBody = (clientId: string, refreshToken: string): URLSearchParams =>
  new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    resource: RESOURCE
  })

export const revokeRequestBody = (clientId: string, refreshToken: string): URLSearchParams =>
  new URLSearchParams({
    token: refreshToken,
    token_type_hint: 'refresh_token',
    client_id: clientId
  })

export interface TokenSet {
  readonly accessToken: string | null
  readonly refreshToken: string | null
  readonly idToken: string | null
  readonly expiresIn: number
  readonly earliestRefreshAt: number | null
  readonly scopes: readonly string[]
}

export function readTokenResponse(value: unknown, identityOnlyAllowed = false): TokenSet | null {
  if (!value || typeof value !== 'object') return null
  const body = value as Record<string, unknown>
  const text = (key: string) =>
    typeof body[key] === 'string' && body[key] ? (body[key] as string) : null
  const accessToken = text('access_token')
  const idToken = text('id_token')
  const expiresIn = accessToken ? body.expires_in : 0
  if (
    !(accessToken || (identityOnlyAllowed && idToken)) ||
    (accessToken && text('token_type')?.toLowerCase() !== 'bearer') ||
    (accessToken && typeof body.scope !== 'string') ||
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    (accessToken && (expiresIn <= 0 || expiresIn > 86_400))
  )
    return null
  const earliest = body.earliest_refresh_at
  const earliestRefreshAt =
    typeof earliest === 'string'
      ? Date.parse(earliest)
      : typeof earliest === 'number' && Number.isSafeInteger(earliest)
        ? earliest * 1000
        : null
  if (
    earliest != null &&
    (earliestRefreshAt === null ||
      !Number.isSafeInteger(earliestRefreshAt) ||
      earliestRefreshAt <= 0)
  )
    return null
  return {
    accessToken,
    refreshToken: text('refresh_token'),
    idToken,
    expiresIn,
    earliestRefreshAt,
    scopes: (text('scope') ?? '').split(/\s+/).filter(Boolean)
  }
}

// Refresh failures that mean "sign in again" (OpenAI's Errors and recovery).
export const UNUSABLE_REFRESH = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused'
])

export interface IdTokenClaims {
  readonly subject: string
  readonly email: string | null
  readonly authenticationTime: number | null
}

// Claim checks after the host has verified the signature against OpenAI's JWKS.
export function checkIdTokenClaims(
  payload: unknown,
  expected: {
    clientId: string
    nonce: string
    now: number
    refresh?: true
    authenticationTime?: number | null
  }
): IdTokenClaims | null {
  if (!payload || typeof payload !== 'object') return null
  const claims = payload as Record<string, unknown>
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (
    claims.iss !== AUTH_ISSUER ||
    audience.length !== 1 ||
    audience[0] !== expected.clientId ||
    typeof claims.exp !== 'number' ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp * 1000 <= expected.now - 5_000 ||
    typeof claims.iat !== 'number' ||
    !Number.isSafeInteger(claims.iat) ||
    claims.iat * 1000 > expected.now + 5_000 ||
    (claims.nbf !== undefined &&
      (typeof claims.nbf !== 'number' ||
        !Number.isSafeInteger(claims.nbf) ||
        claims.nbf * 1000 > expected.now + 5_000)) ||
    (!(expected.refresh && claims.nonce === undefined) && claims.nonce !== expected.nonce) ||
    (claims.auth_time !== undefined &&
      (typeof claims.auth_time !== 'number' ||
        !Number.isSafeInteger(claims.auth_time) ||
        claims.auth_time * 1000 > expected.now + 5_000 ||
        (expected.refresh && claims.auth_time !== expected.authenticationTime))) ||
    typeof claims.sub !== 'string' ||
    !claims.sub
  )
    return null
  return {
    subject: claims.sub,
    email: typeof claims.email === 'string' ? claims.email.slice(0, 320) : null,
    authenticationTime: typeof claims.auth_time === 'number' ? claims.auth_time : null
  }
}

// Splits a JWT without trusting it.
export function decodeJwt(
  token: string
): { header: Record<string, unknown>; payload: unknown; signed: string; signature: Buffer } | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    const header = json(parts[0])
    if (!header || typeof header !== 'object') return null
    return {
      header,
      payload: json(parts[1]),
      signed: `${parts[0]}.${parts[1]}`,
      signature: Buffer.from(parts[2], 'base64url')
    }
  } catch {
    return null
  }
}

// The ChatGPT plan name, if the ID token carries one (as Codex reads it). Display
// only: nothing depends on it.
export function planFromIdToken(token: string | null): string | null {
  if (!token) return null
  const jwt = decodeJwt(token)
  const claims = (jwt?.payload ?? {}) as Record<string, unknown>
  const auth = (claims['https://api.openai.com/auth'] ?? {}) as Record<string, unknown>
  const plan = auth.chatgpt_plan_type ?? claims.chatgpt_plan_type
  return typeof plan === 'string' && /^[\w-]{1,30}$/.test(plan) ? plan : null
}
