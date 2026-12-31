import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_LAYOUT,
  FLOAT_DEFAULT,
  FLOAT_MARGIN,
  FLOAT_MIN,
  SIDE_MAX,
  SIDE_MIN,
  clampFloat,
  moveFloat,
  readLayout,
  resizeFloat,
  writeLayout
} from '../src/renderer/src/features/assistant/layout'

// 0116: where the assistant sits, remembered on this computer.

const screen = { width: 1240, height: 820 }

test('a first start, or anything unreadable, gives the right panel at its usual width', () => {
  for (const raw of [null, '', 'not json', '42', '"side"', '[]', 'null', '{}'])
    assert.deepEqual(readLayout(raw), DEFAULT_LAYOUT, String(raw))
  assert.equal(DEFAULT_LAYOUT.mode, 'side')
})

test('the remembered mode and sizes come back; bad parts fall back one by one', () => {
  const saved = {
    mode: 'float' as const,
    sideWidth: 512,
    float: { x: 40, y: 50, width: 500, height: 600 }
  }
  assert.deepEqual(readLayout(writeLayout(saved)), saved)
  assert.deepEqual(
    readLayout(JSON.stringify({ mode: 'float', sideWidth: 'wide', float: { x: 1, y: 2 } })),
    { mode: 'float', sideWidth: DEFAULT_LAYOUT.sideWidth, float: null }
  )
  assert.equal(readLayout(JSON.stringify({ mode: 'popup' })).mode, 'side')
  assert.equal(readLayout(JSON.stringify({ sideWidth: 10 })).sideWidth, SIDE_MIN)
  assert.equal(readLayout(JSON.stringify({ sideWidth: 1e9 })).sideWidth, SIDE_MAX)
  assert.equal(
    readLayout(JSON.stringify({ float: { x: Infinity, y: 0, width: 1, height: 1 } })).float,
    null
  )
  // Only the three known fields are written (one small record, no growth).
  const written = JSON.parse(writeLayout({ ...saved, extra: 'x' } as typeof saved))
  assert.deepEqual(Object.keys(written).sort(), ['float', 'mode', 'sideWidth'])
})

test('the floating window first appears at the bottom right at its usual size', () => {
  const box = clampFloat(null, screen)
  assert.deepEqual([box.width, box.height], [FLOAT_DEFAULT.width, FLOAT_DEFAULT.height])
  assert.equal(screen.width - box.x - box.width, 20)
  assert.equal(screen.height - box.y - box.height, 20)
})

test('the floating window always stays inside the app window', () => {
  const far = clampFloat({ x: 5000, y: -300, width: 450, height: 500 }, screen)
  assert.equal(far.x, screen.width - 450 - FLOAT_MARGIN)
  assert.equal(far.y, FLOAT_MARGIN)
  // Larger than the window: it shrinks to fit.
  const huge = clampFloat({ x: 0, y: 0, width: 5000, height: 5000 }, screen)
  assert.deepEqual(huge, {
    x: FLOAT_MARGIN,
    y: FLOAT_MARGIN,
    width: screen.width - 2 * FLOAT_MARGIN,
    height: screen.height - 2 * FLOAT_MARGIN
  })
  // Smaller than the minimum: it grows back to it.
  const tiny = clampFloat({ x: 100, y: 100, width: 10, height: 10 }, screen)
  assert.deepEqual([tiny.width, tiny.height], [FLOAT_MIN.width, FLOAT_MIN.height])
  // A window smaller than the minimum: it still fits, nothing is off screen.
  const small = { width: 300, height: 380 }
  const squeezed = clampFloat({ x: 50, y: 50, width: 420, height: 620 }, small)
  assert.ok(squeezed.x >= 0 && squeezed.y >= 0)
  assert.ok(squeezed.x + squeezed.width <= small.width)
  assert.ok(squeezed.y + squeezed.height <= small.height)
})

test('dragging the header moves it without changing its size, and stops at the edges', () => {
  const start = { x: 300, y: 100, width: 420, height: 600 }
  assert.deepEqual(moveFloat(start, -50, 40, screen), { ...start, x: 250, y: 140 })
  const pushed = moveFloat(start, -1000, 1000, screen)
  assert.deepEqual(pushed, {
    ...start,
    x: FLOAT_MARGIN,
    y: screen.height - start.height - FLOAT_MARGIN
  })
})

test('resizing moves only the dragged edges; the opposite edge stays put at the minimum', () => {
  const start = { x: 300, y: 100, width: 420, height: 600 }
  assert.deepEqual(resizeFloat(start, 'e', 60, 0, screen), { ...start, width: 480 })
  assert.deepEqual(resizeFloat(start, 's', 0, -40, screen), { ...start, height: 560 })
  assert.deepEqual(resizeFloat(start, 'w', -100, 0, screen), { ...start, x: 200, width: 520 })
  assert.deepEqual(resizeFloat(start, 'n', 0, 50, screen), { ...start, y: 150, height: 550 })
  // Corner: both edges.
  assert.deepEqual(resizeFloat(start, 'nw', -20, -30, screen), {
    x: 280,
    y: 70,
    width: 440,
    height: 630
  })
  // Shrunk past the minimum from the left: the right edge does not move.
  const narrowed = resizeFloat(start, 'w', 400, 0, screen)
  assert.equal(narrowed.width, FLOAT_MIN.width)
  assert.equal(narrowed.x + narrowed.width, start.x + start.width)
  // Shrunk past the minimum from the top: the bottom edge does not move.
  const lowered = resizeFloat(start, 'n', 0, 900, screen)
  assert.equal(lowered.height, FLOAT_MIN.height)
  assert.equal(lowered.y + lowered.height, start.y + start.height)
  // Grown past the window: stops at the margin.
  const wide = resizeFloat(start, 'se', 5000, 5000, screen)
  assert.equal(wide.x + wide.width, screen.width - FLOAT_MARGIN)
  assert.equal(wide.y + wide.height, screen.height - FLOAT_MARGIN)
  const left = resizeFloat(start, 'w', -5000, 0, screen)
  assert.equal(left.x, FLOAT_MARGIN)
  assert.equal(left.x + left.width, start.x + start.width)
})
