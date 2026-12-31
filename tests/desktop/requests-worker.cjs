// Candidate persistence probe only. These counter tables are NOT a Note schema.
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const { file, binding, mode, gate } = workerData
const db = new DatabaseSync(file)
db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
if (gate) {
  const barrier = new Int32Array(gate)
  if (Atomics.add(barrier, 0, 1) === 1) {
    Atomics.store(barrier, 1, 1)
    Atomics.notify(barrier, 1)
  }
  if (Atomics.wait(barrier, 1, 0, 5000) === 'timed-out') throw new Error('Probe barrier timed out')
}
let result
try {
  db.exec('BEGIN IMMEDIATE')
  let stored = db.prepare('SELECT * FROM requests WHERE key=?').get(binding.key)
  if (mode === 'query') {
    result = !stored
      ? { kind: 'unresolved', reason: 'not_found' }
      : stored.intent !== binding.intent
        ? { kind: 'rejected', reason: 'request_conflict' }
        : stored.state === 'accepted'
          ? { kind: 'accepted' }
          : JSON.parse(db.prepare('SELECT body FROM receipts WHERE key=?').get(binding.key).body)
    db.exec('COMMIT')
  } else if (stored && stored.intent !== binding.intent) {
    result = { kind: 'rejected', reason: 'request_conflict' }
    db.exec('COMMIT')
  } else {
    if (!stored) {
      db.prepare('INSERT INTO requests VALUES (?, ?, ?, ?)').run(
        binding.key,
        binding.intent,
        binding.effectiveInput,
        'accepted'
      )
    }
    // Durable acceptance precedes any synthetic business effect.
    db.exec('COMMIT')
    if (mode === 'accept') result = { kind: 'accepted' }
    else {
      db.exec('BEGIN IMMEDIATE')
      stored = db.prepare('SELECT * FROM requests WHERE key=?').get(binding.key)
      if (stored.state !== 'accepted') {
        result = JSON.parse(
          db.prepare('SELECT body FROM receipts WHERE key=?').get(binding.key).body
        )
      } else {
        // Retain request exclusion across business rollback and terminal recording.
        db.exec('SAVEPOINT business')
        db.prepare('INSERT INTO effects VALUES (?, ?)').run(binding.key, stored.effective)
        db.prepare('INSERT INTO outbox VALUES (?, ?)').run(binding.key, stored.effective)
        db.exec('UPDATE metadata SET cursor=cursor+1')
        if (mode === 'rollback' || mode === 'terminal-failure') {
          db.exec('ROLLBACK TO business; RELEASE business')
          if (mode === 'terminal-failure') throw new Error('Injected terminal persistence failure')
          result = { kind: 'not_committed', reason: 'domain_validation_failed' }
        } else {
          db.exec('RELEASE business')
          result = {
            kind: 'committed',
            cursor: db.prepare('SELECT cursor FROM metadata').get().cursor,
            effectiveInput: stored.effective
          }
        }
        db.prepare('INSERT INTO receipts VALUES (?, ?)').run(binding.key, JSON.stringify(result))
        db.prepare('UPDATE requests SET state=? WHERE key=?').run(result.kind, binding.key)
      }
      db.exec('COMMIT')
    }
  }
} catch (error) {
  try {
    db.exec('ROLLBACK')
  } catch {}
  result = { kind: 'unresolved', reason: error.message }
} finally {
  db.close()
}
// Simulate a lost delivery after the actual native COMMIT and connection close.
if (mode !== 'drop-response') parentPort.postMessage(result)
