import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { fakeChatResponse, type FakeChatControl } from './fake-ai-stream'

// A stand-in for OpenAI in desktop tests (0091): sign-in token endpoint with an
// RS256-signed ID token, JWKS, the ChatGPT plan model catalog, a streamed reply
// and revocation; plus a "browser" that follows the authorize URL to the app's
// 127.0.0.1 callback. Test-only; never part of the app.

export function createFakeOpenAi() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  let pending: { nonce: string; challenge: string; clientId: string } | null = null
  let nextClientId = 'oaiapp_desk'
  let holdNextCallback = false
  const calls: string[] = []
  const requests: { url: string; body: string }[] = []
  const catalogs: {
    geminiEmpty: boolean
    geminiWait?: Promise<void>
    openAiWait?: Promise<void>
  } = { geminiEmpty: false }
  const chat: FakeChatControl = { mode: 'normal', delayMs: 200 }
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push(url)
    const body = typeof init.body === 'string' ? init.body : ''
    if (body) requests.push({ url, body })
    if (url.endsWith('/.well-known/openid-configuration'))
      return Response.json({
        issuer: 'https://auth.openai.com',
        authorization_endpoint: 'https://auth.openai.com/api/accounts/authorize',
        token_endpoint: 'https://auth.openai.com/api/accounts/oauth/token',
        jwks_uri: 'https://auth.openai.com/.well-known/jwks.json',
        revocation_endpoint: 'https://auth.openai.com/api/accounts/oauth/revoke'
      })
    if (url.endsWith('/.well-known/jwks.json'))
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] })
    if (url.endsWith('/oauth/token')) {
      const form = new URLSearchParams(body)
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url')
      if (!pending || challenge !== pending.challenge || form.get('client_id') !== pending.clientId)
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      const signed = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({
        iss: 'https://auth.openai.com',
        aud: pending.clientId,
        sub: 'desk-user',
        email: 'learner@example.com',
        nonce: pending.nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600
      })}`
      const signature = createSign('RSA-SHA256')
        .update(signed)
        .sign(privateKey)
        .toString('base64url')
      return Response.json({
        access_token: 'desk-access',
        refresh_token: 'desk-refresh',
        id_token: `${signed}.${signature}`,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
      })
    }
    if (url.endsWith('/oauth/revoke')) return new Response('', { status: 200 })
    if (url === 'https://api.openai.com/v1/models') {
      if (catalogs.openAiWait) await catalogs.openAiWait
      return Response.json({
        data: [
          { id: 'gpt-desk', created: 2 },
          { id: 'gpt-desk-mini', created: 1 }
        ],
        models: [
          {
            slug: 'gpt-desk',
            display_name: 'GPT Desk',
            visibility: 'list',
            supported_reasoning_levels: [
              { effort: 'high' },
              { effort: 'medium' },
              { effort: 'low' }
            ],
            default_reasoning_level: 'medium'
          },
          { slug: 'gpt-desk-mini', display_name: 'GPT Desk mini', visibility: 'list' }
        ]
      })
    }
    if (url === 'https://api.openai.com/v1/responses' && !body.includes('Reply with exactly: OK'))
      return fakeChatResponse('openai', body, init.signal, chat)
    if (url === 'https://api.openai.com/v1/responses')
      return new Response(
        [
          { type: 'response.output_text.delta', delta: 'OK' },
          { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 1 } } }
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join('')
      )
    // A stand-in for Gemini (API mode).
    if (url.includes(':streamGenerateContent?alt=sse'))
      return fakeChatResponse('gemini', body, init.signal, chat)
    if (url.startsWith('https://api.anthropic.com/v1/models'))
      return Response.json({
        data: [
          {
            id: 'claude-desk',
            display_name: 'Claude Desk',
            type: 'model',
            created_at: '2026-10-01T00:00:00Z'
          }
        ],
        has_more: false,
        first_id: 'claude-desk',
        last_id: 'claude-desk'
      })
    if (url === 'https://api.anthropic.com/v1/messages')
      return fakeChatResponse('anthropic', body, init.signal, chat)
    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?')) {
      if (catalogs.geminiWait) await catalogs.geminiWait
      return Response.json({
        models: catalogs.geminiEmpty
          ? []
          : [
              {
                name: 'models/gemini-desk',
                displayName: 'Gemini Desk',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-3.1-pro-preview',
                displayName: 'Gemini 3.1 Pro',
                supportedGenerationMethods: ['generateContent']
              }
            ]
      })
    }
    if (url.endsWith('/models/gemini-desk:generateContent'))
      return Response.json({
        candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 1 }
      })
    return new Response('', { status: 404 })
  }
  // Every address the app asked the system browser to open (0109 checks sources).
  const opened: string[] = []
  const openExternal = async (url: string) => {
    opened.push(url)
    const authorize = new URL(url)
    if (authorize.origin !== 'https://auth.openai.com') return
    const query = authorize.searchParams
    const requestedClient = query.get('client_id')
    const clientId =
      requestedClient && requestedClient !== 'dynamic_agent_client' ? requestedClient : nextClientId
    pending = {
      nonce: query.get('nonce') ?? '',
      challenge: query.get('code_challenge') ?? '',
      clientId
    }
    const callback = new URL(query.get('redirect_uri') ?? '')
    callback.searchParams.set('state', query.get('state') ?? '')
    callback.searchParams.set('code', 'desk-code')
    callback.searchParams.set('client_id', clientId)
    if (holdNextCallback) {
      holdNextCallback = false
      return
    }
    // Like a browser: a moment later, after the page shows "waiting".
    setTimeout(() => void globalThis.fetch(callback).catch(() => undefined), 300)
  }
  const registerNext = (clientId: string) => {
    nextClientId = clientId
  }
  const holdNextBrowserCallback = () => {
    holdNextCallback = true
  }
  return {
    fetch,
    openExternal,
    calls,
    requests,
    chat,
    catalogs,
    opened,
    registerNext,
    holdNextBrowserCallback
  }
}
