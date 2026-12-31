import type { AiProvider } from '../../src/shared/contracts/ai'

export type FakeToolStep = { text: string } | { calls: { name: string; args: unknown }[] }

export interface FakeChatControl {
  // 0133: 'quota' and 'forbidden' answer with each service's own error body.
  mode: 'normal' | 'malformed' | 'cut' | 'unauthorized' | 'quota' | 'forbidden'
  delayMs: number
  toolSteps?: FakeToolStep[]
  // 0109: how a request that includes web search is answered.
  webSearch?: 'answer' | 'refuse' | 'bad-tool'
}

// Pages the fake web search "finds" (0109); the second one is not http(s) and
// must never be shown or opened.
export const FAKE_WEB_SOURCES = [
  {
    url: 'https://news.example.jp/eat',
    title:
      '食べ歩きの記事：駅前の商店街で食べる人が増えている理由と、地域の人たちが考える新しい楽しみ方についての長い見出し'
  },
  { url: 'javascript:alert(1)', title: 'bad' }
] as const

// A searched answer in each protocol: one search, one cited page.
function fakeSearchEvents(target: AiProvider): unknown[] {
  const text = '新闻里的例句：「駅前で食べる」。\n\n[Ordinary link](https://example.org/ordinary)'
  if (target === 'openai')
    return [
      // The final event supplies the complete answer, including the link.
      {
        type: 'response.output_text.delta',
        item_id: 'msg-1',
        content_index: 0,
        delta: text.split('\n', 1)[0]
      },
      {
        type: 'response.completed',
        response: {
          usage: { input_tokens: 40, output_tokens: 12 },
          output: [
            {
              type: 'web_search_call',
              id: 'ws-1',
              status: 'completed',
              action: { type: 'search', query: '食べる ニュース' }
            },
            {
              type: 'web_search_call',
              id: 'ws-2',
              status: 'completed',
              action: { type: 'open_page', url: FAKE_WEB_SOURCES[0].url }
            },
            {
              type: 'message',
              id: 'msg-1',
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text,
                  annotations: [
                    ...FAKE_WEB_SOURCES.map((source) => ({
                      type: 'url_citation',
                      url: source.url,
                      title: source.title,
                      start_index: 0,
                      end_index: 4
                    })),
                    {
                      type: 'url_citation',
                      ...FAKE_WEB_SOURCES[0],
                      start_index: 0,
                      end_index: Array.from(text).length
                    }
                  ]
                }
              ]
            }
          ]
        }
      }
    ]
  return [
    {
      type: 'message_start',
      message: {
        id: 'msg-search',
        type: 'message',
        role: 'assistant',
        model: 'claude-desk',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 40, output_tokens: 1 }
      }
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {} }
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"query":"食べる ニュース"}' }
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          {
            type: 'web_search_result',
            url: FAKE_WEB_SOURCES[0].url,
            title: FAKE_WEB_SOURCES[0].title,
            encrypted_content: 'opaque',
            page_age: null
          }
        ]
      }
    },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text } },
    ...FAKE_WEB_SOURCES.map((source) => ({
      type: 'content_block_delta',
      index: 2,
      delta: {
        type: 'citations_delta',
        citation: {
          type: 'web_search_result_location',
          url: source.url,
          title: source.title,
          encrypted_index: 'opaque-index',
          cited_text: '駅前で食べる'
        }
      }
    })),
    { type: 'content_block_stop', index: 2 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 12, server_tool_use: { web_search_requests: 1 } }
    },
    { type: 'message_stop' }
  ]
}
export function fakeChatResponse(
  target: AiProvider,
  body: string,
  signal: AbortSignal | null | undefined,
  control: FakeChatControl
): Response {
  if (control.mode === 'unauthorized')
    return Response.json(
      { error: { code: 'invalid_api_key', message: 'refused test key' } },
      { status: 401 }
    )
  if (control.mode === 'quota')
    return target === 'anthropic'
      ? Response.json(
          {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'Your credit balance is too low' }
          },
          { status: 400 }
        )
      : target === 'gemini'
        ? Response.json(
            {
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'You exceeded your current quota',
                details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProject' }] }]
              }
            },
            { status: 429 }
          )
        : Response.json(
            { error: { code: 'insufficient_quota', message: 'quota' } },
            { status: 429 }
          )
  if (control.mode === 'forbidden')
    return Response.json(
      target === 'anthropic'
        ? { type: 'error', error: { type: 'permission_error', message: 'denied' } }
        : target === 'gemini'
          ? { error: { code: 403, status: 'PERMISSION_DENIED', message: 'denied' } }
          : { error: { message: 'Project does not have access to this model' } },
      { status: 403 }
    )
  const input = JSON.parse(body)
  const step = control.toolSteps?.shift()
  if (step) return fakeToolResponse(target, input, step)
  const tools: Record<string, unknown>[] = Array.isArray(input.tools) ? input.tools : []
  const searching =
    target === 'openai'
      ? tools.some((tool) => tool.type === 'web_search')
      : target === 'anthropic' && tools.some((tool) => tool.name === 'web_search')
  if (searching && control.webSearch === 'refuse')
    return Response.json(
      {
        error: {
          type: 'invalid_request_error',
          message:
            target === 'anthropic'
              ? 'Web search is not enabled'
              : 'This model does not support the web_search tool'
        }
      },
      { status: 400 }
    )
  if (searching && control.webSearch === 'bad-tool')
    return Response.json(
      {
        error: {
          type: 'invalid_request_error',
          message: 'Unsupported function schema when web_search is enabled'
        }
      },
      { status: 400 }
    )
  if (searching && control.webSearch === 'answer')
    return streamEvents(target, fakeSearchEvents(target), signal, control)
  // 0117: with files, content is a list of parts; the question is the text part.
  const textOf = (content: unknown): string | undefined =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.find(
            (part: { type?: string; text?: unknown }) =>
              typeof part?.text === 'string' && (part.type === undefined || /text/.test(part.type))
          )?.text
        : undefined
  const last =
    target === 'gemini'
      ? textOf(input.contents.at(-1)?.parts)
      : target === 'anthropic'
        ? textOf(input.messages.at(-1)?.content)
        : textOf(input.input.at(-1)?.content)
  const required =
    target === 'gemini'
      ? input.toolConfig?.functionCallingConfig.mode === 'ANY'
      : target === 'anthropic'
        ? input.tool_choice?.type === 'tool'
        : input.tool_choice?.name === 'example_candidates'
  const examples =
    required || /生成例句|Make examples|例文を作る|简单一点|换成职场|simpler/.test(last ?? '')
  const candidates = {
    examples: [
      { ja: '毎朝パンを食べます。', reading: 'まいあさぱんをたべます。', zh: '每天早上吃面包。' },
      { ja: '一緒に食べませんか。', reading: 'いっしょにたべませんか。', zh: '一起吃好吗？' },
      { ja: '今日は何を食べますか。', reading: 'きょうはなにをたべますか。', zh: '今天吃什么？' }
    ],
    note: '日常场景'
  }
  const json = control.mode === 'malformed' ? '{"examples":broken}' : JSON.stringify(candidates)
  const answer = examples
    ? ['```json\n', json, '\n```']
    : [
        '## 意思\n',
        '这是一个**学习用**的回答。\n\n',
        '| 词 | 意思 |\n| --- | --- |\n| 食べる | 吃 |\n\n',
        'Code: `example()`\n\n',
        '- [x] 读过课文\n- [ ] 复习单词\n\n',
        '[链接](https://example.com)\n<script>window.__unsafeAssistant = true</script>'
      ]
  let events: unknown[] = []
  if (target === 'openai') {
    const tool = examples && !!input.tools
    events = tool
      ? [
          {
            type: 'response.output_item.added',
            item: { type: 'function_call', id: 'candidate', name: 'example_candidates' }
          },
          { type: 'response.function_call_arguments.delta', item_id: 'candidate', delta: json }
        ]
      : answer.map((delta) => ({ type: 'response.output_text.delta', delta }))
    if (control.mode !== 'cut')
      events.push({
        type: 'response.completed',
        response: { usage: { input_tokens: 20, output_tokens: 30 } }
      })
  } else if (target === 'anthropic') {
    events = [
      {
        type: 'message_start',
        message: {
          id: 'msg-test',
          type: 'message',
          role: 'assistant',
          model: input.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 20, output_tokens: 1 }
        }
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: examples
          ? { type: 'tool_use', id: 'tool-test', name: 'example_candidates', input: {} }
          : { type: 'text', text: '' }
      },
      ...(examples
        ? [
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: json }
            }
          ]
        : answer.map((text) => ({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text }
          }))),
      { type: 'content_block_stop', index: 0 }
    ]
    if (control.mode !== 'cut')
      events.push(
        {
          type: 'message_delta',
          delta: { stop_reason: examples ? 'tool_use' : 'end_turn', stop_sequence: null },
          usage: { output_tokens: 30 }
        },
        { type: 'message_stop' }
      )
  } else {
    events = examples
      ? [
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'example_candidates',
                        args: control.mode === 'malformed' ? { examples: [] } : candidates
                      }
                    }
                  ]
                }
              }
            ]
          }
        ]
      : answer.map((text) => ({ candidates: [{ content: { parts: [{ text }] } }] }))
    if (control.mode !== 'cut')
      events.push({
        candidates: [{ finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 30 }
      })
  }
  return streamEvents(target, events, signal, control)
}

function streamEvents(
  target: AiProvider,
  events: readonly unknown[],
  signal: AbortSignal | null | undefined,
  control: FakeChatControl
): Response {
  let index = 0
  let cancelled = false
  return new Response(
    new ReadableStream({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, control.delayMs))
        if (cancelled) return
        if (signal?.aborted || index >= events.length) {
          controller.close()
          return
        }
        const event = events[index++] as { type?: string }
        controller.enqueue(
          new TextEncoder().encode(
            `${target === 'anthropic' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`
          )
        )
        if (index >= events.length) controller.close()
      },
      cancel() {
        cancelled = true
      }
    }),
    { headers: { 'content-type': 'text/event-stream' } }
  )
}

// Complete provider protocol packets, including opaque continuation state. Only
// tests import this fixture; it never makes a network request.
export function fakeToolResponse(
  target: AiProvider,
  input: Record<string, any>,
  step: FakeToolStep
): Response {
  let events: Record<string, unknown>[] = []
  if (target === 'openai') {
    // The ChatGPT plan route answers in the same form (0119).
    const output: unknown[] =
      'calls' in step
        ? [
            {
              type: 'reasoning',
              id: 'reason-test',
              summary: [],
              encrypted_content: 'opaque-reasoning'
            },
            ...step.calls.map((call, i) => ({
              type: 'function_call',
              id: `fc-${i}`,
              call_id: `call-${i}`,
              name: call.name,
              arguments: JSON.stringify(call.args)
            }))
          ]
        : [
            {
              type: 'message',
              id: 'answer',
              role: 'assistant',
              content: [{ type: 'output_text', text: step.text, annotations: [] }]
            }
          ]
    events =
      'calls' in step
        ? output.map((item, i) => ({ type: 'response.output_item.done', output_index: i, item }))
        : [{ type: 'response.output_text.delta', delta: step.text }]
    events.push({
      type: 'response.completed',
      response: { output, usage: { input_tokens: 10, output_tokens: 5 } }
    })
  } else if (target === 'anthropic') {
    events.push({
      type: 'message_start',
      message: {
        id: 'msg-tools',
        type: 'message',
        role: 'assistant',
        model: input.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 }
      }
    })
    const blocks =
      'calls' in step
        ? step.calls.map((call, i) => ({
            type: 'tool_use',
            id: `call-${i}`,
            name: call.name,
            input: {}
          }))
        : [{ type: 'text', text: '' }]
    blocks.forEach((block, index) => {
      events.push(
        { type: 'content_block_start', index, content_block: block },
        {
          type: 'content_block_delta',
          index,
          delta:
            'calls' in step
              ? { type: 'input_json_delta', partial_json: JSON.stringify(step.calls[index].args) }
              : { type: 'text_delta', text: step.text }
        },
        { type: 'content_block_stop', index }
      )
    })
    events.push(
      {
        type: 'message_delta',
        delta: { stop_reason: 'calls' in step ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 5 }
      },
      { type: 'message_stop' }
    )
  } else {
    events = [
      {
        candidates: [
          {
            content: {
              parts:
                'calls' in step
                  ? step.calls.map((call, i) => ({
                      functionCall: { id: `call-${i}`, name: call.name, args: call.args },
                      thoughtSignature: 'opaque-signature'
                    }))
                  : [{ text: step.text }]
            },
            finishReason: 'STOP'
          }
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }
      }
    ]
  }
  return new Response(
    events
      .map(
        (event) =>
          `${target === 'anthropic' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`
      )
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } }
  )
}
