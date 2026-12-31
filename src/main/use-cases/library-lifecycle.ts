// The executor owns the connection/physical lease. Only a real exit receipt
// permits final resource release; rejected waits keep the close pending.
export interface LibraryExecutorExit {
  readonly libraryId: string
  readonly executorId: string
  readonly receiptId: string
}
export interface OwnedLibraryExecutor {
  readonly libraryId: string
  readonly executorId: string
  sealAdmission(): Promise<void>
  requestStop(): Promise<void>
  waitForExit(): Promise<LibraryExecutorExit>
  releaseAfterExit(receipt: LibraryExecutorExit): Promise<void>
}
export type LibraryClosePhase =
  'ready' | 'sealing' | 'stopping' | 'waiting_for_exit' | 'releasing' | 'closed'
export type LibraryCloseResult =
  | { readonly kind: 'closed'; readonly receipt: LibraryExecutorExit }
  | {
      readonly kind: 'unresolved'
      readonly phase: LibraryClosePhase
      readonly reason: 'close_failed' | 'exit_receipt_mismatch'
    }

export function createLibraryLifecycle(executor: OwnedLibraryExecutor) {
  let phase: LibraryClosePhase = 'ready',
    sealed = false,
    stopped = false
  let receipt: LibraryExecutorExit | undefined, closed: LibraryCloseResult | undefined
  let inFlight: Promise<LibraryCloseResult> | undefined
  async function run(): Promise<LibraryCloseResult> {
    try {
      if (!sealed) {
        phase = 'sealing'
        await executor.sealAdmission()
        sealed = true
      }
      if (!stopped) {
        phase = 'stopping'
        await executor.requestStop()
        stopped = true
      }
      if (!receipt) {
        phase = 'waiting_for_exit'
        const observed = await executor.waitForExit()
        if (
          observed.libraryId !== executor.libraryId ||
          observed.executorId !== executor.executorId ||
          typeof observed.receiptId !== 'string' ||
          !observed.receiptId
        )
          return { kind: 'unresolved', phase, reason: 'exit_receipt_mismatch' }
        receipt = Object.freeze({ ...observed })
      }
      phase = 'releasing'
      await executor.releaseAfterExit(receipt)
      phase = 'closed'
      closed = Object.freeze({ kind: 'closed', receipt })
      return closed
    } catch {
      return { kind: 'unresolved', phase, reason: 'close_failed' }
    }
  }
  function close(): Promise<LibraryCloseResult> {
    if (closed) return Promise.resolve(closed)
    if (inFlight) return inFlight
    inFlight = Promise.resolve()
      .then(run)
      .finally(() => {
        inFlight = undefined
      })
    return inFlight
  }
  return {
    close,
    state: () =>
      Object.freeze({ phase, admissionSealed: sealed, exitConfirmed: receipt !== undefined })
  }
}
