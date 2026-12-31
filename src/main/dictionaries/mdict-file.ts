import { closeSync, openSync, readSync } from 'node:fs'
import { MDD, MDX } from 'js-mdict'
import {
  foldDictionaryKey,
  foldResourceKey,
  MAX_HEADER_BYTES,
  MAX_REDIRECTS,
  parseHeader,
  planSegments,
  redirectTarget,
  resourceKey,
  type HeaderProblem,
  type MdictHeader,
  type RecordBlock
} from '../modules/dictionary'

// The only place that uses js-mdict (0057/0085). It works around the problems
// found in the 2026-11-10 diagnostic:
// - records that continue into the next record block were cut short: records are
//   read block by block here and joined;
// - the case/punctuation settings in the header were ignored: lookups use our own
//   key index built from the header settings;
// - a file that fails while opening could leave its file handle open: the header
//   is checked here first, so broken, protected or foreign files never reach it.

export class MdictError extends Error {
  constructor(readonly problem: HeaderProblem | 'unreadable') {
    super(problem)
  }
}

interface KeyItem {
  readonly recordStartOffset: number
  readonly recordEndOffset: number
  readonly keyText: string
}

type Parser = InstanceType<typeof MDX> | InstanceType<typeof MDD>

export function readHeader(file: string): MdictHeader {
  const fd = openSync(file, 'r')
  try {
    const head = new Uint8Array(MAX_HEADER_BYTES + 8)
    const read = readSync(fd, head, 0, head.length, 0)
    const result = parseHeader(head.subarray(0, read))
    if (!result.ok) throw new MdictError(result.problem)
    return result.header
  } finally {
    closeSync(fd)
  }
}

export interface MdictFile {
  readonly header: MdictHeader
  readonly keyCount: number
  // Entries whose key matches (after folding); redirects are followed.
  lookup(key: string, limit: number): { key: string; html: string }[]
  // The first entry in key order (style preview, 0108), or null.
  first(): { key: string; html: string } | null
  // An MDD resource such as "images/a.png", or null.
  resource(path: string): Uint8Array | null
  close(): void
}

export function openMdictFile(file: string): MdictFile {
  const header = readHeader(file)
  let parser: Parser
  try {
    parser = header.kind === 'mdx' ? new MDX(file) : new MDD(file)
  } catch {
    throw new MdictError('unreadable')
  }
  try {
    const blocks: RecordBlock[] = parser.recordInfoList.map((info) => ({
      start: info.unpackAccumulatorOffset,
      size: info.unpackSize
    }))
    const items = parser.keywordList as KeyItem[]
    const fold = (key: string) =>
      header.kind === 'mdd' ? foldResourceKey(key) : foldDictionaryKey(key, header)
    const index = new Map<string, KeyItem[]>()
    for (const item of items) {
      const key = fold(item.keyText)
      const list = index.get(key)
      if (list) list.push(item)
      else index.set(key, [item])
    }
    const decoder = new TextDecoder(header.encoding === 'utf-16' ? 'utf-16le' : header.encoding)

    // Reads one record in full, joining the pieces from consecutive blocks.
    const read = (item: KeyItem): Uint8Array => {
      const segments = planSegments(item.recordStartOffset, item.recordEndOffset, blocks)
      if (!segments) throw new MdictError('unreadable')
      const parts = segments.map((segment) =>
        parser.lookupRecordByKeyBlock({
          recordStartOffset: segment.start,
          recordEndOffset: segment.end,
          keyText: item.keyText,
          keyBlockIdx: 0
        })
      )
      const total = parts.reduce((sum, part) => sum + part.length, 0)
      if (total !== item.recordEndOffset - item.recordStartOffset)
        throw new MdictError('unreadable')
      const bytes = new Uint8Array(total)
      let offset = 0
      for (const part of parts) {
        bytes.set(part, offset)
        offset += part.length
      }
      return bytes
    }
    const text = (item: KeyItem) => decoder.decode(read(item)).replace(/\0+$/, '')

    return {
      header,
      keyCount: items.length,
      lookup(key, limit) {
        if (header.kind !== 'mdx') return []
        const results: { key: string; html: string }[] = []
        for (const item of index.get(fold(key)) ?? []) {
          let current = item
          let html = text(current)
          // Follow "@@@LINK=" to the entry it points to, a few steps at most.
          for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
            const target = redirectTarget(html)
            if (target === null) break
            const next = index.get(fold(target))?.[0]
            if (!next) break
            current = next
            html = text(current)
          }
          if (redirectTarget(html) !== null) continue
          results.push({ key: current.keyText, html })
          if (results.length >= limit) break
        }
        return results
      },
      first() {
        if (header.kind !== 'mdx') return null
        for (const item of items.slice(0, 20)) {
          const found = this.lookup(item.keyText, 1)[0]
          if (found) return found
        }
        return null
      },
      resource(path) {
        if (header.kind !== 'mdd') return null
        const key = resourceKey(path)
        if (!key) return null
        const item = index.get(foldResourceKey(key))?.[0]
        return item ? read(item) : null
      },
      close() {
        parser.close()
      }
    }
  } catch (error) {
    parser.close()
    throw error instanceof MdictError ? error : new MdictError('unreadable')
  }
}
