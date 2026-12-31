import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bindRequest,
  compareRequest,
  encodeRequestValue,
  prepareRequest,
  RequestEncodingError
} from '../src/main/modules/operations'

const budget = { maxDepth: 32, maxCodeUnits: 32_768 }
const request = {
  contractVersion: 1,
  libraryId: 'library-a',
  requestId: 'request-a',
  useCase: 'probe.save',
  useCaseVersion: 1,
  input: { text: ' 桜\n', items: ['a', 'b'] }
}
const bind = (input: unknown) => bindRequest('host-principal', input, budget)

test('request comparison ignores object key insertion order but preserves all content semantics', () => {
  const original = bind(request)
  const reordered = bind({
    input: { items: ['a', 'b'], text: ' 桜\n' },
    useCaseVersion: 1,
    useCase: 'probe.save',
    requestId: 'request-a',
    libraryId: 'library-a',
    contractVersion: 1
  })
  assert.equal(compareRequest(original, reordered), 'same_request')
  for (const input of [
    { text: '桜', items: ['a', 'b'] },
    { text: ' 桜\n', items: ['b', 'a'] },
    { text: ' 桜\n', items: ['a', 'b'], target: null },
    { text: ' 桜\n', items: ['a', 'b'], target: '' },
    { text: ' 桜\n', items: ['a', 'b'], target: [] }
  ])
    assert.equal(compareRequest(original, bind({ ...request, input })), 'request_conflict')
  assert.notEqual(encodeRequestValue('é', budget), encodeRequestValue('e\u0301', budget))
})

test('host principal, library, use case and request identity isolate lookup; version changes conflict', () => {
  const original = bind(request)
  for (const delta of [{ libraryId: 'b' }, { useCase: 'other' }, { requestId: 'b' }])
    assert.equal(compareRequest(original, bind({ ...request, ...delta })), 'different_request')
  assert.equal(
    compareRequest(original, bindRequest('other-principal', request, budget)),
    'different_request'
  )
  assert.equal(
    compareRequest(original, bind({ ...request, useCaseVersion: 2 })),
    'request_conflict'
  )
  assert.throws(() => bind({ ...request, principalId: 'spoofed' }), RequestEncodingError)
  assert.throws(() => bind({ ...request, contractVersion: 2 }), /unsupported_contract/)
  assert.throws(() => bind({ ...request, requestId: '' }), /invalid_request/)
})

test('retry compares retained intent before using changed defaults and keeps prepared input immutable', () => {
  const original = bind(request)
  const mutable = { language: 'ja', configRevision: 'c1' }
  const prepared = prepareRequest(original, mutable, budget)
  mutable.language = 'en'
  const input = JSON.parse(JSON.stringify(request))
  const captured = bind(input)
  input.input.items.push('later')
  assert.equal(JSON.parse(prepared.effectiveInput).language, 'ja')
  assert.equal(JSON.parse(captured.intent).input.items.length, 2)
  const retry = bind(JSON.parse(original.intent))
  assert.equal(compareRequest(prepared, retry), 'same_request')
  assert.equal(Object.isFrozen(prepared), true)
})

test('JSON encoding refuses lossy values, cycles, getters and unsupported prototypes', () => {
  const cyclic: { self?: unknown } = {}
  cyclic.self = cyclic
  let getterCalled = false
  const accessor = {
    get text() {
      getterCalled = true
      return 'hidden'
    }
  }
  for (const value of [
    undefined,
    NaN,
    Infinity,
    -0,
    1n,
    () => 1,
    Symbol('x'),
    [undefined],
    { a: undefined },
    new Date(),
    cyclic,
    accessor,
    new Array(2),
    { [Symbol('x')]: 1 },
    Object.defineProperty({}, 'hidden', { value: 1 })
  ])
    assert.throws(() => encodeRequestValue(value, budget), /invalid_request/)
  assert.equal(getterCalled, false)
  assert.equal(
    encodeRequestValue(JSON.parse('{"__proto__":{"x":1}}'), budget),
    '{"__proto__":{"x":1}}'
  )
})

test('encoding bounds are explicit and enforced; shared object references are legal JSON', () => {
  assert.throws(
    () => encodeRequestValue({ a: { b: 1 } }, { maxDepth: 1, maxCodeUnits: 100 }),
    /encoding_limit/
  )
  assert.throws(
    () => encodeRequestValue('long', { maxDepth: 1, maxCodeUnits: 3 }),
    /encoding_limit/
  )
  assert.throws(() => encodeRequestValue(null, { maxDepth: 0, maxCodeUnits: 3 }), /encoding_limit/)
  const item = { value: '桜' }
  assert.equal(encodeRequestValue([item, item], budget), '[{"value":"桜"},{"value":"桜"}]')
  assert.equal(encodeRequestValue({ b: null, a: [] }, budget), '{"a":[],"b":null}')
})
