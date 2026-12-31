import { app } from 'electron'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { bindRequest, prepareRequest } from '../../src/main/modules/operations'
import type { PreparedRequestBinding } from '../../src/main/modules/operations'

const target = process.env.LINGO_CRAFT_REQUEST_TEST_DATA
if (!target) throw new Error('Request probe requires isolated data')
app.setPath('userData', target)
app.setPath('sessionData', target)
app.disableHardwareAcceleration()

app
  .whenReady()
  .then(async () => {
    const file = path.join(target, 'candidate.sqlite')
    const db = new DatabaseSync(file)
    db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE requests(key TEXT PRIMARY KEY, intent TEXT NOT NULL, effective TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('accepted','committed','not_committed')));
    CREATE TABLE receipts(key TEXT PRIMARY KEY REFERENCES requests(key), body TEXT NOT NULL);
    CREATE TABLE effects(key TEXT PRIMARY KEY REFERENCES requests(key), input TEXT NOT NULL);
    CREATE TABLE outbox(key TEXT PRIMARY KEY REFERENCES requests(key), body TEXT NOT NULL);
    CREATE TABLE metadata(cursor INTEGER NOT NULL); INSERT INTO metadata VALUES(0);`)
    db.close()
    const budget = { maxDepth: 32, maxCodeUnits: 32_768 }
    function binding(
      id: string,
      input: unknown = { text: 'synthetic data' },
      principal = 'host-a'
    ) {
      return prepareRequest(
        bindRequest(
          principal,
          {
            contractVersion: 1,
            libraryId: 'probe-library',
            requestId: id,
            useCase: 'probe.counter',
            useCaseVersion: 1,
            input
          },
          budget
        ),
        { input, language: 'ja' },
        budget
      )
    }
    async function run(
      binding: PreparedRequestBinding,
      mode = 'submit',
      gate?: SharedArrayBuffer
    ): Promise<any> {
      return new Promise((resolve, reject) => {
        const worker = new Worker(path.join(target!, 'requests-worker.cjs'), {
          workerData: { file, binding, mode, gate }
        })
        let result: unknown
        const timer = setTimeout(() => {
          void worker.terminate()
          reject(new Error('Request worker timed out'))
        }, 12_000)
        worker.on('message', (value) => {
          result = value
        })
        worker.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        worker.once('exit', (code) => {
          clearTimeout(timer)
          if (code) reject(new Error(`Request worker exited ${code}`))
          else resolve(result ?? { kind: 'unresolved', reason: 'transport_lost' })
        })
      })
    }
    function snapshot() {
      const reader = new DatabaseSync(file, { readOnly: true })
      try {
        return Object.fromEntries(
          ['requests', 'receipts', 'effects', 'outbox']
            .map((table) => [table, reader.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n])
            .concat([['cursor', reader.prepare('SELECT cursor AS n FROM metadata').get()!.n]])
        )
      } finally {
        reader.close()
      }
    }
    const checks: string[] = []
    // Use the same barrier for two independent native connections.
    // There is no in-memory dedupe.
    const gate = new SharedArrayBuffer(8)
    const parallel = binding('contended')
    const before = snapshot()
    const results = await Promise.all([
      run(parallel, 'submit', gate),
      run(parallel, 'submit', gate)
    ])
    assert.equal(results[0].kind, 'committed')
    assert.deepEqual(results[0], results[1])
    const after = snapshot()
    for (const key of ['requests', 'receipts', 'effects', 'outbox', 'cursor'])
      assert.equal(Number(after[key]) - Number(before[key]), 1)
    checks.push('two-workers-one-native-commit-receipt-outbox-cursor')
    assert.equal((await run(binding('contended', { text: 'changed' }))).kind, 'rejected')
    assert.deepEqual(await run(parallel, 'query'), results[0])
    checks.push('changed-payload-rejection-does-not-overwrite-original-receipt')
    const other = await run(binding('contended', { text: 'other principal' }, 'host-b'))
    assert.equal(other.kind, 'committed')
    checks.push('host-principals-isolate-same-external-request-id')
    const lost = binding('lost-response')
    assert.equal((await run(lost, 'drop-response')).kind, 'unresolved')
    assert.equal((await run(lost, 'query')).kind, 'committed')
    const saved = snapshot()
    assert.equal((await run(lost)).kind, 'committed')
    assert.deepEqual(snapshot(), saved)
    checks.push('lost-response-reopen-and-redelivery-return-original-commit')
    const failed = binding('rollback')
    const prior = snapshot()
    assert.equal((await run(failed, 'rollback')).kind, 'not_committed')
    assert.equal((await run(failed)).kind, 'not_committed')
    const rolled = snapshot()
    for (const key of ['effects', 'outbox', 'cursor']) assert.equal(rolled[key], prior[key])
    checks.push('business-rollback-and-durable-failure-exclude-later-success')
    const competing = binding('success-failure-race')
    const competingGate = new SharedArrayBuffer(8)
    const raced = await Promise.all([
      run(competing, 'rollback', competingGate),
      run(competing, 'submit', competingGate)
    ])
    assert.deepEqual(raced[0], raced[1])
    assert.ok(['committed', 'not_committed'].includes(raced[0].kind))
    checks.push('success-and-failure-race-delivers-one-exclusive-terminal')
    const uncertain = binding('terminal-failure')
    assert.equal((await run(uncertain, 'terminal-failure')).kind, 'unresolved')
    assert.equal((await run(uncertain, 'query')).kind, 'accepted')
    checks.push('terminal-persistence-failure-remains-unresolved-with-retained-request')
    const accepted = binding('defaults', { omittedLanguage: true })
    assert.equal((await run(accepted, 'accept')).kind, 'accepted')
    const changedDefaults = { ...accepted, effectiveInput: '{"language":"en"}' }
    const actual = await run(changedDefaults)
    assert.equal(actual.effectiveInput, accepted.effectiveInput)
    checks.push('retry-uses-first-durable-effective-input-instead-of-new-defaults')
    assert.equal((await run(binding('never-seen'), 'query')).kind, 'unresolved')
    checks.push('not-found-is-not-authoritative-not-committed')
    await writeFile(
      path.join(target, 'checks.json'),
      JSON.stringify(
        {
          passed: true,
          versions: process.versions,
          checks,
          snapshot: snapshot(),
          limits:
            'Synthetic counter schema; candidate node:sqlite adapter. No product library, native crash/ownership qualification or schema selection.'
        },
        null,
        2
      )
    )
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
