import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const GOOGLE = 'AIzaTestKey-0123456789'
export const AZURE = '0123456789abcdef0123456789abcdef'

// Synthetic silent MPEG frames, as used by the hidden reader rehearsal. The tag changes the
// digest without changing the frame headers or the length.
export function mp3(tag = 0) {
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0xc4])
  const bytes = Buffer.concat(Array.from({ length: 40 }, () => frame))
  bytes[bytes.length - 1] = tag
  return bytes
}

export function audioName(url: string, bytes: Uint8Array) {
  const parsed = /^lingo-asset:\/\/speech\/([0-9a-f]{64})\.mp3$/.exec(url)
  assert.ok(parsed, url)
  return `${parsed[1]}.${createHash('sha256').update(bytes).digest('hex')}.mp3`
}
