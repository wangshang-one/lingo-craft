// Long-task records (0075 rule 8). A task is accepted with fixed input, runs
// outside database transactions, and records its stage and checkpoint as short
// commands. After a restart, tasks still marked running are offered for resumption;
// whether a kind may resume on its own is decided by the caller (redo-safe work
// such as download, check and conversion may; paid or external effects may not).

export type TaskState = 'running' | 'succeeded' | 'failed'

export interface TaskRecord {
  readonly id: string
  readonly kind: string
  readonly input: unknown
  readonly state: TaskState
  readonly stage: string
  readonly checkpoint: unknown
  readonly result: unknown
  readonly error: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface TaskTransaction {
  findRunning(kind: string): TaskRecord | null
  find(id: string): TaskRecord | null
  insert(task: TaskRecord): void
  update(
    id: string,
    changes: {
      state?: TaskState
      stage?: string
      checkpoint?: unknown
      result?: unknown
      error?: string | null
      updatedAt: string
    }
  ): void
  listRunning(): readonly TaskRecord[]
}

export interface TaskStore {
  transaction<T>(work: (tx: TaskTransaction) => T): T
}

const KIND = /^[a-z][a-z0-9.-]{0,63}$/
const STAGE = /^[a-z][a-z0-9-]{0,31}$/
const ERROR = /^[a-z][a-z0-9_]{0,63}$/
const MAX_JSON = 16 * 1024

function boundedJson(value: unknown): boolean {
  try {
    const text = JSON.stringify(value ?? null)
    return text.length <= MAX_JSON
  } catch {
    return false
  }
}

export function createTaskOperations(deps: {
  readonly store: TaskStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  // Starts a task, or returns the one of the same kind that is already running
  // (one at a time per kind).
  function begin(
    kind: unknown,
    input: unknown,
    stage: unknown
  ): { kind: 'started' | 'existing'; task: TaskRecord } | { kind: 'rejected'; reason: string } {
    if (typeof kind !== 'string' || !KIND.test(kind)) return { kind: 'rejected', reason: 'kind' }
    if (typeof stage !== 'string' || !STAGE.test(stage))
      return { kind: 'rejected', reason: 'stage' }
    if (!boundedJson(input)) return { kind: 'rejected', reason: 'input' }
    return deps.store.transaction((tx) => {
      const running = tx.findRunning(kind)
      if (running) return { kind: 'existing', task: running }
      const at = deps.now().toISOString()
      const task: TaskRecord = {
        id: deps.newId(),
        kind,
        input: input ?? null,
        state: 'running',
        stage,
        checkpoint: null,
        result: null,
        error: null,
        createdAt: at,
        updatedAt: at
      }
      tx.insert(task)
      return { kind: 'started', task }
    })
  }

  // Records progress of a running task: its stage and what is already done.
  function advance(
    id: unknown,
    stage: unknown,
    checkpoint: unknown
  ): { kind: 'updated' } | { kind: 'rejected'; reason: string } {
    if (typeof id !== 'string' || !id) return { kind: 'rejected', reason: 'id' }
    if (typeof stage !== 'string' || !STAGE.test(stage))
      return { kind: 'rejected', reason: 'stage' }
    if (!boundedJson(checkpoint)) return { kind: 'rejected', reason: 'checkpoint' }
    return deps.store.transaction((tx) => {
      const task = tx.find(id)
      if (!task || task.state !== 'running') return { kind: 'rejected', reason: 'not_running' }
      tx.update(id, { stage, checkpoint: checkpoint ?? null, updatedAt: deps.now().toISOString() })
      return { kind: 'updated' }
    })
  }

  function finish(
    id: unknown,
    outcome: unknown,
    detail: unknown
  ): { kind: 'finished' } | { kind: 'rejected'; reason: string } {
    if (typeof id !== 'string' || !id) return { kind: 'rejected', reason: 'id' }
    if (outcome !== 'succeeded' && outcome !== 'failed')
      return { kind: 'rejected', reason: 'outcome' }
    if (outcome === 'failed' && (typeof detail !== 'string' || !ERROR.test(detail)))
      return { kind: 'rejected', reason: 'error' }
    if (outcome === 'succeeded' && !boundedJson(detail))
      return { kind: 'rejected', reason: 'result' }
    return deps.store.transaction((tx) => {
      const task = tx.find(id)
      if (!task || task.state !== 'running') return { kind: 'rejected', reason: 'not_running' }
      tx.update(id, {
        state: outcome,
        ...(outcome === 'failed' ? { error: detail as string } : { result: detail ?? null }),
        updatedAt: deps.now().toISOString()
      })
      return { kind: 'finished' }
    })
  }

  // Tasks left running by a previous run of the app (or still running now).
  function unfinished(): readonly TaskRecord[] {
    return deps.store.transaction((tx) => tx.listRunning())
  }

  return { begin, advance, finish, unfinished }
}
