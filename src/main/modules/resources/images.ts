export const IMAGE_BYTES = 10 * 1024 * 1024,
  IMAGE_PIXELS = 20_000_000
export function imageName(revision: string, mime: string) {
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) return null
  const ext =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/jpeg'
        ? 'jpg'
        : mime === 'image/webp'
          ? 'webp'
          : null
  return ext ? revision + '.' + ext : null
}
// Header admission only; Chromium decodes in a renderer worker before adoption.
// PNG: W3C PNG 3 IHDR. JPEG: ITU-T T.81 SOF. WebP: Google RIFF container.
export function imageInfo(data: Uint8Array): {
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
} {
  if (!data.length || data.length > IMAGE_BYTES) throw new Error('too_large')
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const str = (p: number, n: number) => String.fromCharCode(...data.subarray(p, p + n))
  let width = 0,
    height = 0,
    mime: 'image/png' | 'image/jpeg' | 'image/webp'
  if (
    data.length >= 33 &&
    str(1, 3) === 'PNG' &&
    data[0] === 137 &&
    data[4] === 13 &&
    data[5] === 10 &&
    data[6] === 26 &&
    data[7] === 10
  ) {
    mime = 'image/png'
    if (v.getUint32(8) !== 13 || str(12, 4) !== 'IHDR') throw new Error('invalid_image')
    width = v.getUint32(16)
    height = v.getUint32(20)
    let p = 8,
      ended = false,
      hasData = false
    while (p + 12 <= data.length) {
      const size = v.getUint32(p),
        kind = str(p + 4, 4)
      if (p + 12 + size > data.length || kind === 'acTL') throw new Error('invalid_image')
      if (kind === 'IDAT') hasData = true
      p += 12 + size
      if (kind === 'IEND') {
        ended = size === 0 && p === data.length
        break
      }
    }
    if (!ended || !hasData) throw new Error('invalid_image')
  } else if (
    data.length > 12 &&
    data[0] === 255 &&
    data[1] === 216 &&
    data.at(-2) === 255 &&
    data.at(-1) === 217
  ) {
    mime = 'image/jpeg'
    let p = 2
    while (p + 4 < data.length) {
      if (data[p++] !== 255) throw new Error('invalid_image')
      while (data[p] === 255) p++
      const marker = data[p++]
      if (marker === 218) break
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue
      const size = v.getUint16(p)
      if (size < 2 || p + size > data.length) throw new Error('invalid_image')
      if ([192, 193, 194].includes(marker)) {
        if (size < 8 || data[p + 2] !== 8) throw new Error('invalid_image')
        height = v.getUint16(p + 3)
        width = v.getUint16(p + 5)
      }
      p += size
    }
  } else if (
    data.length >= 20 &&
    str(0, 4) === 'RIFF' &&
    str(8, 4) === 'WEBP' &&
    v.getUint32(4, true) + 8 === data.length
  ) {
    mime = 'image/webp'
    let p = 12,
      hasData = false
    const u24 = (p: number) => data[p] | (data[p + 1] << 8) | (data[p + 2] << 16)
    while (p + 8 <= data.length) {
      const kind = str(p, 4),
        n = v.getUint32(p + 4, true),
        q = p + 8
      if (q + n > data.length || kind === 'ANIM' || kind === 'ANMF')
        throw new Error('invalid_image')
      if (kind === 'VP8X') {
        if (n !== 10 || data[q] & 2) throw new Error('invalid_image')
        width = u24(q + 4) + 1
        height = u24(q + 7) + 1
      } else if (kind === 'VP8 ') {
        if (n < 10 || str(q + 3, 3) !== '\x9d\x01\x2a') throw new Error('invalid_image')
        hasData = true
        if (!width) {
          width = v.getUint16(q + 6, true) & 16383
          height = v.getUint16(q + 8, true) & 16383
        }
      } else if (kind === 'VP8L') {
        if (n < 5 || data[q] !== 47) throw new Error('invalid_image')
        hasData = true
        const bits = v.getUint32(q + 1, true)
        if (bits >>> 29) throw new Error('invalid_image')
        if (!width) {
          width = (bits & 16383) + 1
          height = ((bits >>> 14) & 16383) + 1
        }
      }
      p = q + n + (n & 1)
    }
    if (!hasData || p !== data.length) throw new Error('invalid_image')
  } else throw new Error('invalid_image')
  if (!width || !height || width * height > IMAGE_PIXELS) throw new Error('too_large')
  return { mime, width, height }
}
