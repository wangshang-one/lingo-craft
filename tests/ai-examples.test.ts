import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chatRequest,
  createChatStream,
  readExamples,
  readExamplesJson
} from '../src/main/modules/ai'

const group = {
  examples: [{ ja: 'パンを食べます。', reading: 'ぱんをたべます。', zh: '吃面包。' }],
  note: '礼貌表达'
}
test('example candidates and JSON fallback are strictly validated', () => {
  assert.deepEqual(readExamples(group), group)
  assert.deepEqual(readExamplesJson('```json\n' + JSON.stringify(group) + '\n```'), group)
  for (const value of [
    null,
    {},
    { ...group, execute: 'write' },
    { examples: [] },
    { examples: [{ ja: 'a', reading: '', zh: 'b' }] },
    { examples: [{ ...group.examples[0], extra: 'x' }] },
    { ...group, examples: Array(21).fill(group.examples[0]) }
  ])
    assert.equal(readExamples(value), null)
  for (const value of [
    'text\n```json\n' + JSON.stringify(group) + '\n```',
    '```json\n{broken}\n```',
    JSON.stringify(group) + JSON.stringify(group)
  ])
    assert.equal(readExamplesJson(value), null)
})
test('every route constructs required/optional candidate tools, the ChatGPT plan too (0119)', () => {
  for (const target of ['openai', 'gemini', 'chatgpt'] as const) {
    const wire = chatRequest(target, 'fake', {
      model: 'test',
      instructions: 'test',
      turns: [{ role: 'user', content: 'examples' }],
      effort: null,
      examples: 'required'
    })
    const body = JSON.parse(wire.body!)
    if (target !== 'gemini') {
      assert.equal(body.tools[0].name, 'example_candidates')
      assert.equal(body.tools[0].strict, true)
      assert.equal(body.tool_choice.name, 'example_candidates')
      // The plan route takes no output limit (its preview limitations).
      assert.equal(body.max_output_tokens, target === 'chatgpt' ? undefined : 4096)
    } else {
      assert.equal(body.tools[0].functionDeclarations[0].name, 'example_candidates')
      assert.equal(body.toolConfig.functionCallingConfig.mode, 'ANY')
    }
  }
})
test('candidate tool arguments are assembled completely before delivery, with invalid output retained', () => {
  const json = JSON.stringify(group)
  for (const target of ['openai', 'anthropic', 'gemini'] as const) {
    const parser = createChatStream(target, () => undefined)
    if (target === 'openai') {
      parser.event({
        type: 'response.output_item.added',
        item: { type: 'function_call', id: 'f1', name: 'example_candidates' }
      })
      parser.event({
        type: 'response.function_call_arguments.delta',
        item_id: 'f1',
        delta: json.slice(0, 10)
      })
      assert.equal(parser.finish().ok, false)
      parser.event({
        type: 'response.function_call_arguments.delta',
        item_id: 'f1',
        delta: json.slice(10)
      })
      parser.event({ type: 'response.completed', response: {} })
    } else if (target === 'anthropic') {
      parser.event({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', name: 'example_candidates' }
      })
      parser.event({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: json }
      })
      parser.event({ type: 'message_delta', delta: { stop_reason: 'tool_use' } })
      parser.event({ type: 'message_stop' })
    } else {
      parser.event({
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'example_candidates', args: group } }] },
            finishReason: 'STOP'
          }
        ]
      })
    }
    const result = parser.finish()
    assert.ok(result.ok)
    assert.deepEqual(result.examples, group)
  }
  const invalid = createChatStream('openai', () => undefined)
  invalid.event({
    type: 'response.output_item.done',
    item: {
      type: 'function_call',
      id: 'f1',
      name: 'example_candidates',
      arguments: '{"examples":[]}'
    }
  })
  invalid.event({ type: 'response.completed', response: {} })
  const result = invalid.finish()
  assert.ok(result.ok)
  assert.equal(result.examplesFailed, true)
  assert.equal(result.rawTool, '{"examples":[]}')
})
