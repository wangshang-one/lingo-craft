import { DatabaseSync } from 'node:sqlite'
import { workerData } from 'node:worker_threads'
import { CHAT_LIMITS } from '../src/shared/contracts/chats'
import type { StoreSetting } from './assistant-files-store'

// The thread of the stored conversations, the real one, with small limits for the files, a clock of
// its own (each look at it is one millisecond later, and days can pass), and without the waiting for
// the disk, which no test here looks at. The setting stands beside what the service gives.

const { limits, days } = (workerData as { setting: StoreSetting }).setting
Object.assign(CHAT_LIMITS, limits)

const passed = new Int32Array(days)
let at = Date.UTC(2026, 11, 1)
Date.now = () => at++ + Atomics.load(passed, 0) * 24 * 60 * 60 * 1000

const exec = DatabaseSync.prototype.exec
DatabaseSync.prototype.exec = function (sql: string) {
  return exec.call(this, sql.replace('synchronous = NORMAL', 'synchronous = OFF'))
}

void import('../src/main/chats/chat-worker')
