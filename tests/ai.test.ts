import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  authorizeUrl,
  failureFor,
  readApiModels,
  readCallback,
  readGeminiAnswer,
  readGeminiModels,
  readPlanModels,
  readStream
} from '../src/main/modules/ai'
import { activeRegistration, createAiStore } from '../src/main/ai/store'
import { createAiHost } from '../src/main/ai/api'
import type { Cipher } from '../src/main/speech/store'
import type { AiChatEvent } from '../src/shared/contracts/ai'

// AI connection (0091, 0093). Plain Node: fake OpenAI (sign-in, JWKS, models,
// Responses stream, revocation), Anthropic and Gemini services, and a fake browser that follows the authorize
// URL to the app's real 127.0.0.1 callback listener. Nothing reaches OpenAI.

const cipher: Cipher = {
  available: async () => true,
  encrypt: async (text) => Buffer.from('enc:' + Buffer.from(text).toString('hex'), 'utf8'),
  decrypt: async (data) => Buffer.from(data.toString('utf8').slice(4), 'hex').toString('utf8')
}
const API_KEY = 'sk-test-0123456789abcdefghijklmnop'
const CLAUDE_KEY = 'sk-ant-test-0123456789abcdefghij'
const GEMINI_KEY = 'AQ.TestAuthorization0123456789abcdefghijklmnopqrstuvwxyz'
const OLD_GEMINI_KEY = 'AIzaTest0123456789abcdefghijklmn'
const CLIENT = 'oaiapp_test123'
const OTHER_CLIENT = 'oaiapp_other.team'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
function jwt(payload: Record<string, unknown>, key = privateKey, kid = 'k1'): string {
  const signed = `${b64({ alg: 'RS256', kid, typ: 'JWT' })}.${b64(payload)}`
  const signature = createSign('RSA-SHA256').update(signed).sign(key).toString('base64url')
  return `${signed}.${signature}`
}
const sse = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')

function signal<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

interface Fake {
  subject: string
  grantPlan: boolean
  deny: boolean
  // Spec C5: another OAuth error in the callback.
  callbackError: string | null
  badSignature: boolean
  refresh: 'ok' | 'invalid_grant' | 'invalid_client'
  refreshPlan?: boolean
  beforeRefresh?: () => Promise<void>
  beforeCodeExchange?: () => Promise<void>
  beforePlanModels?: () => Promise<void>
  // Pauses an API key's model list request (any /v1/models call made with the key).
  beforeApiModels?: () => Promise<void>
  refuseTokenDeletion?: boolean
  refuseSessionRead?: boolean
  earliestRefreshAt?: number
  responses: Response | null
  claudeCatalogUnavailable?: boolean
  calls: { url: string; body: string; auth: string | null; key: string | null }[]
  issued: number
  dynamicClient: string
  planModel: string
  planDefaultEffort: string | null
  geminiModel: string
  modelsByBearer: Map<string, string>
  // Replaces the API key's model list when set.
  apiModels?: { id: string; created: number }[]
  authorize: URLSearchParams[]
}

async function setup(
  run: (context: {
    host: ReturnType<typeof createAiHost>
    reopen: () => ReturnType<typeof createAiHost>
    fake: Fake
    clock: { now: number }
    directory: string
  }) => Promise<void>
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-ai-'))
  const clock = { now: Date.parse('2026-11-14T10:00:00Z') }
  const fake: Fake = {
    subject: 'user-1',
    grantPlan: true,
    deny: false,
    callbackError: null,
    badSignature: false,
    refresh: 'ok',
    responses: null,
    calls: [],
    issued: 0,
    dynamicClient: CLIENT,
    planModel: 'gpt-plan-main',
    planDefaultEffort: 'medium',
    geminiModel: 'gemini-test-pro',
    modelsByBearer: new Map(),
    authorize: []
  }
  let pending: { nonce: string; challenge: string; clientId: string } | null = null
  const tokens = (scope: string, nonce: string | null, clientId: string) => {
    fake.issued++
    return {
      access_token: `access-${fake.issued}`,
      refresh_token: `refresh-${fake.issued}`,
      token_type: 'Bearer',
      expires_in: 3600,
      scope,
      earliest_refresh_at: fake.earliestRefreshAt,
      ...(nonce
        ? {
            id_token: jwt(
              {
                iss: 'https://auth.openai.com',
                aud: clientId,
                sub: fake.subject,
                email: 'learner@example.com',
                nonce,
                iat: Math.floor(clock.now / 1000),
                exp: Math.floor(clock.now / 1000) + 3600
              },
              fake.badSignature ? other.privateKey : privateKey
            )
          }
        : {})
    }
  }
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = typeof init.body === 'string' ? init.body : ''
    const headers = new Headers(init.headers)
    fake.calls.push({
      url,
      body,
      auth: headers.get('authorization'),
      key: headers.get('x-api-key') ?? headers.get('x-goog-api-key')
    })
    if (fake.claudeCatalogUnavailable && url.startsWith('https://api.anthropic.com/v1/models'))
      return new Response('catalog unavailable', { status: 503 })
    if (url.startsWith('https://api.anthropic.com/v1/models'))
      // SDK 1.x sends the key as a bearer token; the older x-api-key form is accepted too.
      return headers.get('x-api-key') === CLAUDE_KEY ||
        headers.get('authorization') === `Bearer ${CLAUDE_KEY}`
        ? Response.json({
            data: [
              {
                type: 'model',
                id: 'claude-test-a',
                display_name: 'Claude Test A',
                created_at: '2026-01-01T00:00:00Z',
                capabilities: {
                  effort: {
                    supported: true,
                    low: { supported: true },
                    medium: { supported: true },
                    high: { supported: true },
                    xhigh: { supported: false },
                    max: { supported: false }
                  }
                }
              }
            ],
            has_more: false,
            first_id: 'claude-test-a',
            last_id: 'claude-test-a'
          })
        : Response.json(
            {
              type: 'error',
              error: { type: 'authentication_error', message: 'invalid x-api-key' }
            },
            { status: 401 }
          )
    if (url === 'https://api.anthropic.com/v1/messages')
      return new Response(
        [
          [
            'message_start',
            {
              type: 'message_start',
              message: {
                id: 'msg_1',
                type: 'message',
                role: 'assistant',
                model: 'claude-test-a',
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 12, output_tokens: 1 }
              }
            }
          ],
          [
            'content_block_start',
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
          ],
          [
            'content_block_delta',
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }
          ],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          [
            'message_delta',
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 3 }
            }
          ],
          ['message_stop', { type: 'message_stop' }]
        ]
          .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
          .join(''),
        { headers: { 'Content-Type': 'text/event-stream' } }
      )
    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?'))
      return Response.json({
        models: [
          {
            name: `models/${fake.geminiModel}`,
            displayName: 'Gemini Test Pro',
            supportedGenerationMethods: ['generateContent', 'countTokens']
          },
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
        ]
      })
    if (
      url ===
      `https://generativelanguage.googleapis.com/v1beta/models/${fake.geminiModel}:generateContent`
    )
      return headers.get('x-goog-api-key') === GEMINI_KEY
        ? Response.json({
            candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1 }
          })
        : Response.json(
            {
              error: {
                code: 400,
                message: 'API key not valid.',
                status: 'INVALID_ARGUMENT',
                details: [{ reason: 'API_KEY_INVALID' }]
              }
            },
            { status: 400 }
          )
    if (url === 'https://auth.openai.com/.well-known/openid-configuration')
      return Response.json({
        issuer: 'https://auth.openai.com',
        authorization_endpoint: 'https://auth.openai.com/api/accounts/authorize',
        token_endpoint: 'https://auth.openai.com/api/accounts/oauth/token',
        jwks_uri: 'https://auth.openai.com/.well-known/jwks.json',
        revocation_endpoint: 'https://auth.openai.com/api/accounts/oauth/revoke'
      })
    if (url === 'https://auth.openai.com/.well-known/jwks.json')
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] })
    if (url === 'https://auth.openai.com/api/accounts/oauth/token') {
      const form = new URLSearchParams(body)
      if (form.get('grant_type') === 'authorization_code') {
        await fake.beforeCodeExchange?.()
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (
          !pending ||
          form.get('code') !== 'the-code' ||
          challenge !== pending.challenge ||
          form.get('client_id') !== pending.clientId ||
          form.get('resource') !== 'https://api.openai.com/v1' ||
          !/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(form.get('redirect_uri') ?? '')
        )
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        const scope = `openid profile email offline_access resource.invoke${fake.grantPlan ? ' chatgpt.tokens.use.direct' : ''}`
        return Response.json(tokens(scope, pending.nonce, pending.clientId))
      }
      if (form.get('grant_type') === 'refresh_token') {
        await fake.beforeRefresh?.()
        const clientId = form.get('client_id')
        if (fake.refresh === 'invalid_client')
          return Response.json({ error: 'invalid_client' }, { status: 401 })
        if (fake.refresh === 'invalid_grant' || (clientId !== CLIENT && clientId !== OTHER_CLIENT))
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        return Response.json(
          tokens(
            'openid profile email offline_access resource.invoke' +
              (fake.refreshPlan === false ? '' : ' chatgpt.tokens.use.direct'),
            null,
            clientId
          )
        )
      }
    }
    if (url === 'https://auth.openai.com/api/accounts/oauth/revoke')
      return new Response('', { status: 200 })
    if (url === 'https://api.openai.com/v1/models') {
      const model = fake.modelsByBearer.get(headers.get('authorization') ?? '') ?? fake.planModel
      if (headers.get('authorization') !== `Bearer ${API_KEY}`) await fake.beforePlanModels?.()
      else await fake.beforeApiModels?.()
      return headers.get('authorization') === `Bearer ${API_KEY}`
        ? Response.json({
            data: fake.apiModels ?? [
              { id: 'gpt-old', created: 1 },
              { id: 'text-embedding-3-small', created: 5 },
              { id: 'gpt-new', created: 9 },
              { id: 'whisper-1', created: 3 }
            ]
          })
        : Response.json({
            models: [
              {
                slug: model,
                display_name: 'GPT Main',
                visibility: 'list',
                supported_reasoning_levels: [
                  { effort: 'low', description: 'Fast' },
                  { effort: 'medium', description: 'Balanced' },
                  { effort: 'high', description: 'Deep' }
                ],
                default_reasoning_level: fake.planDefaultEffort
              },
              { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' }
            ]
          })
    }
    if (url === 'https://api.openai.com/v1/responses') {
      if (fake.responses) return fake.responses
      return new Response(
        sse([
          { type: 'response.created', response: {} },
          { type: 'response.output_text.delta', delta: 'O' },
          { type: 'response.output_text.delta', delta: 'K' },
          {
            type: 'response.completed',
            response: { usage: { input_tokens: 12, output_tokens: 2 } }
          }
        ]),
        {
          headers: {
            'Content-Type': 'text/event-stream'
          }
        }
      )
    }
    return new Response('not found', { status: 404 })
  }
  // The "browser": reads the authorize URL and goes to the app's callback.
  const openExternal = async (url: string) => {
    const authorize = new URL(url)
    if (authorize.origin !== 'https://auth.openai.com') return
    const query = authorize.searchParams
    fake.authorize.push(query)
    const requestedClient = query.get('client_id') ?? ''
    pending = {
      nonce: query.get('nonce') ?? '',
      challenge: query.get('code_challenge') ?? '',
      clientId: requestedClient === 'dynamic_agent_client' ? fake.dynamicClient : requestedClient
    }
    const callback = new URL(query.get('redirect_uri') ?? '')
    callback.searchParams.set('state', query.get('state') ?? '')
    if (fake.deny) callback.searchParams.set('error', 'access_denied')
    else if (fake.callbackError) callback.searchParams.set('error', fake.callbackError)
    else {
      callback.searchParams.set('code', 'the-code')
      if (query.get('client_id') === 'dynamic_agent_client')
        callback.searchParams.set('client_id', fake.dynamicClient)
    }
    const page = await globalThis.fetch(callback)
    assert.equal(page.status, 200)
  }
  const credentialCipher: Cipher = {
    ...cipher,
    async decrypt(bytes) {
      if (fake.refuseSessionRead) throw new Error('synthetic credential read failure')
      return cipher.decrypt(bytes)
    },
    async encrypt(text) {
      if (fake.refuseTokenDeletion && text.startsWith('{')) {
        const saved = JSON.parse(text)
        if (saved.registrations?.some((entry: { tokens: unknown }) => entry.tokens === null))
          throw new Error('synthetic credential write failure')
      }
      return cipher.encrypt(text)
    }
  }
  const reopen = () =>
    createAiHost({
      store: createAiStore(path.join(directory, 'ai'), credentialCipher),
      fetch,
      openExternal,
      now: () => clock.now,
      signInLimitMs: 5000
    })
  const host = reopen()
  try {
    await run({ host, reopen, fake, clock, directory })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('authorize URLs, callbacks, model lists and streams are read as OpenAI documents them', () => {
  const first = new URL(
    authorizeUrl({
      clientId: null,
      hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000',
      redirectUri: 'http://127.0.0.1:1455/auth/callback',
      state: 's',
      nonce: 'n',
      codeChallenge: 'c'
    })
  ).searchParams
  assert.equal(first.get('client_id'), 'dynamic_agent_client')
  assert.equal(first.get('agent_name_hint'), 'Lingo Craft')
  assert.equal(
    first.get('scope'),
    'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
  )
  assert.equal(first.get('resource'), 'https://api.openai.com/v1')
  assert.equal(first.get('code_challenge_method'), 'S256')
  assert.equal(first.get('id_token_hint'), null)
  const again = new URL(
    authorizeUrl({
      clientId: CLIENT,
      hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000',
      redirectUri: 'http://127.0.0.1:1455/auth/callback',
      state: 's',
      nonce: 'n',
      codeChallenge: 'c',
      idTokenHint: 'id',
      loginHint: 'a@b.c'
    })
  ).searchParams
  assert.equal(again.get('client_id'), CLIENT)
  assert.equal(again.get('agent_name_hint'), null, 'only on first registration')
  assert.equal(again.get('id_token_hint'), 'id')
  assert.equal(again.get('login_hint'), 'a@b.c')

  assert.equal(readCallback(new URLSearchParams('state=x&code=c'), 'y').kind, 'invalid')
  assert.equal(readCallback(new URLSearchParams('state=y&error=access_denied'), 'y').kind, 'denied')
  assert.deepEqual(readCallback(new URLSearchParams(`state=y&code=c&client_id=${CLIENT}`), 'y'), {
    kind: 'code',
    code: 'c',
    clientId: CLIENT
  })

  assert.deepEqual(
    readPlanModels({
      models: [
        { slug: 'a', display_name: 'A', visibility: 'list' },
        { slug: 'b', visibility: 'hide' }
      ]
    }),
    [{ id: 'a', name: 'A', efforts: [], defaultEffort: null }]
  )
  assert.deepEqual(
    readPlanModels({
      models: [
        {
          slug: 'r',
          visibility: 'list',
          supported_reasoning_levels: [{ effort: 'high' }, { effort: 'BAD!' }, { effort: 'low' }],
          default_reasoning_level: 'high'
        },
        {
          slug: 'p',
          visibility: 'list',
          supportedReasoningEfforts: ['medium', 'low'],
          defaultReasoningEffort: 'unsupported'
        }
      ]
    }),
    [
      { id: 'r', name: 'r', efforts: ['low', 'high'], defaultEffort: 'high' },
      { id: 'p', name: 'p', efforts: ['low', 'medium'], defaultEffort: null }
    ]
  )
  assert.deepEqual(
    readGeminiModels({
      models: [
        {
          name: 'models/gemini-x',
          displayName: 'Gemini X',
          supportedGenerationMethods: ['generateContent']
        },
        { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-3.1-pro-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }
      ]
    }),
    [
      { id: 'gemini-x', name: 'Gemini X', efforts: [], defaultEffort: null },
      {
        id: 'gemini-3.1-pro-preview',
        name: 'gemini-3.1-pro-preview',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high'
      },
      { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', efforts: [], defaultEffort: null }
    ]
  )
  const geminiBad = readGeminiAnswer(
    400,
    JSON.stringify({
      error: {
        message: 'API key not valid. AIzaSecretSecretSecret',
        details: [{ reason: 'API_KEY_INVALID' }]
      }
    })
  )
  assert.ok(geminiBad.kind === 'failed' && geminiBad.code === 'unauthorized')
  assert.ok(
    geminiBad.kind === 'failed' && !geminiBad.detail?.includes('SecretSecret'),
    'keys are masked'
  )
  assert.equal(
    readGeminiAnswer(429, '{"error":{"status":"RESOURCE_EXHAUSTED"}}').kind === 'failed' &&
      (readGeminiAnswer(429, '{"error":{"status":"RESOURCE_EXHAUSTED"}}') as { code: string }).code,
    'rate_limited'
  )
  assert.deepEqual(
    readApiModels({
      data: [
        { id: 'gpt-x', created: 1 },
        { id: 'dall-e-3', created: 2 },
        { id: 'o9-mini', created: 3 }
      ]
    })?.map((model) => model.id),
    ['o9-mini', 'gpt-x']
  )
  assert.deepEqual(
    readApiModels({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-sol-unknown' }] }),
    [
      {
        id: 'gpt-6.2-sol',
        name: 'gpt-6.2-sol',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: null
      },
      { id: 'gpt-6.2-sol-unknown', name: 'gpt-6.2-sol-unknown', efforts: [], defaultEffort: null }
    ]
  )

  assert.deepEqual(readStream(sse([{ type: 'response.output_text.delta', delta: 'hi' }])), {
    kind: 'failed',
    code: 'network',
    detail: 'stream ended without response.completed'
  })
  const limited = readStream(
    sse([
      {
        type: 'response.failed',
        response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }
      }
    ])
  )
  assert.ok(limited.kind === 'failed' && limited.code === 'usage_limit')
  assert.equal(readStream(sse([{ type: 'response.incomplete', response: {} }])).kind, 'failed')
  const refused = failureFor(
    401,
    JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad sk-abcdefghijkl' } })
  )
  assert.ok(refused.kind === 'failed' && refused.code === 'unauthorized')
  assert.ok(
    refused.kind === 'failed' && !refused.detail?.includes('abcdefghijkl'),
    'keys are masked'
  )
  assert.ok(
    (failureFor(503, '{"detail":"Direct routing unavailable"}') as { code: string }).code ===
      'service_unavailable'
  )
})

test('ChatGPT sign-in: loopback callback, PKCE exchange, signed ID token, plan models and a reply', () =>
  setup(async ({ host, fake, clock, directory }) => {
    const { api } = host
    assert.deepEqual(await api.test('chatgpt'), { ok: false, code: 'not_configured', detail: null })
    assert.deepEqual(await api.signIn(), { ok: true })
    const status = await api.status()
    assert.ok(status.ok)
    assert.equal(status.mode, 'chatgpt')
    assert.ok(status.chatgpt.registrationId)
    assert.deepEqual(status.chatgpt, {
      registrationId: status.chatgpt.registrationId,
      registrations: [
        {
          id: status.chatgpt.registrationId,
          number: 1,
          email: 'learner@example.com',
          signedIn: true,
          enabled: true,
          planUsage: true,
          planAvailable: true,
          signOutRetry: false,
          revocationUnconfirmed: false
        }
      ],
      canAdd: true,
      model: null,
      effort: null,
      signedIn: true,
      email: 'learner@example.com',
      plan: null,
      planUsage: true,
      planAvailable: true,
      signingIn: false
    })
    // Tokens are stored encrypted; the host ID is a urn:uuid made once.
    const credentials = await readFile(path.join(directory, 'ai', 'credentials.json'), 'utf8')
    assert.ok(!credentials.includes('access-1') && !credentials.includes('refresh-1'))
    const settings = JSON.parse(await readFile(path.join(directory, 'ai', 'settings.json'), 'utf8'))
    assert.match(settings.hostId, /^urn:uuid:[0-9a-f-]{36}$/)
    assert.equal(settings.account, undefined)
    // The plan catalog: display models only.
    assert.deepEqual(await api.models('chatgpt'), {
      ok: true,
      target: 'chatgpt',
      models: [
        {
          id: 'gpt-plan-main',
          name: 'GPT Main',
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'medium'
        }
      ]
    })
    const reply = await api.test('chatgpt')
    assert.deepEqual(reply, { ok: true, target: 'chatgpt', model: 'gpt-plan-main', text: 'OK' })
    const sent = fake.calls.find((call) => call.url.endsWith('/v1/responses'))!
    assert.equal(sent.auth, 'Bearer access-1')
    assert.deepEqual(
      { ...JSON.parse(sent.body), input: undefined },
      {
        model: 'gpt-plan-main',
        store: false,
        stream: true,
        input: undefined,
        reasoning: { effort: 'medium' }
      }
    )
    fake.planDefaultEffort = null
    // Spec C4: the catalog is reused until the assistant reopens or refreshes it.
    assert.ok((await api.models('chatgpt')).ok)
    assert.ok((await api.test('chatgpt')).ok)
    assert.equal(JSON.parse(fake.calls.at(-1)!.body).reasoning, undefined)
    fake.planDefaultEffort = 'medium'
    // A chosen reasoning effort is sent.
    assert.deepEqual(await api.setModel('chatgpt', 'gpt-plan-main', 'high'), { ok: true })
    assert.ok((await api.test('chatgpt')).ok)
    const withEffort = fake.calls.filter((call) => call.url.endsWith('/v1/responses')).at(-1)!
    assert.deepEqual(JSON.parse(withEffort.body).reasoning, { effort: 'high' })
    const limited = await api.status()
    assert.ok(limited.ok)
    assert.deepEqual(
      { model: limited.chatgpt.model, effort: limited.chatgpt.effort },
      { model: 'gpt-plan-main', effort: 'high' }
    )

    // Near expiry the token is refreshed once, even for two requests at once.
    clock.now += 58 * 60_000
    await Promise.all([api.models('chatgpt'), api.models('chatgpt')])
    assert.equal(
      fake.calls.filter((call) => call.body.includes('grant_type=refresh_token')).length,
      1
    )
    assert.equal(fake.calls.at(-1)!.auth, 'Bearer access-2')

    // Signing in again reuses the issued client and sends the hints.
    assert.deepEqual(await api.signIn(), { ok: true })
    const reauth = fake.calls.filter((call) => call.body.includes('grant_type=authorization_code'))
    assert.equal(reauth.length, 2)
    // Another account signing in where this one was expected is refused.
    fake.subject = 'someone-else'
    assert.deepEqual(await api.signIn(), {
      ok: false,
      code: 'sign_in_failed',
      detail: 'different_account'
    })
    assert.equal(
      ((await api.status()) as { chatgpt: { email: string } }).chatgpt.email,
      'learner@example.com'
    )
    fake.subject = 'user-1'

    // Sign out revokes the refresh token and forgets the tokens, not the client.
    assert.deepEqual(await api.signOut(), { ok: true })
    const revoke = fake.calls.find((call) => call.url.endsWith('/oauth/revoke'))!
    assert.match(revoke.body, /token_type_hint=refresh_token/)
    assert.match(revoke.body, new RegExp(`client_id=${CLIENT}`))
    const after = await api.status()
    assert.ok(after.ok && !after.chatgpt.signedIn)
    const kept = JSON.parse(await readFile(path.join(directory, 'ai', 'settings.json'), 'utf8'))
    assert.equal(kept.hostId, settings.hostId)
    assert.deepEqual(await api.signIn(), { ok: true })
    const lastExchange = fake.calls
      .filter((call) => call.body.includes('grant_type=authorization_code'))
      .at(-1)!
    assert.equal(new URLSearchParams(lastExchange.body).get('client_id'), CLIENT)
  }))

test('sign-out fences a late refresh and keeps uncertain remote revocation visible', () =>
  setup(async ({ host, fake, clock }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    clock.now += 58 * 60_000
    const entered = signal()
    const release = signal()
    fake.beforeRefresh = () => {
      entered.resolve()
      return release.promise
    }
    const models = api.models('chatgpt')
    await entered.promise
    try {
      assert.deepEqual(await api.signOut(), { ok: true })
    } finally {
      release.resolve()
    }
    assert.deepEqual(await models, { ok: false, code: 'unauthorized' })
    const state = await api.status()
    assert.ok(
      state.ok && !state.chatgpt.signedIn && state.chatgpt.registrations[0].revocationUnconfirmed
    )
  }))

test('an ambiguous refresh is recorded and cannot resume after restart', () =>
  setup(async ({ host, reopen, fake, clock, directory }) => {
    const { api } = host
    fake.earliestRefreshAt = Math.floor(clock.now / 1000) + 59 * 60
    assert.deepEqual(await api.signIn(), { ok: true })
    clock.now += 58 * 60_000
    const refreshes = () =>
      fake.calls.filter((call) => call.body.includes('grant_type=refresh_token'))
    assert.equal((await api.models('chatgpt')).ok, true)
    assert.equal(refreshes().length, 0)
    clock.now += 60_000
    fake.beforeRefresh = async () => {
      throw Error('synthetic connection loss')
    }
    assert.equal((await api.models('chatgpt')).ok, true)
    assert.equal((await api.models('chatgpt')).ok, true)
    assert.equal(refreshes().length, 1)
    const reread = await createAiStore(path.join(directory, 'ai'), cipher).chatgpt()
    assert.equal(activeRegistration(reread)?.refreshUncertain, true)
    const restarted = reopen().api
    assert.deepEqual(await restarted.models('chatgpt'), { ok: false, code: 'unauthorized' })
    clock.now += 60_000
    assert.deepEqual(await restarted.models('chatgpt'), { ok: false, code: 'unauthorized' })
    const expired = await api.status()
    assert.ok(expired.ok && expired.chatgpt.planUsage && !expired.chatgpt.planAvailable)
    // Spec C5: the reason is the unconfirmed renewal, after the restart too.
    const after = await restarted.status()
    assert.ok(after.ok && after.chatgpt.registrations[0].renewalUnconfirmed === true)
    assert.ok(expired.chatgpt.registrations[0].renewalUnconfirmed === true)
    assert.equal(refreshes().length, 1)
  }))

test('a failed local sign-out blocks access and exposes retry without switching billing', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    assert.deepEqual(await api.signIn(), { ok: true })
    // Spec C6: the first key saved API mode; the account is chosen explicitly.
    assert.deepEqual(await api.setMode('chatgpt'), { ok: true })
    fake.refuseTokenDeletion = true
    assert.deepEqual(await api.signOut(), { ok: false, code: 'failed' })
    assert.deepEqual(await api.models('chatgpt'), { ok: false, code: 'unauthorized' })
    const failed = await api.status()
    assert.ok(failed.ok && failed.mode === 'chatgpt' && failed.chatgpt.signOutRetry)
    fake.refuseTokenDeletion = false
    assert.deepEqual(await api.signOut(), { ok: true })
    const retried = await api.status()
    assert.ok(retried.ok && retried.mode === 'chatgpt' && !retried.chatgpt.signOutRetry)
  }))

test('a connection test still loading the model list does not send after sign-out', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const entered = signal()
    const release = signal()
    fake.beforePlanModels = () => {
      entered.resolve()
      return release.promise
    }
    const reply = api.test('chatgpt')
    await entered.promise
    try {
      assert.deepEqual(await api.signOut(), { ok: true })
    } finally {
      release.resolve()
    }
    assert.deepEqual(await reply, { ok: false, code: 'unauthorized', detail: null })
    assert.equal(
      fake.calls.some((call) => call.url.endsWith('/v1/responses')),
      false
    )
  }))

test('definitive refresh refusal blocks the old access token after restart even when persistence fails', () =>
  setup(async ({ host, reopen, fake, clock }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    clock.now += 58 * 60_000
    fake.refresh = 'invalid_grant'
    fake.refuseTokenDeletion = true
    assert.deepEqual(await api.models('chatgpt'), { ok: false, code: 'unauthorized' })
    const state = await api.status()
    assert.ok(state.ok && !state.chatgpt.signedIn)
    const restarted = reopen().api
    assert.deepEqual(await restarted.models('chatgpt'), { ok: false, code: 'unauthorized' })
    const saved = await restarted.status()
    assert.ok(saved.ok && !saved.chatgpt.planAvailable)
  }))

test('an invalid ChatGPT client remains distinguishable after restart', () =>
  setup(async ({ host, reopen, fake, clock }) => {
    assert.deepEqual(await host.api.signIn(), { ok: true })
    clock.now += 58 * 60_000
    fake.refresh = 'invalid_client'
    assert.deepEqual(await host.api.models('chatgpt'), { ok: false, code: 'client_configuration' })
    const restarted = reopen().api
    const saved = await restarted.status()
    assert.ok(saved.ok && !saved.chatgpt.planAvailable)
    const profile = saved.chatgpt.registrations[0]
    assert.ok(profile.clientInvalid && !profile.signedIn)
    assert.deepEqual(await restarted.signIn({ registrationId: profile.id }), {
      ok: false,
      code: 'client_configuration'
    })
    assert.equal(fake.authorize.length, 1)
  }))

test('cancel after the callback preserves the committed account and later settings', () =>
  setup(async ({ host, fake, directory }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const entered = signal()
    const release = signal()
    fake.beforeCodeExchange = () => {
      entered.resolve()
      return release.promise
    }
    fake.subject = 'another-account'
    fake.dynamicClient = OTHER_CLIENT
    const login = api.signIn({ otherAccount: true })
    await entered.promise
    assert.deepEqual(await api.signIn({ enablePlan: true }), { ok: false, code: 'invalid_request' })
    await api.cancelSignIn()
    assert.deepEqual(await api.setMode('api'), { ok: true })
    release.resolve()
    assert.deepEqual(await login, { ok: false, code: 'sign_in_cancelled' })
    const record = await createAiStore(path.join(directory, 'ai'), cipher).chatgpt()
    assert.equal(activeRegistration(record)?.account?.subject, 'user-1')
    const state = await api.status()
    assert.ok(state.ok && state.mode === 'api')
  }))

test('Gemini sends a saved thinking level after host reopen and omits it after reset', () =>
  setup(async ({ host, reopen, fake }) => {
    const model = 'gemini-3.1-pro-preview'
    fake.geminiModel = model
    assert.deepEqual(await host.api.saveKey('gemini', GEMINI_KEY), { ok: true })
    assert.deepEqual(await host.api.setModel('gemini', model, 'low'), { ok: true })
    const reopened = reopen().api
    const status = await reopened.status()
    assert.ok(status.ok)
    assert.equal(status.api.providers.gemini.effort, 'low')
    assert.equal((await reopened.test('gemini')).ok, true)
    assert.deepEqual(JSON.parse(fake.calls.at(-1)!.body).generationConfig, {
      thinkingConfig: { thinkingLevel: 'LOW' }
    })
    assert.deepEqual(await reopened.setModel('gemini', model, null), { ok: true })
    assert.equal((await reopen().api.test('gemini')).ok, true)
    assert.equal(JSON.parse(fake.calls.at(-1)!.body).generationConfig, undefined)
  }))

test('a catalog refresh can remove plan permission while retaining the verified account', () =>
  setup(async ({ host, fake, clock }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    clock.now += 58 * 60_000
    const previous = await api.status()
    assert.ok(previous.ok && previous.chatgpt.planAvailable && previous.chatgpt.registrationId)
    fake.refreshPlan = false
    assert.deepEqual(await api.models('chatgpt', previous.chatgpt.registrationId), {
      ok: false,
      code: 'plan_usage_disabled'
    })
    const latest = await api.status()
    assert.ok(latest.ok && latest.chatgpt.signedIn && !latest.chatgpt.planAvailable)
    assert.equal(latest.chatgpt.planUsage, false)
    assert.equal(
      fake.calls.some(({ url }) => url.endsWith('/models')),
      false
    )
  }))

test('same-email registrations retain independent model choices and survive restart', () =>
  setup(async ({ host, fake, reopen }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const first = await api.status()
    assert.ok(first.ok && first.chatgpt.registrationId)
    const firstId = first.chatgpt.registrationId
    fake.modelsByBearer.set('Bearer access-1', 'gpt-plan-main')
    assert.deepEqual(await api.setModel('chatgpt', 'gpt-plan-main', 'high', firstId), { ok: true })
    fake.dynamicClient = OTHER_CLIENT
    fake.modelsByBearer.set('Bearer access-2', 'gpt-plan-other')
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const added = await api.status()
    assert.ok(added.ok && added.chatgpt.registrationId === firstId)
    const otherId = added.chatgpt.registrations[1].id
    assert.notEqual(firstId, otherId)
    assert.deepEqual(await api.selectChatgpt(otherId), { ok: true })
    const next = await api.status()
    assert.ok(next.ok && next.chatgpt.registrationId === otherId)
    assert.equal(next.chatgpt.model, null)
    assert.deepEqual(
      next.chatgpt.registrations.map(({ number, email }) => [number, email]),
      [
        [1, 'learner@example.com'],
        [2, 'learner@example.com']
      ]
    )
    assert.deepEqual(await api.setModel('chatgpt', 'gpt-plan-other', 'low', otherId), { ok: true })
    assert.deepEqual(await api.setModel('chatgpt', 'gpt-plan-other', null, firstId), {
      ok: false,
      code: 'unauthorized'
    })
    const restarted = reopen().api
    const retained = await restarted.status()
    assert.ok(retained.ok && retained.chatgpt.registrationId === otherId)
    assert.equal(retained.chatgpt.model, 'gpt-plan-other')
    assert.deepEqual(await restarted.selectChatgpt(firstId), { ok: true })
    const restored = await restarted.status()
    assert.ok(restored.ok && restored.chatgpt.registrationId === firstId)
    assert.equal(restored.chatgpt.model, 'gpt-plan-main')
    assert.equal(restored.chatgpt.effort, 'high')
    assert.equal((await restarted.test('chatgpt')).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, 'Bearer access-1')
    fake.modelsByBearer.set('Bearer access-1', 'gpt-plan-updated')
    // Spec C4: a refreshed catalog that no longer lists the model refuses before sending.
    assert.ok((await restarted.models('chatgpt', firstId)).ok)
    const before = fake.calls.filter((item) => item.url.endsWith('/responses')).length
    assert.deepEqual(await restarted.test('chatgpt'), {
      ok: false,
      code: 'unsupported',
      detail: null
    })
    assert.equal(fake.calls.filter((item) => item.url.endsWith('/responses')).length, before)
    assert.deepEqual(await restarted.signOut(), { ok: true })
    assert.deepEqual(await restarted.forgetChatgpt(firstId), { ok: true })
    assert.deepEqual(await restarted.selectChatgpt(otherId), { ok: true })
    const remaining = await restarted.status()
    assert.ok(remaining.ok && remaining.chatgpt.signedIn)
    assert.deepEqual(
      remaining.chatgpt.registrations.map(({ id }) => id),
      [otherId]
    )
  }))

test('availability changes do not choose a different account or revoke a disabled session', () =>
  setup(async ({ host, fake, reopen }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const status = await api.status()
    assert.ok(status.ok)
    const [first, second] = status.chatgpt.registrations
    assert.ok(first.enabled && second.enabled)
    assert.equal(status.chatgpt.registrationId, first.id)
    const original = await host.chatgpt.accessToken(first.id)
    assert.deepEqual(await api.setChatgptEnabled(first.id, false), { ok: true })
    assert.throws(original.authorize, /unauthorized/)
    const restarted = reopen().api
    const disabled = await restarted.status()
    assert.ok(disabled.ok)
    assert.equal(disabled.mode, 'chatgpt')
    assert.equal(disabled.chatgpt.registrationId, null)
    assert.ok(disabled.chatgpt.registrations[0].signedIn)
    assert.equal(disabled.chatgpt.registrations[0].enabled, false)
    assert.deepEqual(await restarted.selectChatgpt(first.id), {
      ok: false,
      code: 'invalid_request'
    })
    assert.deepEqual(await restarted.models('chatgpt'), { ok: false, code: 'not_configured' })
    assert.equal(
      fake.calls.some(({ url }) => url.endsWith('/oauth/revoke')),
      false
    )
    assert.deepEqual(await restarted.selectChatgpt(second.id), { ok: true })
    assert.deepEqual(await restarted.setChatgptEnabled(first.id, true), { ok: true })
    assert.equal((await restarted.models('chatgpt', second.id)).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, 'Bearer access-2')
    assert.deepEqual(await restarted.signOut(first.id), { ok: true })
    const revocation = fake.calls.find(({ url }) => url.endsWith('/oauth/revoke'))
    assert.equal(new URLSearchParams(revocation?.body).get('client_id'), CLIENT)
    const remaining = await restarted.status()
    assert.ok(remaining.ok && remaining.chatgpt.registrationId === second.id)
    assert.ok(
      !remaining.chatgpt.registrations[0].signedIn && remaining.chatgpt.registrations[1].signedIn
    )
    assert.equal((await restarted.models('chatgpt', second.id)).ok, true)
  }))

test('a recovered credential read leaves sign-out retry scoped to its original account', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const added = await api.status()
    assert.ok(added.ok)
    const [current, other] = added.chatgpt.registrations
    fake.refuseSessionRead = true
    assert.deepEqual(await api.signOut(other.id), { ok: false, code: 'failed' })
    const failed = await api.status()
    assert.ok(failed.ok && failed.chatgpt.unreadable)
    fake.refuseSessionRead = false
    const recovered = await api.status()
    assert.ok(recovered.ok && recovered.chatgpt.registrationId === current.id)
    assert.deepEqual(
      recovered.chatgpt.registrations.map(({ signOutRetry }) => signOutRetry),
      [false, true]
    )
    assert.deepEqual(await api.signOut(other.id), { ok: true })
    const revocation = fake.calls.find(({ url }) => url.endsWith('/oauth/revoke'))
    assert.equal(new URLSearchParams(revocation?.body).get('client_id'), OTHER_CLIENT)
    assert.equal((await api.models('chatgpt', current.id)).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, 'Bearer access-1')
  }))

test('the prior registration format keeps all signed-in accounts eligible with the same selection', () =>
  setup(async ({ host, fake, directory, reopen }) => {
    assert.deepEqual(await host.api.signIn(), { ok: true })
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await host.api.signIn({ otherAccount: true }), { ok: true })
    const before = await host.api.status()
    assert.ok(before.ok && before.chatgpt.registrationId)
    const filename = path.join(directory, 'ai', 'credentials.json')
    const credentials = JSON.parse(await readFile(filename, 'utf8'))
    const record = JSON.parse(
      await cipher.decrypt(Buffer.from(credentials['chatgpt.session'], 'base64'))
    )
    for (const profile of record.registrations) delete profile.enabled
    credentials['chatgpt.session'] = (await cipher.encrypt(JSON.stringify(record))).toString(
      'base64'
    )
    await writeFile(filename, JSON.stringify(credentials))
    const migrated = await reopen().api.status()
    assert.ok(migrated.ok)
    assert.equal(migrated.chatgpt.registrationId, before.chatgpt.registrationId)
    assert.ok(migrated.chatgpt.registrations.every((entry) => entry.enabled && entry.signedIn))
    assert.equal(await readFile(filename, 'utf8'), JSON.stringify(credentials))
  }))

test('a definitive late refresh refusal is saved to its original registration after a switch', () =>
  setup(async ({ host, fake, clock, reopen }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const first = await api.status()
    assert.ok(first.ok && first.chatgpt.registrationId)
    clock.now += 58 * 60_000
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const other = await api.status()
    assert.ok(other.ok && other.chatgpt.registrationId === first.chatgpt.registrationId)
    const otherId = other.chatgpt.registrations[1].id
    const entered = signal()
    const release = signal()
    fake.refresh = 'invalid_grant'
    fake.beforeRefresh = () => {
      entered.resolve()
      return release.promise
    }
    const renewing = api.models('chatgpt', first.chatgpt.registrationId)
    await entered.promise
    try {
      assert.deepEqual(await api.selectChatgpt(otherId), { ok: true })
      assert.equal((await api.models('chatgpt', otherId)).ok, true)
    } finally {
      release.resolve()
    }
    assert.deepEqual(await renewing, { ok: false, code: 'unauthorized' })
    const restarted = reopen().api
    const state = await restarted.status()
    assert.ok(state.ok && state.chatgpt.registrationId === otherId)
    assert.deepEqual(
      state.chatgpt.registrations.map(({ signedIn }) => signedIn),
      [false, true]
    )
    assert.deepEqual(await restarted.selectChatgpt(first.chatgpt.registrationId), {
      ok: false,
      code: 'invalid_request'
    })
  }))

test('verified rotation after a switch updates only the displaced registration', () =>
  setup(async ({ host, fake, clock, reopen }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const first = await api.status()
    assert.ok(first.ok && first.chatgpt.registrationId)
    clock.now += 58 * 60_000
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const other = await api.status()
    assert.ok(other.ok && other.chatgpt.registrationId === first.chatgpt.registrationId)
    const otherId = other.chatgpt.registrations[1].id
    const entered = signal()
    const release = signal()
    fake.beforeRefresh = () => {
      entered.resolve()
      return release.promise
    }
    const renewing = api.models('chatgpt', first.chatgpt.registrationId)
    await entered.promise
    try {
      assert.deepEqual(await api.selectChatgpt(otherId), { ok: true })
    } finally {
      release.resolve()
    }
    assert.deepEqual(await renewing, { ok: false, code: 'unauthorized' })
    const restarted = reopen().api
    assert.equal((await restarted.models('chatgpt', otherId)).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, 'Bearer access-2')
    assert.deepEqual(await restarted.selectChatgpt(first.chatgpt.registrationId), { ok: true })
    assert.equal((await restarted.models('chatgpt', first.chatgpt.registrationId)).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, 'Bearer access-3')
  }))

test('a failed exchange saves the issued client without replacing the current registration', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const first = await api.status()
    assert.ok(first.ok && first.chatgpt.registrationId)
    fake.dynamicClient = OTHER_CLIENT
    fake.beforeCodeExchange = async () => {
      throw Error('synthetic exchange failure')
    }
    assert.equal((await api.signIn({ otherAccount: true })).ok, false)
    const failed = await api.status()
    assert.ok(failed.ok && failed.chatgpt.signedIn)
    assert.equal(failed.chatgpt.registrationId, first.chatgpt.registrationId)
    const issued = failed.chatgpt.registrations.find(({ signedIn }) => !signedIn)
    assert.ok(issued && issued.email === null)
    assert.deepEqual(await api.selectChatgpt(issued.id), { ok: false, code: 'invalid_request' })
    fake.beforeCodeExchange = undefined
    assert.deepEqual(await api.signIn({ registrationId: issued.id }), { ok: true })
    assert.equal(fake.authorize.at(-1)?.get('client_id'), OTHER_CLIENT)
    assert.equal(
      fake.authorize.at(-1)?.get('ext_agent_host_id'),
      fake.authorize[0].get('ext_agent_host_id')
    )
    const active = await api.status()
    assert.ok(active.ok && active.chatgpt.registrationId === first.chatgpt.registrationId)
    assert.deepEqual(await api.selectChatgpt(issued.id), { ok: true })
  }))

test('late model reads and stale ChatGPT turns cannot cross a registration switch', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    const first = await api.status()
    assert.ok(first.ok && first.chatgpt.registrationId)
    fake.dynamicClient = OTHER_CLIENT
    assert.deepEqual(await api.signIn({ otherAccount: true }), { ok: true })
    const next = await api.status()
    assert.ok(next.ok)
    const otherId = next.chatgpt.registrations[1].id
    assert.deepEqual(await api.selectChatgpt(otherId), { ok: true })
    const entered = signal()
    const release = signal()
    fake.beforePlanModels = () => {
      entered.resolve()
      return release.promise
    }
    const catalog = api.models('chatgpt', otherId)
    await entered.promise
    try {
      assert.deepEqual(await api.selectChatgpt(first.chatgpt.registrationId), { ok: true })
    } finally {
      release.resolve()
    }
    assert.deepEqual(await catalog, { ok: false, code: 'unauthorized' })
    const result = new Promise<void>((resolve, reject) => {
      const dispose = api.onChatEvent((event) => {
        if (event.turnId !== 'old-chat-account') return
        dispose()
        try {
          assert.ok(event.kind === 'error' && event.code === 'unauthorized')
          resolve()
        } catch (error) {
          reject(error)
        }
      })
    })
    assert.equal(
      (
        await api.chatStart({
          turnId: 'old-chat-account',
          purpose: 'chat',
          turns: [{ role: 'user', content: 'test account boundary' }],
          registrationId: otherId
        })
      ).ok,
      true
    )
    await result
    assert.equal(
      fake.calls.some(({ url }) => url.endsWith('/responses')),
      false
    )
  }))

test('the prior atomic session and its model are read without rewriting the credentials', () =>
  setup(async ({ host, fake, directory, reopen }) => {
    assert.deepEqual(await host.api.signIn(), { ok: true })
    const files = path.join(directory, 'ai')
    const data = path.join(files, 'credentials.json')
    const current = activeRegistration(await createAiStore(files, cipher).chatgpt())
    assert.ok(current)
    const { account, tokens, refreshUncertain, revocationUnconfirmed } = current
    const secret = await cipher.encrypt(
      JSON.stringify({ account, tokens, refreshUncertain, revocationUnconfirmed })
    )
    const previous = JSON.stringify({ 'chatgpt.session': secret.toString('base64') })
    await writeFile(data, previous)
    const settings = path.join(files, 'settings.json')
    await writeFile(
      settings,
      JSON.stringify({
        ...JSON.parse(await readFile(settings, 'utf8')),
        chatgpt: { model: 'gpt-plan-main', effort: 'low' }
      })
    )
    const restarted = reopen().api
    const state = await restarted.status()
    assert.ok(state.ok && state.chatgpt.signedIn)
    assert.equal(state.chatgpt.model, 'gpt-plan-main')
    assert.equal(state.chatgpt.effort, 'low')
    assert.equal(await readFile(data, 'utf8'), previous)
    assert.equal(fake.authorize.length, 1)
  }))

test('legacy split credentials stay on disk until the issued client is reauthorized', () =>
  setup(async ({ host, fake, directory }) => {
    const saved = path.join(directory, 'ai')
    await mkdir(saved, { recursive: true })
    const credentials = path.join(saved, 'credentials.json')
    const legacy = JSON.stringify({
      chatgpt: (await cipher.encrypt(JSON.stringify({ accessToken: 'synthetic-legacy' }))).toString(
        'base64'
      )
    })
    await writeFile(credentials, legacy)
    await writeFile(
      path.join(saved, 'settings.json'),
      JSON.stringify({
        mode: 'api',
        account: { clientId: CLIENT, subject: 'user-1', email: 'learner@example.com' }
      })
    )
    const { api } = host
    const before = await api.status()
    assert.ok(before.ok && !before.chatgpt.signedIn)
    assert.deepEqual(await api.models('chatgpt'), { ok: false, code: 'not_configured' })
    assert.equal(await readFile(credentials, 'utf8'), legacy)
    assert.deepEqual(await api.signIn(), { ok: true })
    const request = fake.calls.find((call) => call.body.includes('grant_type=authorization_code'))!
    assert.equal(new URLSearchParams(request.body).get('client_id'), CLIENT)
    const record = await createAiStore(saved, cipher).chatgpt()
    assert.equal(activeRegistration(record)?.account?.subject, 'user-1')
    const after = await api.status()
    assert.ok(after.ok && after.chatgpt.signedIn && after.mode === 'api')
  }))

test('C6: the first key, with no mode chosen and no account, saves API mode for good', () =>
  setup(async ({ host, reopen }) => {
    const { api } = host
    const fresh = await api.status()
    assert.ok(fresh.ok && fresh.mode === 'chatgpt', 'new settings default to the ChatGPT account')
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    const saved = await reopen().api.status()
    assert.ok(saved.ok && saved.mode === 'api' && saved.api.provider === 'openai')
    // Signing in later does not switch the mode back by itself.
    assert.deepEqual(await api.signIn(), { ok: true })
    const later = await reopen().api.status()
    assert.ok(later.ok && later.mode === 'api' && later.chatgpt.signedIn)
  }))

test('C6: a signed-in account keeps the mode when the first key is saved', () =>
  setup(async ({ host }) => {
    const { api } = host
    assert.deepEqual(await api.signIn(), { ok: true })
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    const status = await api.status()
    assert.ok(status.ok && status.mode === 'chatgpt')
  }))

test('declined plan use, refused consent, bad signatures and dead refresh tokens are explained', () =>
  setup(async ({ host, fake, clock }) => {
    const { api } = host
    fake.deny = true
    // Spec C5: a declined authorization is reported apart from a cancelled sign-in.
    assert.deepEqual(await api.signIn(), { ok: false, code: 'sign_in_declined' })
    fake.deny = false
    // Spec C5: only access_denied is declined; any other callback error is a
    // failure whose details name the provider's error code.
    fake.callbackError = 'server_error'
    assert.deepEqual(await api.signIn(), {
      ok: false,
      code: 'sign_in_failed',
      detail: 'server_error'
    })
    fake.callbackError = 'not a code <b>'
    assert.deepEqual(await api.signIn(), { ok: false, code: 'sign_in_failed', detail: 'callback' })
    fake.callbackError = null
    fake.badSignature = true
    // Spec C5: the failed step is kept for "Technical details".
    assert.deepEqual(await api.signIn(), {
      ok: false,
      code: 'sign_in_failed',
      detail: 'id_token_claims'
    })
    assert.ok(!((await api.status()) as { chatgpt: { signedIn: boolean } }).chatgpt.signedIn)
    fake.badSignature = false
    // Signed in, but the plan permission was not granted: no inference.
    fake.grantPlan = false
    assert.deepEqual(await api.signIn(), { ok: true })
    const status = await api.status()
    assert.ok(status.ok && status.chatgpt.signedIn && !status.chatgpt.planUsage)
    assert.deepEqual(await api.models('chatgpt'), { ok: false, code: 'plan_usage_disabled' })
    assert.equal(fake.calls.filter((call) => call.url.includes('api.openai.com')).length, 0)
    // A refresh token that no longer works: sign in again.
    fake.grantPlan = true
    assert.deepEqual(await api.signIn(), { ok: true })
    fake.refresh = 'invalid_grant'
    clock.now += 2 * 3_600_000
    assert.deepEqual(await api.models('chatgpt'), { ok: false, code: 'unauthorized' })
    assert.ok(!((await api.status()) as { chatgpt: { signedIn: boolean } }).chatgpt.signedIn)
    // A plan usage limit stops the request; nothing switches to another billing path.
    fake.refresh = 'ok'
    assert.deepEqual(await api.signIn(), { ok: true })
    await api.saveKey('openai', API_KEY)
    fake.responses = new Response(
      sse([
        {
          type: 'response.failed',
          response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } }
        }
      ])
    )
    const limited = await api.test('chatgpt')
    assert.ok(!limited.ok && limited.code === 'usage_limit')
    assert.ok(
      !fake.calls.some(
        (call) => call.auth === `Bearer ${API_KEY}` && call.url.endsWith('/responses')
      )
    )
  }))

test('API mode: OpenAI, Claude and Gemini keys, each with its own models and test', () =>
  setup(async ({ host, fake, directory }) => {
    const { api } = host
    // Each service checks its own key format.
    assert.deepEqual(await api.saveKey('openai', 'not-a-key'), {
      ok: false,
      code: 'key_format'
    })
    assert.deepEqual(await api.saveKey('anthropic', API_KEY), {
      ok: false,
      code: 'key_format'
    })
    assert.deepEqual(await api.saveKey('gemini', CLAUDE_KEY), {
      ok: false,
      code: 'key_format'
    })
    assert.deepEqual(await api.saveKey('openai', ` ${API_KEY} `), { ok: true })
    assert.deepEqual(await api.saveKey('anthropic', CLAUDE_KEY), { ok: true })
    assert.deepEqual(await api.saveKey('gemini', GEMINI_KEY), { ok: true })
    const credentials = await readFile(path.join(directory, 'ai', 'credentials.json'), 'utf8')
    for (const key of [API_KEY, CLAUDE_KEY, GEMINI_KEY]) assert.ok(!credentials.includes(key))
    const status = await api.status()
    assert.ok(status.ok)
    assert.ok(
      !JSON.stringify(status).includes(API_KEY) && !JSON.stringify(status).includes(CLAUDE_KEY)
    )
    assert.equal(status.mode, 'api', 'with no ChatGPT sign-in, keys mean API mode')
    assert.equal(status.api.provider, 'openai', 'the first key saved is the one in use')
    assert.ok(status.api.providers.anthropic.configured && status.api.providers.gemini.configured)

    // OpenAI: chat models newest first, its own model choice.
    const openai = await api.models('openai')
    assert.ok(openai.ok)
    assert.deepEqual(
      openai.models.map((model) => model.id),
      ['gpt-new', 'gpt-old']
    )
    assert.deepEqual(await api.setModel('openai', 'gpt-old', null), { ok: true })
    assert.deepEqual(await api.setModel('openai', 'bad model!', null), {
      ok: false,
      code: 'invalid_request'
    })
    assert.deepEqual(await api.test('openai'), {
      ok: true,
      target: 'openai',
      model: 'gpt-old',
      text: 'OK'
    })
    assert.equal(fake.calls.at(-1)!.auth, `Bearer ${API_KEY}`)

    // Claude through the official SDK: effort levels from the model list, sent when chosen.
    const claude = await api.models('anthropic')
    assert.deepEqual(claude, {
      ok: true,
      target: 'anthropic',
      models: [
        {
          id: 'claude-test-a',
          name: 'Claude Test A',
          efforts: ['low', 'medium', 'high'],
          defaultEffort: null
        }
      ]
    })
    const claudeDefault = await api.test('anthropic')
    assert.ok(claudeDefault.ok)
    assert.equal(claudeDefault.model, 'claude-test-a')
    assert.equal(JSON.parse(fake.calls.at(-1)!.body).output_config, undefined)
    assert.deepEqual(await api.setModel('anthropic', 'claude-test-a', null), { ok: true })
    fake.claudeCatalogUnavailable = true
    try {
      const callsBeforeReply = fake.calls.length
      const replyWithSavedModel = await api.test('anthropic')
      assert.ok(replyWithSavedModel.ok)
      assert.equal(replyWithSavedModel.model, 'claude-test-a')
      assert.deepEqual(
        fake.calls.slice(callsBeforeReply).map(({ url }) => url),
        ['https://api.anthropic.com/v1/messages']
      )
      assert.equal(JSON.parse(fake.calls.at(-1)!.body).output_config, undefined)
    } finally {
      fake.claudeCatalogUnavailable = false
    }
    assert.deepEqual(await api.setModel('anthropic', 'claude-test-a', 'high'), { ok: true })
    assert.deepEqual(await api.test('anthropic'), {
      ok: true,
      target: 'anthropic',
      model: 'claude-test-a',
      text: 'OK'
    })
    const sent = fake.calls
      .filter((call) => call.url === 'https://api.anthropic.com/v1/messages')
      .at(-1)!
    assert.equal(sent.auth, `Bearer ${CLAUDE_KEY}`)
    assert.deepEqual(
      { ...JSON.parse(sent.body), messages: undefined },
      {
        model: 'claude-test-a',
        max_tokens: 2048,
        output_config: { effort: 'high' },
        stream: true,
        messages: undefined
      }
    )

    // Gemini: key in a header, text models only.
    const gemini = await api.models('gemini')
    assert.deepEqual(gemini, {
      ok: true,
      target: 'gemini',
      models: [{ id: 'gemini-test-pro', name: 'Gemini Test Pro', efforts: [], defaultEffort: null }]
    })
    assert.deepEqual(await api.test('gemini'), {
      ok: true,
      target: 'gemini',
      model: 'gemini-test-pro',
      text: 'OK'
    })
    assert.ok(!fake.calls.some((call) => call.url.includes(GEMINI_KEY)), 'never in the address')

    // Choices are per service; switching the service in use keeps them.
    assert.deepEqual(await api.useProvider('anthropic'), { ok: true })
    const switched = await api.status()
    assert.ok(switched.ok)
    assert.equal(switched.api.provider, 'anthropic')
    assert.deepEqual(
      {
        openai: switched.api.providers.openai.model,
        anthropic: switched.api.providers.anthropic.effort
      },
      { openai: 'gpt-old', anthropic: 'high' }
    )

    // A refused key is explained, per service.
    assert.deepEqual(await api.saveKey('anthropic', 'sk-ant-wrong-0123456789abcdef'), { ok: true })
    const wrong = await api.models('anthropic')
    assert.ok(!wrong.ok && wrong.code === 'unauthorized')

    // Modes: API mode stays chosen; ChatGPT can be chosen too (it just isn't signed in).
    assert.deepEqual(await api.setMode('chatgpt'), { ok: true })
    assert.equal(((await api.status()) as { mode: string }).mode, 'chatgpt')
    assert.deepEqual(await api.clearKey('gemini'), { ok: true })
    assert.ok(
      !((await api.status()) as { api: { providers: { gemini: { configured: boolean } } } }).api
        .providers.gemini.configured
    )
  }))

test('API availability persists without losing keys, switching automatically, or sending an Off test', () =>
  setup(async ({ host, reopen, fake }) => {
    const { api } = host
    assert.deepEqual(await api.setApiEnabled('openai', true), {
      ok: false,
      code: 'not_configured'
    })
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    assert.deepEqual(await api.saveKey('anthropic', CLAUDE_KEY), { ok: true })
    assert.deepEqual(await api.setModel('openai', 'gpt-old', null), { ok: true })
    // A fresh host has no catalog yet, so its test pauses while reading the model list.
    const testingHost = reopen().api
    const entered = signal()
    const resume = signal()
    fake.beforeApiModels = async () => {
      entered.resolve()
      await resume.promise
    }
    const testing = testingHost.test('openai')
    await entered.promise
    assert.deepEqual(await testingHost.setApiEnabled('openai', false), { ok: true })
    resume.resolve()
    assert.deepEqual(await testing, { ok: false, code: 'not_configured', detail: null })
    fake.beforeApiModels = undefined
    assert.ok(fake.calls.every(({ url }) => new URL(url).pathname === '/v1/models'))

    const restarted = reopen().api
    const off = await restarted.status()
    assert.ok(off.ok)
    assert.equal(off.mode, 'api')
    assert.equal(off.api.provider, null)
    assert.deepEqual(off.api.providers.openai, {
      configured: true,
      enabled: false,
      model: 'gpt-old',
      effort: null
    })
    assert.equal(off.api.providers.anthropic.enabled, true)
    assert.deepEqual(await restarted.useProvider('openai'), {
      ok: false,
      code: 'not_configured'
    })
    assert.deepEqual(await restarted.test('openai'), {
      ok: false,
      code: 'not_configured',
      detail: null
    })
    assert.ok(fake.calls.every(({ url }) => new URL(url).pathname === '/v1/models'))
    assert.deepEqual(await restarted.saveKey('gemini', OLD_GEMINI_KEY), { ok: true })
    assert.deepEqual(await restarted.setApiEnabled('openai', true), { ok: true })
    const enabled = await restarted.status()
    assert.ok(enabled.ok)
    assert.equal(enabled.api.provider, null)
    assert.equal(enabled.api.providers.openai.enabled, true)
    assert.deepEqual(await restarted.useProvider('openai'), { ok: true })
    const selected = await restarted.status()
    assert.ok(selected.ok)
    assert.equal(selected.api.provider, 'openai')
    assert.equal((await restarted.test('openai')).ok, true)
    assert.equal(fake.calls.at(-1)?.auth, `Bearer ${API_KEY}`)
    assert.deepEqual(await restarted.clearKey('openai'), { ok: true })
    const cleared = await restarted.status()
    assert.ok(cleared.ok)
    assert.equal(cleared.api.provider, null)
    assert.equal(cleared.api.providers.openai.configured, false)
  }))

test('API Off stops its assistant turn before sending and leaves a ChatGPT turn alone', () =>
  setup(async ({ host, reopen, fake }) => {
    const { api } = host
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    assert.deepEqual(await api.setModel('openai', 'gpt-old', null), { ok: true })
    const chatWhileDisablingApi = async (target: 'openai' | 'chatgpt') => {
      // A fresh host has no catalog yet, so the turn pauses while reading the model list.
      const chatHost = reopen().api
      const entered = signal()
      const release = signal()
      const completed = signal<AiChatEvent>()
      const pause = () => {
        entered.resolve()
        return release.promise
      }
      if (target === 'openai') fake.beforeApiModels = pause
      else fake.beforePlanModels = pause
      const dispose = chatHost.onChatEvent((event) => {
        if (event.turnId === target && (event.kind === 'done' || event.kind === 'error'))
          completed.resolve(event)
      })
      try {
        assert.deepEqual(
          await chatHost.chatStart({
            turnId: target,
            expectedTarget: target,
            purpose: 'chat',
            turns: [{ role: 'user', content: 'Test provider availability' }]
          }),
          { ok: true }
        )
        await entered.promise
        assert.deepEqual(await chatHost.setApiEnabled('openai', false), { ok: true })
      } finally {
        release.resolve()
      }
      try {
        return await completed.promise
      } finally {
        dispose()
        fake.beforeApiModels = undefined
        fake.beforePlanModels = undefined
      }
    }
    const off = await chatWhileDisablingApi('openai')
    assert.ok(off.kind === 'done' && off.stopped)
    assert.ok(fake.calls.every(({ url }) => new URL(url).pathname === '/v1/models'))

    assert.deepEqual(await api.setApiEnabled('openai', true), { ok: true })
    assert.deepEqual(await api.useProvider('openai'), { ok: true })
    assert.deepEqual(await api.signIn(), { ok: true })
    // Spec C6: signing in does not leave the API mode the first key saved.
    const kept = await api.status()
    assert.ok(kept.ok && kept.mode === 'api')
    assert.deepEqual(await api.setMode('chatgpt'), { ok: true })
    const status = await api.status()
    assert.ok(status.ok && status.mode === 'chatgpt' && status.api.provider === 'openai')
    const chatgpt = await chatWhileDisablingApi('chatgpt')
    assert.ok(chatgpt.kind === 'done' && !chatgpt.stopped)
    assert.deepEqual(
      fake.calls.filter(({ url }) => url.endsWith('/responses')).map(({ auth }) => auth),
      ['Bearer access-1']
    )
  }))

test('disabling a saved ChatGPT account leaves the current API request running', () =>
  setup(async ({ host, reopen, fake }) => {
    const { api } = host
    await api.saveKey('openai', API_KEY)
    await api.setModel('openai', 'gpt-old', null)
    await api.signIn()
    const initial = await api.status()
    assert.ok(initial.ok && initial.chatgpt.registrationId)
    await api.setMode('api')
    // A fresh host has no catalog yet, so the turn pauses while reading the model list.
    const chatHost = reopen().api
    const entered = signal()
    const release = signal()
    const completed = signal<AiChatEvent>()
    fake.beforeApiModels = () => {
      entered.resolve()
      return release.promise
    }
    const dispose = chatHost.onChatEvent((event) => {
      if (event.turnId === 'api-isolated' && (event.kind === 'done' || event.kind === 'error'))
        completed.resolve(event)
    })
    try {
      assert.deepEqual(
        await chatHost.chatStart({
          turnId: 'api-isolated',
          expectedTarget: 'openai',
          purpose: 'chat',
          turns: [{ role: 'user', content: 'Synthetic test' }]
        }),
        { ok: true }
      )
      await entered.promise
      assert.deepEqual(await chatHost.setChatgptEnabled(initial.chatgpt.registrationId, false), {
        ok: true
      })
    } finally {
      release.resolve()
    }
    const event = await completed.promise
    dispose()
    assert.ok(event.kind === 'done' && !event.stopped)
    assert.equal(fake.calls.at(-1)?.auth, `Bearer ${API_KEY}`)
  }))

test('settings saved by the first version are read as before', () =>
  setup(async ({ host, directory }) => {
    const { writeFile, mkdir } = await import('node:fs/promises')
    await mkdir(path.join(directory, 'ai'), { recursive: true })
    await writeFile(
      path.join(directory, 'ai', 'settings.json'),
      JSON.stringify({
        connection: 'api_key',
        model: 'gpt-old',
        hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000'
      })
    )
    await writeFile(
      path.join(directory, 'ai', 'credentials.json'),
      JSON.stringify({ apiKey: (await cipher.encrypt(API_KEY)).toString('base64') })
    )
    const status = await host.api.status()
    assert.ok(status.ok)
    assert.equal(status.mode, 'api')
    assert.equal(status.api.provider, 'openai')
    assert.equal(status.api.providers.openai.configured, true)
    assert.equal(status.api.providers.openai.model, 'gpt-old')
    // Saving anything writes the current shape.
    await host.api.setMode('api')
    const saved = JSON.parse(await readFile(path.join(directory, 'ai', 'settings.json'), 'utf8'))
    assert.equal(saved.connection, undefined)
    assert.equal(saved.mode, 'api')
    assert.equal(saved.api.choices.openai.model, 'gpt-old')
  }))

test('the catalog drops chatgpt-* and search models, keeps 128 and is reused until refreshed (spec C4)', () =>
  setup(async ({ host, fake }) => {
    const { api } = host
    assert.deepEqual(await api.saveKey('openai', API_KEY), { ok: true })
    fake.apiModels = [
      { id: 'chatgpt-4o-latest', created: 900 },
      { id: 'gpt-4o-search-preview', created: 899 },
      ...Array.from({ length: 140 }, (_, index) => ({ id: `gpt-x-${index}`, created: index }))
    ]
    const listed = await api.models('openai')
    assert.ok(listed.ok)
    assert.equal(listed.models.length, 128)
    assert.ok(listed.models.every(({ id }) => !id.startsWith('chatgpt-') && !id.includes('search')))
    const reads = () =>
      fake.calls.filter(({ url }) => url === 'https://api.openai.com/v1/models').length
    const before = reads()
    assert.deepEqual(await api.setModel('openai', 'gpt-x-139', null), { ok: true })
    assert.equal(reads(), before, 'choosing a model reuses the catalog')
    assert.ok((await api.models('openai')).ok)
    assert.equal(reads(), before + 1, 'refreshing reads it again')
  }))

test('A9: a catalog or test limit reached while the body is read is a timeout', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-ai-limit-'))
  try {
    let stall = true
    const host = createAiHost({
      store: createAiStore(path.join(directory, 'ai'), cipher),
      openExternal: async () => undefined,
      requestLimitMs: 100,
      fetch: async (_url, init) => {
        // Headers arrive at once; the body never ends before the limit.
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            if (!stall) {
              controller.close()
              return
            }
            controller.enqueue(new TextEncoder().encode('{"data":['))
            init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
          }
        })
        return new Response(body, { headers: { 'content-type': 'application/json' } })
      }
    })
    assert.deepEqual(await host.api.saveKey('openai', API_KEY), { ok: true })
    assert.deepEqual(await host.api.models('openai'), { ok: false, code: 'timeout' })
    stall = false
    // A body that ends without a usable catalog is an unreadable reply.
    assert.deepEqual(await host.api.models('openai'), { ok: false, code: 'unreadable_reply' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
