import type { LookAnswer } from '../../shared/contracts/updates'

// Why a look has found nothing to use. Any other error of a look comes from the disk.
export class Failure extends Error {
  constructor(
    readonly reason: Extract<LookAnswer, { kind: 'failed' }>['reason'],
    cause?: unknown
  ) {
    super('The look for an update has failed: ' + reason, { cause })
  }
}
