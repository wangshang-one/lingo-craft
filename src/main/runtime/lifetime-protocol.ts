// Private runtime transport: never a renderer/MCP command or persistent proof.
export interface ExecutorLifetimeDescriptor {
  readonly version: 1
  readonly libraryId: string
  readonly executorId: string
  readonly pipe: string
  readonly secret: string
  readonly heartbeatMs: number
  readonly timeoutMs: number
  readonly startupMs: number
}
export function validateLifetimeDescriptor(value: ExecutorLifetimeDescriptor): void {
  if (
    !value ||
    value.version !== 1 ||
    ![value.libraryId, value.executorId].every(
      (item) => typeof item === 'string' && item.length > 0 && item.length <= 256
    ) ||
    typeof value.pipe !== 'string' ||
    !/^\\\\\.\\pipe\\lingo-craft-lifetime-[a-f0-9-]{36}$/.test(value.pipe) ||
    typeof value.secret !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.secret) ||
    ![value.heartbeatMs, value.timeoutMs, value.startupMs].every(
      (item) => Number.isSafeInteger(item) && item > 0 && item <= 300_000
    ) ||
    value.heartbeatMs < 10 ||
    value.timeoutMs < value.heartbeatMs * 3 ||
    value.startupMs < value.timeoutMs
  )
    throw new Error('Invalid trusted executor lifetime descriptor')
}
export function lifetimeFrame(descriptor: ExecutorLifetimeDescriptor, sequence: number): string {
  return (
    JSON.stringify([1, descriptor.libraryId, descriptor.executorId, descriptor.secret, sequence]) +
    '\n'
  )
}
export function lifetimeSequence(descriptor: ExecutorLifetimeDescriptor, frame: string): number {
  const value: unknown = JSON.parse(frame)
  if (
    !Array.isArray(value) ||
    value.length !== 5 ||
    value[0] !== 1 ||
    value[1] !== descriptor.libraryId ||
    value[2] !== descriptor.executorId ||
    value[3] !== descriptor.secret ||
    !Number.isSafeInteger(value[4]) ||
    value[4] < 1
  )
    throw new Error('Invalid executor lifetime frame')
  return value[4] as number
}
export function lifetimeFrames(consume: (frame: string) => void): (chunk: string) => void {
  let pending = ''
  return (chunk) => {
    if (pending.length + chunk.length > 4096) throw new Error('Executor lifetime frame limit')
    pending += chunk
    let end: number
    while ((end = pending.indexOf('\n')) >= 0) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 1)
      consume(frame)
    }
  }
}
