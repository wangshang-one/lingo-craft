// The transaction has already rolled back. Preserve all other storage failures.
export function isNewerRecord(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'record_newer'
}

function protect<Args extends unknown[], Result, Refusal>(
  operation: (...args: Args) => Result,
  refusal: Refusal
) {
  return (...args: Args) => {
    try {
      return operation(...args)
    } catch (error) {
      if (!isNewerRecord(error)) throw error
      return refusal
    }
  }
}

export function refuseNewer<Args extends unknown[], Result>(operation: (...args: Args) => Result) {
  return protect(operation, { kind: 'rejected', reason: 'record_newer' } as const)
}

export function failNewer<Args extends unknown[], Result>(operation: (...args: Args) => Result) {
  return protect(operation, { ok: false, code: 'record_newer' } as const)
}
