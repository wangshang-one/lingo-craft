import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertBytes } from './folder-support'

test('a two-MiB byte mismatch fails in under a second with a bounded diagnostic', () => {
  const actual = Buffer.alloc(2 * 1024 * 1024, 0x11)
  const expected = Buffer.alloc(actual.length, 0x22)
  const start = performance.now()
  assert.throws(
    () => assertBytes(actual, expected),
    (error: unknown) => {
      assert.ok(error instanceof assert.AssertionError)
      assert.ok(error.message.length < 180)
      assert.match(error.message, /first difference at byte 0 \(0-based\)/)
      assert.match(
        error.message,
        /actual 2097152 bytes \[11 11 11 11 11\]; expected 2097152 bytes \[22 22 22 22 22\]/
      )
      assert.equal(error.actual, undefined)
      assert.equal(error.expected, undefined)
      return true
    }
  )
  assert.ok(performance.now() - start < 1000, 'byte diagnostics finish in under one second')
})

test('byte comparison distinguishes length, a late difference, empty content and a missing file', () => {
  assertBytes(null, null)
  assertBytes(Buffer.alloc(0), Buffer.alloc(0))
  assertBytes(Buffer.from([1, 2]), Buffer.from([1, 2]))
  assert.throws(
    () => assertBytes(Buffer.from([1]), Buffer.from([1, 2])),
    /byte 1 .*actual 1 bytes .*expected 2 bytes/
  )
  assert.throws(
    () => assertBytes(Buffer.from([1, 2, 3]), Buffer.from([1, 2, 4])),
    /byte 2 .*01 02 03.*01 02 04/
  )
  assert.throws(() => assertBytes(null, Buffer.alloc(0)), /actual null .*expected 0 bytes/)
  assert.throws(() => assertBytes(Buffer.alloc(0), null), /actual 0 bytes .*expected null/)
})
