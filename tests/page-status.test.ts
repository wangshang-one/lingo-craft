import { test } from 'node:test'
import assert from 'node:assert/strict'
import { driveLine, statusLine } from '../src/renderer/src/features/folder/status'
import type { FolderStatus } from '../src/shared/contracts/folder'

const ok: FolderStatus = {
  drive: { state: 'unknown' },
  root: 'a',
  library: 'x',
  state: 'ours',
  running: false,
  failed: false,
  checkedAt: '2026-12-27T20:15:00Z',
  waiting: 0,
  gone: null,
  held: 0,
  skipped: []
}
test('the first applicable folder sentence wins, even during a long incomplete pass', () => {
  const current = { ...ok, waiting: 3, running: true, failed: true, held: 1 }
  const line = (values: Partial<FolderStatus>) => statusLine({ ...current, ...values }, true)
  assert.equal(line({ root: null, library: null, state: 'missing' }), 'folderNone')
  assert.equal(line({ library: null, state: 'missing' }), 'folderWaiting')
  assert.equal(line({ state: 'missing' }), 'folderMissing')
  assert.equal(line({ state: 'other' }), 'folderOther')
  assert.equal(line({ state: 'damaged' }), 'folderNewer')
  assert.equal(line({ state: 'damaged', held: 0 }), 'folderDamaged')
  assert.equal(line({ state: 'unreadable', held: 0 }), 'folderUnreadable')
  assert.equal(line({ held: 0 }), 'folderPending')
  assert.equal(line({ held: 0, waiting: 1 }), 'folderOne')
  assert.equal(line({ held: 0, waiting: 0 }), 'folderLong')
  assert.equal(line({ held: 0, waiting: 0, checkedAt: null }), 'folderFirstLong')
  assert.equal(line({ held: 0, waiting: 0, running: false }), 'folderIncomplete')
  assert.equal(
    statusLine({ ...ok, skipped: [{ file: 'x', reason: 'damaged' }] }, false),
    'folderIncomplete'
  )
  assert.equal(statusLine(ok, false), 'folderChecked')
})

test('I7: an unknown waiting count cannot say checked, even during a long pass', () => {
  for (const running of [true, false]) {
    assert.equal(statusLine({ ...ok, waiting: null, running }, true), 'folderUnknown')
  }
})

const unordered: [string, Partial<FolderStatus>][] = [
  ['failed pass', { failed: true }],
  ['skipped file', { skipped: [{ file: 'record.jsonl', reason: 'unopened' }] }],
  ['held record', { held: 1 }],
  ['unknown waiting count', { waiting: null }]
]
for (const state of [
  'none',
  'arriving',
  'newer',
  'missing',
  'unreadable',
  'other',
  'damaged',
  null
] as const)
  unordered.push(['folder state ' + state, { state }])

for (const drive of [
  { state: 'confirmed', name: 'Fixture Drive' },
  { state: 'unconfirmed', name: 'Fixture Drive', files: 2 }
] as const) {
  for (const [reason, status] of unordered) {
    test('14: ' + drive.state + ' disappears on ' + reason + ' and returns on recovery', () => {
      const current = { ...ok, drive }
      assert.deepEqual(driveLine(current), drive)
      assert.equal(driveLine({ ...current, ...status }), null)
      assert.deepEqual(driveLine(current), drive)
    })
  }
  test('14: ' + drive.state + ' while a known file waits for the folder', () => {
    assert.deepEqual(
      driveLine({ ...ok, drive, waiting: 1 }),
      drive.state === 'unconfirmed' ? drive : null
    )
  })
}
