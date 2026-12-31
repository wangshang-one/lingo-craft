import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { TaskRecord, TaskState, TaskStore, TaskTransaction } from '../use-cases/tasks'
import type { DatabaseEngine } from './connection'

const parse = (text: unknown): unknown => {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function toTask(row: Record<string, unknown> | undefined): TaskRecord | null {
  if (!row) return null
  return {
    id: String(row.id),
    kind: String(row.kind),
    input: parse(row.input_json),
    state: String(row.state) as TaskState,
    stage: String(row.stage),
    checkpoint: parse(row.checkpoint_json),
    result: parse(row.result_json),
    error: row.error === null ? null : String(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

// The tasks table (format 6): local to this computer, never synced.
export function createTaskStore(engine: DatabaseEngine): TaskStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const get = (text: string, ...params: SQLInputValue[]) => sql(db, text).get(...params)
        const run = (text: string, ...params: SQLInputValue[]) => sql(db, text).run(...params)
        const tx: TaskTransaction = {
          findRunning: (kind) =>
            toTask(get("SELECT * FROM tasks WHERE kind = ? AND state = 'running' LIMIT 1", kind)),
          find: (id) => toTask(get('SELECT * FROM tasks WHERE id = ?', id)),
          insert(task) {
            run(
              `INSERT INTO tasks (id, kind, input_json, state, stage, checkpoint_json, result_json,
               error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
              task.id,
              task.kind,
              JSON.stringify(task.input ?? null),
              task.state,
              task.stage,
              task.createdAt,
              task.updatedAt
            )
          },
          update(id, changes) {
            const columns: [string, SQLInputValue][] = [['updated_at', changes.updatedAt]]
            if (changes.state !== undefined) columns.push(['state', changes.state])
            if (changes.stage !== undefined) columns.push(['stage', changes.stage])
            if (changes.checkpoint !== undefined)
              columns.push(['checkpoint_json', JSON.stringify(changes.checkpoint)])
            if (changes.result !== undefined)
              columns.push(['result_json', JSON.stringify(changes.result)])
            if (changes.error !== undefined) columns.push(['error', changes.error])
            run(
              `UPDATE tasks SET ${columns.map(([name]) => `${name} = ?`).join(', ')} WHERE id = ?`,
              ...columns.map(([, value]) => value),
              id
            )
          },
          listRunning: () =>
            sql(db, "SELECT * FROM tasks WHERE state = 'running' ORDER BY created_at LIMIT 100")
              .all()
              .map((row) => toTask(row)!)
        }
        return work(tx)
      })
    }
  }
}
