import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate as turn } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { createDrive, type Probe, type Watch } from '../src/main/drive'
import { look, type Finding } from '../src/main/drive/look'
import type { Clock } from '../src/main/folder-app'
import type { DriveStatus } from '../src/shared/contracts/folder'

const unknown = { state: 'unknown' } as const
const confirmed = { state: 'confirmed', name: 'Fixture Drive' } as const
const watchedPlace = 'volume:1'
const otherPlace = 'volume:2'
const complete = { name: confirmed.name, files: [], place: watchedPlace }
type Result = Finding | 'again' | null

function fixture(t: TestContext, failWatch = false, deferWatch = false, realFiles = true) {
  const root = realFiles
    ? mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-state-'))
    : path.join(os.tmpdir(), 'simulated-drive')
  let stop: (() => void) | undefined
  t.after(() => {
    try {
      stop?.()
    } finally {
      if (realFiles) rmSync(root, { recursive: true, force: true })
    }
  })
  const library = randomUUID()
  const records = 'Lingo Craft/learning/words'
  const computer = randomUUID()
  const file = records + '/2026-12.' + computer + '.jsonl'
  if (realFiles) {
    mkdirSync(path.join(root, records), { recursive: true })
    writeFileSync(path.join(root, file), 'fixture')
    writeFileSync(path.join(root, 'Lingo Craft/vault.json'), JSON.stringify({ layout: 2, library }))
  }
  let now = 0
  const timers = new Map<() => void, number>()
  const clock: Clock = {
    now: () => new Date(now),
    after(ms, run) {
      const timer = () => run()
      timers.set(timer, now + ms)
      return () => {
        timers.delete(timer)
      }
    }
  }
  async function tick(ms: number) {
    const end = now + ms
    for (;;) {
      const next = [...timers].sort(([, a], [, b]) => a - b)[0]
      if (!next || next[1] > end) break
      const [run, due] = next
      now = due
      timers.delete(run)
      run()
      await turn()
    }
    now = end
    await turn()
  }
  const watchers: Parameters<Watch>[1][] = []
  let watchAttempts = 0
  let unwatched = 0
  let nextPlace = watchedPlace
  const watch: Watch = (folder: string, listener: (typeof watchers)[number]) => {
    assert.equal(folder, root)
    watchAttempts++
    if (failWatch) throw new Error('could not watch')
    watchers.push(listener)
    if (!deferWatch) listener.began(nextPlace)
    return () => {
      unwatched++
    }
  }
  const calls: {
    at: number
    only: readonly string[] | undefined
    signal: AbortSignal
    reply(result: Result): Promise<void>
  }[] = []
  const probe: Probe = {
    look(folder: string, id: string, only: readonly string[] | undefined, signal: AbortSignal) {
      assert.deepEqual([folder, id], [root, library])
      assert.ok(watchAttempts > 0, 'watching is attempted first')
      return new Promise((resolve) => {
        calls.push({
          at: now,
          only,
          signal,
          async reply(result) {
            resolve(result)
            await turn()
          }
        })
      })
    }
  }
  const reports: DriveStatus[] = []
  const drive = createDrive({
    probe,
    watch,
    clock,
    told: (status: DriveStatus) => reports.push(status)
  })
  stop = () => drive.stop()
  drive.open(root, library)
  return {
    drive,
    root,
    library,
    records,
    computer,
    file,
    calls,
    reports,
    tick,
    began: () => watchers.at(-1)!.began(nextPlace),
    changed: () => watchers.at(-1)!.changed(),
    lost: () => watchers.at(-1)!.lost(),
    onNextWatch: (place: string) => {
      nextPlace = place
    },
    allowWatch: () => {
      failWatch = false
    },
    refuseWatch: () => {
      failWatch = true
    },
    watchAttempts: () => watchAttempts,
    unwatched: () => unwatched
  }
}

test('8: status keeps its object while standing and gives a new one after reconfirmation', async (t) => {
  const f = fixture(t)
  const initial = f.drive.status()
  assert.equal(initial.state, 'unknown')
  assert.equal(f.drive.status(), initial)
  const pending = { ...complete, files: [f.file] }
  await f.calls[0]!.reply(pending)
  const warned = f.drive.status()
  assert.equal(warned.state, 'unconfirmed')
  await f.tick(2000)
  await f.calls[1]!.reply(pending)
  assert.equal(f.drive.status(), warned, 'an unchanged count keeps the same status object')

  const closing = f.drive.settle()
  await f.calls[2]!.reply(complete)
  assert.deepEqual(await closing, confirmed)
  const first = f.drive.status()
  assert.equal(f.drive.status(), first)
  const again = f.drive.settle()
  await f.calls[3]!.reply(complete)
  assert.deepEqual(await again, confirmed)
  assert.equal(
    f.drive.status(),
    first,
    'an identical answer without a withdrawal keeps the confirmation'
  )

  f.changed()
  const withdrawn = f.drive.status()
  assert.deepEqual(withdrawn, unknown)
  assert.equal(f.drive.status(), withdrawn)
  await f.tick(1000)
  await f.calls[4]!.reply(complete)
  const second = f.drive.status()
  assert.deepEqual(second, first)
  assert.notEqual(second, first)
  assert.equal(f.drive.status(), second)
})

for (const stillWatching of [true, false]) {
  test(
    '10: settle before watching begins ' +
      (stillWatching
        ? 'waits and starts a whole look after began'
        : 'answers unknown immediately on lost'),
    async (t) => {
      const f = fixture(t, false, true)
      let settled: DriveStatus | undefined
      const closing = f.drive.settle().then((status) => {
        settled = status
      })
      await f.tick(5000)
      assert.equal(f.calls.length, 0, 'no look can begin before the watcher acknowledges readiness')
      assert.equal(settled, undefined)
      if (stillWatching) {
        f.began()
        await f.tick(0)
        assert.equal(f.calls.length, 1)
        assert.deepEqual(
          { at: f.calls[0]!.at, only: f.calls[0]!.only },
          { at: 5000, only: undefined }
        )
        assert.equal(settled, undefined, 'began is not itself an answer about the drive')
        await f.calls[0]!.reply(complete)
        assert.deepEqual(settled, confirmed)
      } else {
        f.lost()
        await f.tick(0)
        assert.deepEqual(settled, unknown)
        assert.deepEqual(await f.drive.settle(), unknown)
        assert.equal(f.calls.length, 0)
      }
      await closing
    }
  )
}

test('8: an unacknowledged watch is lost at ten seconds, then retried after ten more', async (t) => {
  const f = fixture(t, false, true)
  let settled: DriveStatus | undefined
  void f.drive.settle().then((status) => {
    settled = status
  })
  await f.tick(9999)
  assert.equal(f.calls.length, 0)
  assert.equal(f.unwatched(), 0)
  assert.equal(settled, undefined)
  await f.tick(1)
  assert.equal(f.unwatched(), 1)
  assert.deepEqual(settled, unknown)
  await f.tick(9999)
  assert.equal(f.watchAttempts(), 1)
  await f.tick(1)
  assert.equal(f.watchAttempts(), 2)
  assert.equal(f.calls.length, 0, 'retrying a watch does not start a look by itself')
  f.began()
  await f.tick(0)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0]!.only, undefined)
  await f.calls[0]!.reply(complete)
  assert.deepEqual(f.drive.status(), confirmed)
})

test('7, 12: an unanswered look times out in ten seconds and a later answer has no effect', async (t) => {
  const f = fixture(t)
  await f.tick(0)
  const first = f.calls[0]!
  await f.tick(9999)
  assert.equal(first.signal.aborted, false)
  await f.tick(1)
  assert.equal(first.signal.aborted, true)
  await first.reply(complete)
  assert.deepEqual(f.drive.status(), unknown)
  assert.ok(!f.reports.some(({ state }) => state === 'confirmed'))
  await f.tick(60_000)
  assert.equal(f.calls.length, 1, 'unknown at rest does not poll')
  const closing = f.drive.settle()
  await f.tick(0)
  assert.equal(f.calls[1]!.only, undefined)
  await f.calls[1]!.reply(null)
  assert.deepEqual(await closing, unknown)
})

test('7, 8: repeated disappearance and a change cannot reset the ten-second budget', async (t) => {
  const f = fixture(t)
  await f.tick(5000)
  await f.calls[0]!.reply('again')
  await f.tick(1000)
  const retry = f.calls[1]!
  assert.equal(retry.only, undefined)
  f.changed()
  await f.tick(1000)
  const active = f.calls.at(-1)!
  await f.tick(3000)
  assert.equal(active.signal.aborted, true)
  await active.reply(complete)
  if (retry !== active) await retry.reply(complete)
  assert.deepEqual(f.drive.status(), unknown)
  assert.ok(!f.reports.some(({ state }) => state === 'confirmed'))
})

for (const action of ['appear', 'append', 'replace'] as const) {
  for (const timing of ['during', 'directly after'] as const) {
    test('8: ' + action + ' ' + timing + ' a look invalidates its confirmation', async (t) => {
      const f = fixture(t)
      await f.tick(0)
      await f.calls[0]!.reply(complete)
      assert.deepEqual(f.drive.status(), confirmed)
      const closing = f.drive.settle()
      await f.tick(0)
      const old = f.calls[1]!
      assert.equal(old.only, undefined)
      if (timing === 'directly after') {
        await old.reply(complete)
        assert.deepEqual(await closing, confirmed)
      }
      const changed = action === 'appear' ? f.records + '/2026-11.' + f.computer + '.jsonl' : f.file
      if (action === 'appear') writeFileSync(path.join(f.root, changed), 'new')
      if (action === 'append') appendFileSync(path.join(f.root, changed), ' appended')
      if (action === 'replace') {
        const temporary = path.join(f.root, 'replacement')
        writeFileSync(temporary, 'replacement')
        renameSync(temporary, path.join(f.root, changed))
      }
      f.changed()
      assert.notEqual(f.drive.status().state, 'confirmed')
      const seen = f.reports.length
      if (timing === 'during') await old.reply(complete)
      await f.tick(999)
      assert.equal(f.calls.length, 2)
      await f.tick(1)
      const next = f.calls[2]!
      assert.equal(next.only, undefined)
      const found = look(
        {
          drive: () => ({ name: complete.name }),
          ask: (file: string) => (file === path.join(f.root, changed) ? 'unconfirmed' : 'confirmed')
        },
        f.root,
        f.library
      )
      assert.ok(found && found !== 'again')
      // This test uses a synthetic watched identity, even though look reads real files.
      await next.reply({ ...found, place: watchedPlace })
      const pending = { state: 'unconfirmed', name: complete.name, files: 1 }
      assert.deepEqual(f.drive.status(), pending)
      if (timing === 'during') assert.deepEqual(await closing, pending)
      assert.ok(f.reports.slice(seen).every(({ state }) => state !== 'confirmed'))
    })
  }
}

for (const stale of [complete, { ...complete, files: ['obsolete', 'count'] }] as const) {
  test(
    '8: stale ' +
      (stale.files.length ? 'count' : 'confirmation') +
      ' arriving after a fresh look is ignored',
    async (t) => {
      const f = fixture(t)
      await f.tick(0)
      const old = f.calls[0]!
      const closing = f.drive.settle()
      await f.tick(0)
      const current = f.calls[1]!
      assert.equal(current.only, undefined)
      await current.reply({ ...complete, files: [f.file] })
      const actual = { state: 'unconfirmed', name: complete.name, files: 1 }
      assert.deepEqual(await closing, actual)
      const seen = f.reports.length
      await old.reply({ ...stale, files: [...stale.files] })
      assert.deepEqual(f.drive.status(), actual)
      assert.equal(f.reports.length, seen)
    }
  )
}

for (const mode of ['lost', 'failed start', 'failed restart'] as const) {
  test('8: ' + mode + ' recovers once with a whole look and stops retrying', async (t) => {
    const f = fixture(t, mode === 'failed start')
    await f.tick(0)
    if (mode !== 'failed start') {
      await f.calls[0]!.reply(complete)
      assert.deepEqual(f.drive.status(), confirmed)
      f.changed()
      await f.tick(1000)
      if (mode === 'failed restart') f.refuseWatch()
      f.lost()
      await f.calls[1]!.reply(complete)
      assert.equal(f.unwatched(), 1)
    } else f.allowWatch()
    assert.deepEqual(f.drive.status(), unknown)
    const seen = f.reports.length
    const looks = f.calls.length
    await f.tick(9999)
    assert.equal(f.watchAttempts(), 1)
    assert.equal(f.calls.length, looks)
    await f.tick(1)
    assert.equal(f.watchAttempts(), 2)
    if (mode === 'failed restart') {
      assert.equal(f.calls.length, looks)
      assert.deepEqual(f.drive.status(), unknown)
      f.allowWatch()
      await f.tick(9999)
      assert.equal(f.watchAttempts(), 2)
      await f.tick(1)
    }
    const attempts = mode === 'failed restart' ? 3 : 2
    assert.equal(f.watchAttempts(), attempts)
    assert.equal(f.calls.length, looks + 1)
    const current = f.calls[looks]!
    assert.equal(current.at, mode === 'failed restart' ? 21_000 : mode === 'lost' ? 11_000 : 10_000)
    assert.equal(current.only, undefined)
    assert.deepEqual(f.drive.status(), unknown)
    assert.ok(f.reports.slice(seen).every(({ state }) => state !== 'confirmed'))
    await current.reply(complete)
    assert.deepEqual(f.drive.status(), confirmed)
    await f.tick(30_000)
    assert.equal(f.watchAttempts(), attempts)
    assert.equal(f.calls.length, looks + 1)
  })
}

test('10, 12: settle gives the first count, polls only pending paths every two seconds, and needs a whole look to confirm', async (t) => {
  const f = fixture(t)
  await f.tick(0)
  await f.calls[0]!.reply(complete)
  const closed = f.drive.settle()
  await f.tick(0)
  assert.equal(f.calls[1]!.only, undefined)
  const unconfirmed = { state: 'unconfirmed', name: complete.name, files: 1 }
  const finding = { ...complete, files: [f.file] }
  await f.calls[1]!.reply(finding)
  assert.deepEqual(await closed, unconfirmed)
  const reports = f.reports.length
  await f.tick(1999)
  assert.equal(f.calls.length, 2)
  await f.tick(1)
  assert.deepEqual(f.calls[2]!.only, [f.file])
  await f.calls[2]!.reply(finding)
  assert.equal(f.reports.length, reports)
  const newlyPending = f.records + '/2026-11.' + f.computer + '.jsonl'
  writeFileSync(path.join(f.root, newlyPending), 'new')
  await f.tick(2000)
  assert.deepEqual(f.calls[3]!.only, [f.file])
  await f.calls[3]!.reply(complete)
  assert.equal(f.calls[4]!.only, undefined)
  assert.equal(f.reports.length, reports, 'a subset cannot announce confirmation, even briefly')
  await f.calls[4]!.reply({ ...complete, files: [newlyPending] })
  await f.tick(2000)
  assert.deepEqual(f.calls[5]!.only, [newlyPending])
  await f.calls[5]!.reply(complete)
  assert.equal(f.calls[6]!.only, undefined)
  await f.calls[6]!.reply(complete)
  assert.deepEqual(f.reports.at(-1), confirmed)
  await f.tick(60_000)
  assert.equal(f.calls.length, 7)
})

test('8: a partial retry reports the smaller count and next asks only about the remaining file', async (t) => {
  const f = fixture(t)
  const other = f.records + '/2026-11.' + f.computer + '.jsonl'
  writeFileSync(path.join(f.root, other), 'second log')
  const two = { state: 'unconfirmed', name: complete.name, files: 2 }
  const one = { ...two, files: 1 }
  const closing = f.drive.settle()
  await f.tick(0)
  const whole = f.calls.at(-1)!
  assert.equal(whole.only, undefined)
  await whole.reply({ ...complete, files: [f.file, other] })
  assert.deepEqual(await closing, two)
  await f.tick(2000)
  const subset = f.calls.at(-1)!
  assert.deepEqual(subset.only, [f.file, other])
  await subset.reply({ ...complete, files: [other] })
  assert.deepEqual(f.drive.status(), one)
  assert.deepEqual(f.reports.slice(-2), [two, one])
  await f.tick(2000)
  const last = f.calls.at(-1)!
  assert.notEqual(last, subset)
  assert.deepEqual(last.only, [other])
  await last.reply(complete)
  const verification = f.calls.at(-1)!
  assert.notEqual(verification, last)
  assert.equal(verification.only, undefined)
  assert.deepEqual(f.reports.slice(-2), [two, one], 'an empty subset does not report confirmation')
  await verification.reply(complete)
  assert.deepEqual(f.reports.slice(-3), [two, one, confirmed])
})

for (const mode of ['whole at rest', 'whole at closing', 'subset'] as const) {
  for (const files of [[], ['a file']] as const) {
    test(
      '8: a different directory loses the watch (' + mode + ', ' + files.length + ' pending)',
      async (t) => {
        const f = fixture(t)
        let closed: DriveStatus | undefined
        let closing: Promise<void> | undefined
        if (mode === 'whole at closing') {
          await f.calls[0]!.reply(complete)
          closing = f.drive.settle().then((result) => {
            closed = result
          })
        } else if (mode === 'subset') {
          // Seed two pending files so a mismatched one-file answer cannot hide
          // behind equality with the previous count.
          await f.calls[0]!.reply({ ...complete, files: [f.file, 'another'] })
          await f.tick(2000)
        }
        const call = f.calls.at(-1)!
        assert.deepEqual(call.only, mode === 'subset' ? [f.file, 'another'] : undefined)
        const calls = f.calls.length
        const reports = f.reports.length
        await call.reply({ ...complete, place: otherPlace, files: [...files] })
        if (closing) {
          assert.deepEqual(closed, unknown, 'settle cannot use the answer from the wrong directory')
          await closing
        }
        assert.deepEqual(f.drive.status(), unknown)
        assert.ok(f.reports.slice(reports).every(({ state }) => state === 'unknown'))
        assert.equal(f.unwatched(), 1)
        assert.equal(
          f.calls.length,
          calls,
          'a mismatched empty subset cannot trigger an immediate whole look'
        )
        f.onNextWatch(otherPlace)
        await f.tick(9999)
        assert.equal(f.watchAttempts(), 1)
        assert.equal(f.calls.length, calls)
        await f.tick(1)
        assert.equal(f.watchAttempts(), 2)
        assert.equal(f.calls.length, calls + 1)
        assert.equal(f.calls[calls]!.only, undefined)
        assert.deepEqual(f.drive.status(), unknown)
        await f.calls[calls]!.reply({ ...complete, place: otherPlace })
        assert.deepEqual(f.drive.status(), confirmed)
      }
    )
  }
}

test('8: an old subset cannot decide the watch or the closing after settle starts a whole look', async (t) => {
  const f = fixture(t)
  await f.calls[0]!.reply({ ...complete, files: [f.file] })
  await f.tick(2000)
  const subset = f.calls.at(-1)!
  assert.deepEqual(subset.only, [f.file])
  let closed: DriveStatus | undefined
  const closing = f.drive.settle().then((result) => {
    closed = result
  })
  const whole = f.calls.at(-1)!
  assert.notEqual(whole, subset)
  assert.equal(whole.only, undefined)
  const reports = f.reports.length
  await subset.reply({ ...complete, place: otherPlace })
  assert.equal(closed, undefined)
  assert.equal(f.unwatched(), 0)
  assert.equal(f.reports.length, reports)
  await whole.reply(complete)
  await closing
  assert.deepEqual(closed, confirmed)
})

test('8: a directory exchange within a subset requires a whole retry on the same watch', async (t) => {
  const f = fixture(t)
  await f.calls[0]!.reply({ ...complete, files: [f.file] })
  await f.tick(2000)
  assert.deepEqual(f.calls[1]!.only, [f.file])
  const reports = f.reports.length
  await f.calls[1]!.reply('again')
  await f.tick(1000)
  assert.equal(f.reports.length, reports, 'the void look cannot publish any answer')
  assert.equal(f.unwatched(), 0, 'a void look alone does not prove a different watched directory')
  assert.equal(f.calls.length, 3)
  assert.equal(f.calls[2]!.only, undefined)
  await f.calls[2]!.reply(complete)
  assert.deepEqual(f.drive.status(), confirmed)
})

function* orders<T>(steps: readonly T[]): Generator<T[]> {
  if (!steps.length) {
    yield []
    return
  }
  for (const step of steps) {
    for (const tail of orders(steps.filter((other) => other !== step))) yield [step, ...tail]
  }
}

test('8: generated event orders publish only answers from the watched directory after the last report of change', async (t) => {
  const steps = ['exchange', 'change', 'quiet', 'answer', 'loss'] as const
  for (const sequence of orders(steps)) {
    for (const pending of [false, true]) {
      const f = fixture(t, false, false, false)
      let directory = watchedPlace
      let changeReports = 0
      let watched = true
      let seen = 0
      const started: { directory: string; changes: number; whole: boolean }[] = []
      function recordStarts() {
        for (const call of f.calls.slice(started.length))
          started.push({
            directory,
            changes: changeReports,
            whole: call.only === undefined
          })
      }
      function checkReports(delivered?: number) {
        const detail = sequence.join(' → ') + ' (pending=' + pending + ')'
        for (const report of f.reports.slice(seen)) {
          if (report.state === 'unknown') continue
          assert.ok(watched && delivered !== undefined, detail)
          assert.equal(report.name, 'look ' + delivered, detail)
          const source = started[delivered]!
          assert.equal(source.directory, watchedPlace, detail)
          assert.equal(source.changes, changeReports, detail)
          if (report.state === 'confirmed') assert.ok(source.whole, detail)
          else assert.equal(report.files, 1, detail)
        }
        seen = f.reports.length
        assert.deepEqual(f.drive.status(), f.reports.at(-1) ?? unknown, detail)
      }
      try {
        // The subset starts from a valid earlier count that may remain
        // visible until another answer arrives.
        let alreadyAnswered = -1
        if (pending) {
          recordStarts()
          await f.calls[0]!.reply({ ...complete, files: [f.file, 'other'] })
          seen = f.reports.length
          alreadyAnswered = 0
          await f.tick(2000)
          assert.deepEqual(f.calls[1]!.only, [f.file, 'other'])
        }
        recordStarts()
        for (const step of sequence) {
          if (step === 'exchange') directory = otherPlace
          if (step === 'change') {
            if (watched) changeReports++
            f.changed()
            assert.notEqual(f.drive.status().state, 'confirmed')
          }
          if (step === 'loss') {
            watched = false
            f.lost()
            assert.deepEqual(f.drive.status(), unknown)
          }
          if (step === 'quiet') await f.tick(1000)
          if (step === 'answer') {
            // Deliver newer requests first, including the late replies of aborted ones.
            for (let index = started.length - 1; index > alreadyAnswered; index--) {
              const source = started[index]!
              await f.calls[index]!.reply(
                source.directory !== directory
                  ? 'again'
                  : {
                      place: directory,
                      name: 'look ' + index,
                      files: pending ? [f.file] : []
                    }
              )
              checkReports(index)
            }
          }
          recordStarts()
          checkReports()
        }
      } finally {
        f.drive.stop()
      }
    }
  }
})
