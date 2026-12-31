// Transport shape only. Each use case must additionally validate its own input.
export type JsonValue =
  null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }

export interface OperationRequest {
  readonly contractVersion: 1
  readonly libraryId: string
  readonly requestId: string
  readonly useCase: string
  readonly useCaseVersion: number
  readonly input: JsonValue
}
