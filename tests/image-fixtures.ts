import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { hash } from '../src/main/attachments/files'
import type { ImageResult } from '../src/shared/contracts/attachments'
import { imagesOf, PNG } from './folder-app-images'
import { killedAt, ownOf, type Program } from './folder-app-support'

export type Picture = Extract<ImageResult, { ok: true }>
export const objectDir = (p: Program, library = p.db.status.libraryId) =>
  path.join(p.userData, 'data', 'attachments', library, 'objects')
export const waitingFile = (p: Program, pic: Picture) =>
  path.join(objectDir(p, pic.reference.libraryId), pic.asset.revision + '.' + pic.asset.assetId)
export const published = (root: string, pic: Picture) =>
  ownOf(root, pic.reference.libraryId, 'images/' + pic.asset.revision + '.png')
export function png(n: number) {
  // Insert a private ancillary chunk before IEND, with its real checksum.
  const chunk = Buffer.alloc(16)
  chunk.writeUInt32BE(4)
  chunk.write('teSt', 4)
  chunk.writeUInt32BE(n, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 12)), 12)
  return Buffer.concat([PNG.subarray(0, -12), chunk, PNG.subarray(-12)])
}
export async function paste(p: Program, bytes = PNG, adopt = true) {
  const { service } = imagesOf(p)
  const request = randomUUID()
  const prepared = await service.api.prepare(request, bytes)
  assert.ok(prepared.ok, JSON.stringify(prepared))
  if (!adopt) return prepared
  const taken = await service.api.adopt(request)
  assert.ok(taken.ok, JSON.stringify(taken))
  return taken
}
export async function whole(file: string, bytes: Buffer) {
  const actual = await readFile(file)
  assert.equal(actual.length, bytes.length, file)
  assert.equal(hash(actual), hash(bytes), file)
}
export async function shown(p: Program, pic: Picture, status = 200, bytes = PNG) {
  const response = await imagesOf(p).service.serve(new Request(pic.url))
  assert.equal(response.status, status, pic.url)
  if (status === 200) {
    const actual = await response.arrayBuffer()
    assert.equal(actual.byteLength, bytes.length)
    assert.equal(hash(new Uint8Array(actual)), hash(bytes))
  }
}
export async function savePicture(p: Program, pic: Picture) {
  const libraryId = p.db.status.libraryId
  const { bodyOf } = await import('./folder-support')
  const bodyJson = bodyOf('図', 'p1', [
    {
      type: 'managedMedia',
      attrs: {
        blockId: randomUUID(),
        mediaKind: 'image',
        asset: pic.reference,
        alt: 'caption',
        title: ''
      }
    }
  ])
  const answer = await p.db.call('notes.submit', {
    source: 'ui',
    request: {
      contractVersion: 1,
      libraryId,
      requestId: randomUUID(),
      useCase: 'notes.create',
      useCaseVersion: 1,
      input: { contractVersion: 1, libraryId, title: 'picture', bodyJson }
    }
  })
  assert.ok(answer.kind === 'committed', JSON.stringify(answer))
  return answer.noteId
}
export function die(p: Program, stopAt: string, bytes = PNG, arrival?: Buffer) {
  return killedAt({
    do: 'image',
    userData: p.userData,
    time: p.board.time,
    stopAt,
    request: randomUUID(),
    note: randomUUID(),
    picture: bytes.toString('base64'),
    arrival: arrival?.toString('base64')
  })
}

export { locked } from './image-lock'
