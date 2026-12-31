import type { OperationRequest } from '../../../shared/contracts/operations'

export interface EncodingBudget {
  readonly maxDepth: number
  readonly maxCodeUnits: number
}

// These strings are comparison material, not authorization or execution tokens.
export interface RequestBinding {
  readonly encodingVersion: 1
  readonly key: string
  readonly intent: string
}

export interface PreparedRequestBinding extends RequestBinding {
  readonly effectiveInput: string
}

export class RequestEncodingError extends Error {
  constructor(readonly code: 'invalid_request' | 'unsupported_contract' | 'encoding_limit') {
    super(code)
  }
}

// Application-owned JSON encoding v1: sorted object keys, unchanged array/string
// content. Reject values JSON.stringify would silently drop or reinterpret.
export function encodeRequestValue(value: unknown, budget: EncodingBudget): string {
  if (
    !Number.isSafeInteger(budget.maxDepth) ||
    budget.maxDepth < 1 ||
    !Number.isSafeInteger(budget.maxCodeUnits) ||
    budget.maxCodeUnits < 1
  )
    throw new RequestEncodingError('encoding_limit')
  let size = 0
  const parts: string[] = []
  const ancestors = new Set<object>()
  const append = (part: string): void => {
    size += part.length
    if (size > budget.maxCodeUnits) throw new RequestEncodingError('encoding_limit')
    parts.push(part)
  }
  const string = (text: string): void => {
    if (text.length > budget.maxCodeUnits) throw new RequestEncodingError('encoding_limit')
    append(JSON.stringify(text))
  }
  function visit(item: unknown, depth: number): void {
    if (depth > budget.maxDepth) throw new RequestEncodingError('encoding_limit')
    if (item === null) return append('null')
    if (typeof item === 'string') return string(item)
    if (typeof item === 'boolean') return append(String(item))
    if (typeof item === 'number' && Number.isFinite(item) && !Object.is(item, -0))
      return append(JSON.stringify(item))
    if (typeof item !== 'object' || !item || ancestors.has(item))
      throw new RequestEncodingError('invalid_request')
    const array = Array.isArray(item)
    if (
      !array &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      throw new RequestEncodingError('invalid_request')
    const keys = Reflect.ownKeys(item)
    if (keys.some((key) => typeof key !== 'string'))
      throw new RequestEncodingError('invalid_request')
    const names = keys as string[]
    if (
      array &&
      (names.length !== item.length + 1 ||
        names.some((key) => key !== 'length' && !/^(0|[1-9]\d*)$/.test(key)))
    )
      throw new RequestEncodingError('invalid_request')
    const fields = array ? Array.from({ length: item.length }, (_, i) => String(i)) : names.sort()
    ancestors.add(item)
    append(array ? '[' : '{')
    for (let i = 0; i < fields.length; i++) {
      const key = fields[i]
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
        throw new RequestEncodingError('invalid_request')
      if (i) append(',')
      if (!array) {
        string(key)
        append(':')
      }
      visit(descriptor.value, depth + 1)
    }
    append(array ? ']' : '}')
    ancestors.delete(item)
  }
  visit(value, 0)
  return parts.join('')
}

// principalId is supplied by a trusted host, never read from model/UI fields.
export function bindRequest(
  principalId: string,
  value: unknown,
  budget: EncodingBudget
): RequestBinding {
  const intent = encodeRequestValue(value, budget)
  const request = JSON.parse(intent) as OperationRequest
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    Object.keys(request).sort().join(',') !==
      'contractVersion,input,libraryId,requestId,useCase,useCaseVersion'
  )
    throw new RequestEncodingError('invalid_request')
  if (request.contractVersion !== 1) throw new RequestEncodingError('unsupported_contract')
  if (
    ![principalId, request.libraryId, request.requestId, request.useCase].every(
      (v) => typeof v === 'string' && v.length > 0
    ) ||
    !Number.isSafeInteger(request.useCaseVersion) ||
    request.useCaseVersion < 1
  )
    throw new RequestEncodingError('invalid_request')
  // The command version belongs to the intent: changing it must conflict under
  // the same request key, rather than silently allowing a second execution.
  const key = requestKey(principalId, request.libraryId, request.useCase, request.requestId, budget)
  return Object.freeze({ encodingVersion: 1, key, intent })
}

// The key a request's receipt is stored under. A11: also used to look a receipt
// up by its fixed identity alone, without the original payload.
export function requestKey(
  principalId: string,
  libraryId: string,
  useCase: string,
  requestId: string,
  budget: EncodingBudget
): string {
  return encodeRequestValue([principalId, libraryId, useCase, requestId], budget)
}

export function prepareRequest(
  binding: RequestBinding,
  effectiveInput: unknown,
  budget: EncodingBudget
): PreparedRequestBinding {
  return Object.freeze({ ...binding, effectiveInput: encodeRequestValue(effectiveInput, budget) })
}

// Call before resolving defaults again. A match only permits authorized lookup;
// persistent ownership/transactions still decide whether execution is possible.
export function compareRequest(
  stored: RequestBinding,
  incoming: RequestBinding
): 'different_request' | 'request_conflict' | 'same_request' {
  if (stored.encodingVersion !== 1 || incoming.encodingVersion !== 1)
    throw new RequestEncodingError('unsupported_contract')
  if (stored.key !== incoming.key) return 'different_request'
  return stored.intent === incoming.intent ? 'same_request' : 'request_conflict'
}
