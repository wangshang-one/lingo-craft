// 0116: where the assistant sits. One assistant, two modes: a panel on the right
// (its width can be dragged) or a floating window (moved by its header, resized
// from its edges). The last mode and sizes are remembered on this computer only.

export type AssistantMode = 'side' | 'float'

export interface FloatBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface AssistantLayout {
  readonly mode: AssistantMode
  // Width of the right panel in pixels.
  readonly sideWidth: number
  // Null until the floating window has been moved or resized once.
  readonly float: FloatBox | null
}

export interface Viewport {
  readonly width: number
  readonly height: number
}

// One key holding one small record, replaced on each change (no growth).
export const LAYOUT_KEY = 'lingo-craft.assistant-layout-v1'
export const SIDE_MIN = 320
export const SIDE_DEFAULT = 400
export const SIDE_MAX = 900
// Room the page beside the right panel keeps (the content panel's minimum).
export const PAGE_MIN = 360

// Spec D9 (0133): the right panel may be as wide as 900 px, half
// the window, and the window less the page's 360 px and the 1 px handle.
export const dockMax = (windowWidth: number): number =>
  Math.max(0, Math.min(SIDE_MAX, Math.floor(windowWidth / 2), windowWidth - PAGE_MIN - 1))
export const FLOAT_MIN = { width: 340, height: 420 } as const
export const FLOAT_DEFAULT = { width: 420, height: 620 } as const
// Space kept between the floating window and the edges of the app window.
export const FLOAT_MARGIN = 8
// Where the floating window first appears: the bottom-right corner.
const FLOAT_OFFSET = 20

export const DEFAULT_LAYOUT: AssistantLayout = {
  mode: 'side',
  sideWidth: SIDE_DEFAULT,
  float: null
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

// The remembered layout, or the default for anything missing or malformed.
export function readLayout(raw: string | null): AssistantLayout {
  if (!raw) return DEFAULT_LAYOUT
  let stored: unknown
  try {
    stored = JSON.parse(raw)
  } catch {
    return DEFAULT_LAYOUT
  }
  if (!stored || typeof stored !== 'object') return DEFAULT_LAYOUT
  const value = stored as Record<string, unknown>
  const box = value.float as Record<string, unknown> | null | undefined
  const float =
    box &&
    typeof box === 'object' &&
    finite(box.x) &&
    finite(box.y) &&
    finite(box.width) &&
    finite(box.height)
      ? { x: box.x, y: box.y, width: box.width, height: box.height }
      : null
  return {
    mode: value.mode === 'float' ? 'float' : 'side',
    sideWidth: finite(value.sideWidth)
      ? Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, value.sideWidth)))
      : SIDE_DEFAULT,
    float
  }
}

export const writeLayout = (layout: AssistantLayout): string =>
  JSON.stringify({ mode: layout.mode, sideWidth: layout.sideWidth, float: layout.float })

// The floating window kept inside the app window: never smaller than the
// minimum unless the app window itself is smaller, and never off screen.
export function clampFloat(box: FloatBox | null, viewport: Viewport): FloatBox {
  const roomWidth = Math.max(0, viewport.width - FLOAT_MARGIN * 2)
  const roomHeight = Math.max(0, viewport.height - FLOAT_MARGIN * 2)
  const wanted = box ?? {
    width: FLOAT_DEFAULT.width,
    height: FLOAT_DEFAULT.height,
    x: viewport.width - FLOAT_DEFAULT.width - FLOAT_OFFSET,
    y: viewport.height - FLOAT_DEFAULT.height - FLOAT_OFFSET
  }
  const width = Math.round(Math.min(roomWidth, Math.max(FLOAT_MIN.width, wanted.width)))
  const height = Math.round(Math.min(roomHeight, Math.max(FLOAT_MIN.height, wanted.height)))
  const x = Math.round(
    Math.min(viewport.width - width - FLOAT_MARGIN, Math.max(FLOAT_MARGIN, wanted.x))
  )
  const y = Math.round(
    Math.min(viewport.height - height - FLOAT_MARGIN, Math.max(FLOAT_MARGIN, wanted.y))
  )
  return { x, y, width, height }
}

// Which edges a resize handle moves.
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

// The box after dragging one handle by (dx, dy) from where the drag began. The
// opposite edge stays put, also when the minimum size stops the drag.
export function resizeFloat(
  start: FloatBox,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  viewport: Viewport
): FloatBox {
  let x = start.x
  let y = start.y
  let width = start.width
  let height = start.height
  const right = start.x + start.width
  const bottom = start.y + start.height
  if (edge.includes('e'))
    width = Math.min(viewport.width - FLOAT_MARGIN - x, Math.max(FLOAT_MIN.width, start.width + dx))
  if (edge.includes('s'))
    height = Math.min(
      viewport.height - FLOAT_MARGIN - y,
      Math.max(FLOAT_MIN.height, start.height + dy)
    )
  if (edge.includes('w')) {
    x = Math.max(FLOAT_MARGIN, Math.min(right - FLOAT_MIN.width, start.x + dx))
    width = right - x
  }
  if (edge.includes('n')) {
    y = Math.max(FLOAT_MARGIN, Math.min(bottom - FLOAT_MIN.height, start.y + dy))
    height = bottom - y
  }
  return clampFloat({ x, y, width, height }, viewport)
}

// The box after dragging the header by (dx, dy): moved, never resized.
export const moveFloat = (start: FloatBox, dx: number, dy: number, viewport: Viewport): FloatBox =>
  clampFloat({ ...start, x: start.x + dx, y: start.y + dy }, viewport)
