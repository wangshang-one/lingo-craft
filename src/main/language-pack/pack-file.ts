import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createGunzip } from 'node:zlib'
import {
  createJmdictReader,
  entryIsCommon,
  entryKeys,
  englishQuery,
  toDictionaryEntry,
  type JmdictEntry
} from '../modules/language-pack'
import type { DictionaryEntry } from '../../shared/contracts/dictionary'

// The JMdict lookup file (0084): a read-only SQLite file built on this computer
// from the downloaded source. It is derived data: it can be deleted and rebuilt,
// and it is never the only copy of anything the user made.

export const PACK_FORMAT = 2
// Increase when the conversion changes, so packs are rebuilt.
export const CONVERTER_VERSION = 2
const BATCH = 2000
const APPLICATION_ID = 0x4c43504b // 'LCPK'

export interface BuildResult {
  readonly created: string | null
  readonly entries: number
}

// Stored without empty lists or false flags to keep the file small.
function compact(entry: JmdictEntry): string {
  return JSON.stringify(entry, (_key, value) =>
    (Array.isArray(value) && value.length === 0) || value === false ? undefined : value
  )
}
const list = (value: unknown): string[] => (Array.isArray(value) ? (value as string[]) : [])
function expand(json: string): JmdictEntry {
  const raw = JSON.parse(json) as Record<string, unknown>
  const items = (value: unknown) =>
    Array.isArray(value) ? (value as Record<string, unknown>[]) : []
  return {
    seq: Number(raw.seq),
    writings: items(raw.writings).map((w) => ({
      text: String(w.text),
      info: list(w.info),
      priority: list(w.priority)
    })),
    readings: items(raw.readings).map((r) => ({
      text: String(r.text),
      noKanji: r.noKanji === true,
      restrict: list(r.restrict),
      info: list(r.info),
      priority: list(r.priority)
    })),
    senses: items(raw.senses).map((s) => ({
      writingRestriction: list(s.writingRestriction),
      readingRestriction: list(s.readingRestriction),
      pos: list(s.pos),
      field: list(s.field),
      misc: list(s.misc),
      dialect: list(s.dialect),
      info: list(s.info),
      crossReferences: list(s.crossReferences),
      antonyms: list(s.antonyms),
      loanSources: items(s.loanSources).map((l) => ({
        text: String(l.text),
        language: String(l.language)
      })),
      glosses: items(s.glosses).map((g) => ({
        text: String(g.text),
        language: String(g.language),
        ...(g.type ? { type: String(g.type) } : {})
      })),
      examples: items(s.examples).map((e) => ({
        text: String(e.text ?? ''),
        sentences: items(e.sentences).map((x) => ({
          language: String(x.language),
          text: String(x.text)
        }))
      }))
    }))
  }
}

// Builds `output` from a gzip-compressed JMdict XML file. On any failure the
// partial output is removed and the error is rethrown.
export async function buildPackFile(
  source: string,
  output: string,
  meta: { readonly sourceDigest: string },
  onProgress: (entries: number) => void = () => {}
): Promise<BuildResult> {
  await rm(output, { force: true })
  const db = new DatabaseSync(output)
  try {
    db.exec(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      PRAGMA application_id = ${APPLICATION_ID};
      PRAGMA user_version = ${PACK_FORMAT};
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE entries (seq INTEGER PRIMARY KEY, common INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
      CREATE TABLE keys (
        key TEXT NOT NULL, seq INTEGER NOT NULL, kind INTEGER NOT NULL,
        PRIMARY KEY (key, seq, kind)
      ) STRICT, WITHOUT ROWID;
      CREATE VIRTUAL TABLE glosses USING fts5(text, tokenize = 'porter unicode61');
      BEGIN;
    `)
    const insertEntry = db.prepare('INSERT INTO entries (seq, common, data) VALUES (?, ?, ?)')
    const insertKey = db.prepare('INSERT OR IGNORE INTO keys (key, seq, kind) VALUES (?, ?, ?)')
    const insertGloss = db.prepare('INSERT INTO glosses(rowid,text) VALUES (?,?)')
    let count = 0
    const reader = createJmdictReader((entry) => {
      insertEntry.run(entry.seq, entryIsCommon(entry) ? 1 : 0, compact(entry))
      insertGloss.run(
        entry.seq,
        entry.senses
          .flatMap((sense) =>
            sense.glosses.filter((gloss) => gloss.language === 'eng').map((gloss) => gloss.text)
          )
          .join('\n')
      )
      for (const { key, kind } of entryKeys(entry)) if (key) insertKey.run(key, entry.seq, kind)
      if (++count % BATCH === 0) onProgress(count)
    })
    const decoder = new TextDecoder('utf-8', { fatal: true })
    // zlib checks the gzip CRC and length at the end of the stream.
    for await (const chunk of createReadStream(source).pipe(createGunzip()))
      reader.write(decoder.decode(chunk as Buffer, { stream: true }))
    reader.write(decoder.decode())
    const metadata = reader.close()
    if (!metadata.entries) throw new Error('empty-source')
    const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    setMeta.run('name', 'JMdict')
    setMeta.run('format', String(PACK_FORMAT))
    setMeta.run('converter', String(CONVERTER_VERSION))
    setMeta.run('created', metadata.created ?? '')
    setMeta.run('entries', String(metadata.entries))
    setMeta.run('entities', JSON.stringify(metadata.entities))
    setMeta.run('sourceDigest', meta.sourceDigest)
    db.exec('COMMIT')
    onProgress(metadata.entries)
    db.close()
    return { created: metadata.created, entries: metadata.entries }
  } catch (error) {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(output, { force: true })
    throw error
  }
}

export interface OpenPack {
  readonly englishIndexAvailable: boolean
  readonly converter: number
  readonly created: string | null
  readonly entries: number
  readonly sourceDigest: string
  lookup(
    foldedQuery: string,
    limit: number
  ): { entries: DictionaryEntry[]; more: boolean; glossIds?: readonly number[] }
  // Entries by JMdict number (0086); unknown numbers are left out.
  bySource(sourceIds: readonly number[]): Map<number, DictionaryEntry>
  close(): void
}

// Opens a built pack read-only; throws if it is not a complete pack of this format.
export function openPackFile(file: string): OpenPack {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const pragma = (name: string) =>
      Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0])
    const format = pragma('user_version')
    if (pragma('application_id') !== APPLICATION_ID || ![1, PACK_FORMAT].includes(format))
      throw new Error('not-a-pack')
    const meta = new Map(
      db
        .prepare('SELECT key, value FROM meta')
        .all()
        .map((row) => [String(row.key), String(row.value)])
    )
    const converter = Number(meta.get('converter'))
    if (
      meta.get('name') !== 'JMdict' ||
      ![1, CONVERTER_VERSION].includes(converter) ||
      converter !== format
    )
      throw new Error('not-a-pack')
    const labels = JSON.parse(meta.get('entities') ?? '{}') as Record<string, string>
    const exact = db.prepare(
      `SELECT e.seq, e.data FROM entries e WHERE e.seq IN (SELECT seq FROM keys WHERE key = ?)
       ORDER BY e.common DESC, e.seq LIMIT ?`
    )
    // Entries with a key that starts with the query (but is longer), shortest first.
    const prefix = db.prepare(
      `SELECT k.seq, MIN(length(k.key)) AS len, e.common, e.data FROM keys k
       JOIN entries e ON e.seq = k.seq
       WHERE k.key > ? AND k.key < ? AND k.seq NOT IN (SELECT seq FROM keys WHERE key = ?)
       GROUP BY k.seq ORDER BY e.common DESC, len, k.seq LIMIT ?`
    )
    const bySeq = db.prepare(
      'SELECT seq, data FROM entries WHERE seq IN (SELECT value FROM json_each(?))'
    )
    const gloss =
      format >= 2
        ? db.prepare(`SELECT e.seq,e.data FROM glosses g JOIN entries e ON e.seq=g.rowid
      WHERE glosses MATCH ? ORDER BY e.common DESC, bm25(glosses), e.seq LIMIT ?`)
        : null
    return {
      converter,
      englishIndexAvailable: !!gloss,
      created: meta.get('created') || null,
      entries: Number(meta.get('entries')),
      sourceDigest: meta.get('sourceDigest') ?? '',
      lookup(query, limit) {
        const found = new Map<number, string>()
        const exactRows = exact.all(query, limit + 1)
        const glossIds: number[] = []
        let more = exactRows.length > limit
        for (const row of exactRows.slice(0, limit)) found.set(Number(row.seq), String(row.data))
        const english = englishQuery(query)
        if (!more && gloss && english) {
          const rows = gloss.all(english, limit + 1)
          for (const row of rows) {
            if (found.has(Number(row.seq))) continue
            if (found.size >= limit) {
              more = true
              break
            }
            found.set(Number(row.seq), String(row.data))
            glossIds.push(Number(row.seq))
          }
        }
        // One extra row tells whether anything is left after this page.
        const room = limit - found.size
        if (!more) {
          const rows = prefix.all(query, `${query}\u{10ffff}`, query, room + 1)
          more = rows.length > room
          for (const row of rows.slice(0, room)) found.set(Number(row.seq), String(row.data))
        }
        return {
          entries: [...found.values()].map((json) => toDictionaryEntry(expand(json), labels)),
          more,
          ...(glossIds.length ? { glossIds } : {})
        }
      },
      bySource(sourceIds) {
        const rows = bySeq.all(JSON.stringify(sourceIds.slice(0, 1000)))
        return new Map(
          rows.map((row) => [Number(row.seq), toDictionaryEntry(expand(String(row.data)), labels)])
        )
      },
      close: () => db.close()
    }
  } catch (error) {
    db.close()
    throw error
  }
}
