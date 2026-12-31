// 0133: the second assistant review (docs/assistant-alignment.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'
import { failureFor, readGeminiAnswer, statusCode } from '../src/main/modules/ai'
import { createChatStream, TURN_DEADLINE_MS } from '../src/main/modules/ai'
import { claudeChat, failure as claudeFailure } from '../src/main/ai/anthropic'
import { failureCode } from '../src/main/ai/chatgpt'
import { createChatHost } from '../src/main/ai/chat'
import type { AiChatEvent, AiErrorCode } from '../src/shared/contracts/ai'
import { messages } from '../src/renderer/src/i18n/messages'
import { AI_ERROR_KEY, aiErrorAction, planBlock } from '../src/renderer/src/i18n/ai-errors'
import {
  emptyAssistant,
  omitEarlier,
  replyAgain,
  storedProposalIds,
  type AssistantMessage
} from '../src/renderer/src/features/assistant/state'
import { PAGE_MIN, SIDE_MAX, dockMax } from '../src/renderer/src/features/assistant/layout'

const english = (key: keyof typeof messages) => messages[key][1]

test('A9: the English texts are the specification table, word for word', () => {
  const table: [AiErrorCode, string][] = [
    ['unauthorized', 'The sign-in expired or the key was refused. Sign in again or check the key.'],
    ['forbidden', 'The service denied access for this account, key or model. Check AI settings.'],
    [
      'usage_limit',
      'The usage quota has been reached. Review the plan or billing limits, or choose another connection.'
    ],
    ['rate_limited', 'Too many requests. Wait a moment, then try again.'],
    ['service_unavailable', 'The service is busy or temporarily unavailable. Try again later.'],
    [
      'search_unavailable',
      'Web search is not available for this connection or model. Turn off Web search and send again, or choose another connection.'
    ],
    [
      'request_rejected',
      'The service did not accept this request. Try another model or a shorter message.'
    ],
    ['network', 'The service could not be reached. Check the network connection.'],
    ['timeout', 'The service timed out. Try again.'],
    ['unreadable_reply', 'The service reply could not be read.']
  ]
  for (const [code, text] of table) assert.equal(english(AI_ERROR_KEY[code]), text, code)
  // No text names one provider for every connection, nor a button that is not there.
  for (const key of Object.values(AI_ERROR_KEY))
    assert.doesNotMatch(english(key), /OpenAI\.|Manage usage/, key)
  // Spec E and C2.
  assert.equal(english('assistantWebSearchIncomplete'), 'Web search did not complete.')
  assert.equal(english('assistantHistoryOmitted'), 'Earlier messages were omitted.')
  assert.equal(english('aiChatgptForget'), 'Remove saved account')
  assert.equal(english('aiRefreshingModels'), 'Refreshing models…')
  assert.equal(
    english('aiErrorClientConfiguration'),
    'OpenAI rejected this registration. Remove the saved account, then add it again.'
  )
  assert.equal(english('assistantTaskDone'), 'Completed task')
  assert.equal(english('assistantTaskOpen'), 'Open task')
  assert.equal(english('assistantConversationFull'), 'This conversation is full. Start a new chat.')
  // A refusal by the app itself never reads as the service's.
  assert.doesNotMatch(english(AI_ERROR_KEY.invalid_request), /service/i)
  assert.equal(aiErrorAction('invalid_request', 'openai'), null)
  // One word for sign-in in Japanese, one for reasoning effort in Chinese.
  for (const [key, [zh, , ja]] of Object.entries(messages)) {
    assert.doesNotMatch(ja, /ログイン|ログアウト/, key)
    assert.doesNotMatch(zh, /思考强度/, key)
  }
})

test('A9: the actions: Usage for the ChatGPT account only; with a key, quota opens settings', () => {
  assert.equal(aiErrorAction('usage_limit', 'chatgpt'), 'usage')
  assert.equal(aiErrorAction('rate_limited', 'chatgpt'), 'usage')
  for (const target of ['openai', 'anthropic', 'gemini'] as const) {
    assert.equal(aiErrorAction('usage_limit', target), 'settings', target)
    assert.equal(aiErrorAction('rate_limited', target), null, target)
  }
  for (const code of [
    'unauthorized',
    'forbidden',
    'request_rejected',
    'search_unavailable'
  ] as const)
    assert.equal(aiErrorAction(code, 'openai'), 'settings', code)
  for (const code of ['service_unavailable', 'network', 'timeout', 'unreadable_reply'] as const)
    assert.equal(aiErrorAction(code, 'chatgpt'), null, code)
})

test('A9: OpenAI and ChatGPT errors map to the kinds by body, then by status', () => {
  const code = (status: number, body: unknown = {}) => {
    const outcome = failureFor(status, JSON.stringify(body))
    return outcome.kind === 'failed' ? outcome.code : null
  }
  assert.equal(code(400, { error: { message: 'Bad input' } }), 'request_rejected')
  assert.equal(code(401), 'unauthorized')
  // An API key's 403 is forbidden, never the ChatGPT plan text.
  assert.equal(code(403, { error: { message: 'Project does not have access' } }), 'forbidden')
  assert.equal(
    code(403, { error: { code: 'subscription_sharing_user_not_eligible' } }),
    'not_eligible'
  )
  assert.equal(
    code(403, { error: { code: 'chatpass_v2_scope_not_authorized' } }),
    'plan_usage_disabled'
  )
  assert.equal(code(404, { error: { code: 'model_not_found' } }), 'unsupported')
  assert.equal(code(404, { error: { message: 'The model `gpt-x` does not exist' } }), 'unsupported')
  assert.equal(code(404, { error: { message: 'Not found' } }), 'request_rejected')
  assert.equal(code(408), 'timeout')
  assert.equal(code(429, { error: { code: 'rate_limit_exceeded' } }), 'rate_limited')
  assert.equal(code(429, { error: { code: 'insufficient_quota' } }), 'usage_limit')
  assert.equal(code(429, { error: { type: 'usage_limit_reached' } }), 'usage_limit')
  assert.equal(code(429), 'rate_limited')
  for (const status of [500, 502, 503, 529]) assert.equal(statusCode(status), 'service_unavailable')
})

test('A9: Gemini errors: forbidden, daily quota apart from rate limits, unsupported models', () => {
  const code = (status: number, error: Record<string, unknown>) => {
    const outcome = readGeminiAnswer(status, JSON.stringify({ error }))
    return outcome.kind === 'failed' ? outcome.code : null
  }
  assert.equal(
    code(400, {
      status: 'INVALID_ARGUMENT',
      message: 'API key not valid. Please pass a valid API key.'
    }),
    'unauthorized'
  )
  assert.equal(code(400, { status: 'INVALID_ARGUMENT', message: 'Bad' }), 'request_rejected')
  assert.equal(code(403, { status: 'PERMISSION_DENIED', message: 'Denied' }), 'forbidden')
  const quota = (quotaId: string) => ({
    status: 'RESOURCE_EXHAUSTED',
    message: 'You exceeded your current quota',
    details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] }]
  })
  assert.equal(code(429, quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier')), 'usage_limit')
  assert.equal(code(429, quota('GenerateRequestsPerMinutePerProjectPerModel')), 'rate_limited')
  assert.equal(code(404, { status: 'NOT_FOUND', message: 'models/x is not found' }), 'unsupported')
  assert.equal(code(503, { status: 'UNAVAILABLE', message: 'Overloaded' }), 'service_unavailable')
  assert.equal(code(504, { status: 'DEADLINE_EXCEEDED', message: 'Late' }), 'timeout')
  // An error inside the stream is read the same way.
  const parser = createChatStream('gemini', () => undefined)
  parser.push(`data: ${JSON.stringify({ error: { code: 429, ...quota('PerMinute') } })}\n\n`)
  assert.deepEqual(parser.finish(), { ok: false, code: 'rate_limited' })
})

test('A9: Claude errors by body type and status; a stream error event too', () => {
  const sdk = (status: number, type: string, message: string) =>
    claudeFailure(
      Anthropic.APIError.generate(
        status,
        { type: 'error', error: { type, message } },
        message,
        new Headers()
      )
    ).code
  assert.equal(sdk(400, 'invalid_request_error', 'messages: too long'), 'request_rejected')
  assert.equal(sdk(400, 'invalid_request_error', 'Your credit balance is too low'), 'usage_limit')
  assert.equal(sdk(401, 'authentication_error', 'invalid x-api-key'), 'unauthorized')
  assert.equal(sdk(403, 'permission_error', 'not allowed'), 'forbidden')
  assert.equal(sdk(404, 'not_found_error', 'model: claude-x'), 'unsupported')
  assert.equal(sdk(404, 'not_found_error', 'Not found'), 'request_rejected')
  assert.equal(sdk(429, 'rate_limit_error', 'slow down'), 'rate_limited')
  assert.equal(sdk(500, 'api_error', 'oops'), 'service_unavailable')
  assert.equal(sdk(529, 'overloaded_error', 'Overloaded'), 'service_unavailable')
  assert.equal(claudeFailure(new Anthropic.APIConnectionTimeoutError()).code, 'timeout')
  assert.equal(
    claudeFailure(new Anthropic.APIConnectionError({ message: 'offline' })).code,
    'network'
  )
  assert.equal(claudeFailure(new Error('Unexpected event order')).code, 'unreadable_reply')
  const parser = createChatStream('anthropic', () => undefined)
  parser.event({ type: 'error', error: { type: 'rate_limit_error', message: 'slow' } })
  assert.deepEqual(parser.finish(), { ok: false, code: 'rate_limited' })
  // A malformed event is an unreadable reply, not a generic failure.
  const broken = createChatStream('openai', () => undefined)
  broken.push('data: {not json\n\n')
  assert.deepEqual(broken.finish(), { ok: false, code: 'unreadable_reply' })
})

test('A12: one 600 s turn deadline; reaching it is the timeout kind', async () => {
  assert.equal(TURN_DEADLINE_MS, 600_000)
  // A request that receives nothing waits for the deadline (no shorter limit).
  let waited = 0
  const host = createChatHost({
    connection: async () => ({ target: 'openai', choice: { model: 'test', effort: null } }),
    credential: async () => 'test',
    resolveChoice: async (_target, choice) => ({ ...choice, model: 'test' }),
    turnDeadlineMs: 150,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        const started = Date.now()
        init.signal?.addEventListener('abort', () => {
          waited = Date.now() - started
          reject(new Error('aborted'))
        })
      })
  })
  const events: AiChatEvent[] = []
  const done = new Promise<void>((resolve) =>
    host.subscribe((event) => {
      events.push(event)
      if (event.kind === 'done' || event.kind === 'error') resolve()
    })
  )
  await host.start({
    turnId: 'deadline',
    purpose: 'chat',
    turns: [{ role: 'user', content: 'Wait' }]
  })
  await done
  assert.deepEqual(events.at(-1), { turnId: 'deadline', kind: 'error', code: 'timeout' })
  assert.ok(waited >= 140, `waited ${waited} ms`)
})

const message = (
  id: string,
  role: 'user' | 'assistant',
  extra: Partial<AssistantMessage> = {}
): AssistantMessage => ({ id, role, content: id, purpose: 'chat', state: 'done', ...extra })

test('A13: Regenerate for a completed reply; Retry when failed, stopped or incomplete', () => {
  assert.equal(replyAgain({ state: 'done' }), 'regenerate')
  assert.equal(replyAgain({ state: 'done', incomplete: true }), 'retry')
  assert.equal(replyAgain({ state: 'error' }), 'retry')
  assert.equal(replyAgain({ state: 'stopped' }), 'retry')
})

test('A14: the transcript follows the saved copy and says earlier messages were omitted', () => {
  const messages = [
    message('q1', 'user'),
    message('a1', 'assistant'),
    message('q2', 'user'),
    message('a2', 'assistant'),
    message('q3', 'user'),
    message('a3', 'assistant', { state: 'streaming' })
  ]
  const state = { ...emptyAssistant(), messages, full: true }
  const trimmed = omitEarlier(state, new Set(['q1', 'a1']), () => false)
  assert.equal(trimmed.omitted, true)
  assert.equal(trimmed.full, false)
  assert.deepEqual(
    trimmed.messages.map((item) => item.id),
    ['q2', 'a2', 'q3', 'a3']
  )
  // Applying the same save result again changes nothing more.
  assert.equal(
    omitEarlier(trimmed, new Set(['q1', 'a1']), () => false),
    trimmed
  )
  // A middle round left out by the store (the oldest one held a record).
  assert.deepEqual(
    omitEarlier(state, new Set(['q2', 'a2']), () => false).messages.map((item) => item.id),
    ['q1', 'a1', 'q3', 'a3']
  )
  // A card that became busy since the save started keeps its message in view.
  const busy = omitEarlier(state, new Set(['q1', 'a1']), (ids) => ids.has('a1'))
  assert.equal(busy.omitted, true)
  assert.equal(busy.messages.length, messages.length)
})

test('A11: a card sends only when the save confirms its own record', () => {
  const sent = [
    message('q', 'user'),
    message('a', 'assistant', { proposalIds: ['p1', 'p2'] }),
    message('q2', 'user'),
    message('a2', 'assistant', { proposalIds: ['p3'] })
  ]
  assert.deepEqual(
    [
      ...storedProposalIds(sent, [
        [1, 1],
        [3, 0]
      ])
    ],
    ['p2', 'p3']
  )
  // An `ok` save without the record (dropped by validation or left out) confirms nothing.
  assert.equal(storedProposalIds(sent, []).has('p1'), false)
  assert.equal(storedProposalIds(sent).size, 0)
})

test('C5: the four reasons a signed-in account cannot send', () => {
  assert.deepEqual(planBlock({ planUsage: false }), {
    reason: 'aiPlanEnableReason',
    action: 'enable'
  })
  assert.deepEqual(planBlock({ planUsage: true, renewalUnconfirmed: true }), {
    reason: 'aiPlanRenewalUnconfirmedReason',
    action: 'signIn'
  })
  assert.deepEqual(planBlock({ planUsage: true, planWaiting: true }), {
    reason: 'aiPlanWaitingReason',
    action: null
  })
  assert.deepEqual(planBlock({ planUsage: true }), {
    reason: 'aiPlanSignInAgainReason',
    action: 'signIn'
  })
  assert.equal(
    english('aiPlanRenewalUnconfirmedReason'),
    'The last session renewal could not be confirmed. Sign in again.'
  )
})

test('D9: docking whenever there is room, as wide as the specification allows', () => {
  for (const width of [900, 1000, 1099, 1240, 1600, 2400])
    assert.equal(
      dockMax(width),
      Math.min(SIDE_MAX, Math.floor(width / 2), width - PAGE_MIN - 1),
      String(width)
    )
  assert.equal(dockMax(900), 450)
  assert.equal(dockMax(1000), 500)
  assert.equal(dockMax(2400), 900)
  assert.ok(dockMax(900) >= 320, 'the narrowest docked window still fits the panel minimum')
})

test('A9: a Claude error event inside the stream keeps its kind (real SDK)', async () => {
  const sse = (type: string) =>
    [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`,
      `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type, message: 'stream error' } })}\n\n`
    ].join('')
  for (const [type, kind] of [
    ['overloaded_error', 'service_unavailable'],
    ['rate_limit_error', 'rate_limited'],
    ['api_error', 'service_unavailable'],
    ['something_new', 'service_unavailable']
  ] as const) {
    const events: unknown[] = []
    const error = await claudeChat(
      'sk-ant-test-0123456789abcdef',
      async () => new Response(sse(type), { headers: { 'content-type': 'text/event-stream' } }),
      {
        model: 'claude-test',
        effort: null,
        instructions: 'x',
        turns: [{ role: 'user', content: 'q' }]
      },
      new AbortController().signal,
      (event) => events.push(event)
    ).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.equal(failureCode(error), kind, type)
    assert.equal(events.length, 1, 'the message start was read first')
  }
})
