import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants, existsSync, readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import fsPromises, {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { openEngine, type DatabaseEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { createNoteStore } from '../src/main/database/notes'
import { createCatalogStore } from '../src/main/database/note-catalog'
import { attachmentOperations } from '../src/main/database/attachments'
import { createWordsStore } from '../src/main/database/words'
import { createReviewStore } from '../src/main/database/review'
import { createReadingStore } from '../src/main/database/reading'
import { createResourceStore } from '../src/main/database/resources'
import { createDictionaryStore } from '../src/main/database/dictionaries'
import { createSpeakingStore } from '../src/main/database/speaking'
import { createTaskStore } from '../src/main/database/tasks'
import { stableId } from '../src/main/database/worker'
import { computerId, createFolderStore } from '../src/main/database/folder-store'
import {
  createDiskFiles,
  createFolder,
  startVault,
  type DiskStep,
  type Folder,
  type FolderFiles,
  type PassReport
} from '../src/main/folder'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import { createNoteCatalog } from '../src/main/use-cases/note-catalog'
import { createWordOperations } from '../src/main/use-cases/words'
import { createReviewOperations } from '../src/main/use-cases/review'
import { createReadingOperations } from '../src/main/use-cases/reading'
import { createResourceOperations } from '../src/main/use-cases/resources'
import { createDictionaryOperations } from '../src/main/use-cases/dictionaries'
import { createSpeakingOperations } from '../src/main/use-cases/speaking'
import { createTaskOperations } from '../src/main/use-cases/tasks'
import { DEFAULT_DICTIONARY_STYLE, type DictionaryStyle } from '../src/shared/contracts/dictionary'
import type { NoteSaveResult } from '../src/shared/contracts/notes'
import { wav } from './folder-app-wav'

const recordingDigest = createHash('sha256').update(wav()).digest('hex')

// One folder (0136), package 1a: what the tests folder-*.test.ts share. Two
// computers are two real databases with one real folder each in the temporary
// folder of the system; "the drive" moves files between the folders. Everything a
// foreign file must look like is written here from the text of
// docs/architecture/one-folder-interface.md and library-folder-interface.md, with code of its own.

export const PART = 'Lingo Craft'
export const placeOf = (_library: string, file = ''): string => (file ? `${PART}/${file}` : PART)

// The layout table in library-folder-interface.md, independently of the production table.
export const homes = {
  settings: ['review-settings', 'setting'],
  'notes/index': ['note', 'note-deletion'],
  'images/index': ['managed-asset'],
  'learning/words': ['language-entry', 'entry-save', 'word-example', 'excerpt', 'encounter'],
  'learning/exercises': ['exercise', 'review-event', 'review-retraction'],
  'learning/reading': ['reading-position'],
  'learning/speaking': ['speaking-attempt', 'recording-keep'],
  'dictionaries/index': ['dictionary', 'dictionary-style', 'dictionary-style-version'],
  'files/index': ['resource', 'asset']
} as const
export const logFolders = Object.keys(homes)
export const logFolderPattern = `(?:${logFolders.join('|')})`
export const isLog = (file: string) =>
  file.endsWith('.jsonl') && logFolders.includes(path.posix.dirname(file))
export function journal(kind: string, month: string, computer: string) {
  const home = Object.entries(homes).find(([, kinds]) =>
    (kinds as readonly string[]).includes(kind)
  )
  assert.ok(home, `the fixture needs a home for ${kind}`)
  return `${home[0]}/${month}.${computer}.jsonl`
}
const SECOND = 1000
export const DAY = 86_400_000

// 09:17 UTC: far from midnight in every time zone, so that some minutes of a test
// never reach the next date by accident, whichever date the program goes by.
const START = Date.parse('2026-12-27T09:17:00.000Z')

// The databases of these tests do not wait until the disk has everything: a program that ends
// loses nothing by that, only a power cut would, which no test can make. It halves the time.
// What the folder does to its files is flushed as in the app.
const { exec } = DatabaseSync.prototype
DatabaseSync.prototype.exec = function (sql: string) {
  exec.call(this, sql.replace(/^PRAGMA synchronous = FULL$/, 'PRAGMA synchronous = OFF'))
}

// --- repeatable randomness -------------------------------------------------

export type Random = () => number
export function randomFrom(seed: number): Random {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}
export const pick = <T>(random: Random, list: readonly T[]): T =>
  list[Math.floor(random() * list.length)]
export function shuffled<T>(random: Random, list: readonly T[]): T[] {
  const result = [...list]
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}
export function uuidFrom(random: Random): string {
  let hex = ''
  while (hex.length < 32) hex += Math.floor(random() * 16).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// --- the files as the interface page describes them --------------------------

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const LINE_KEYS = 'v,library,kind,id,format,deleted,device,change,time,data,sum'
const NOTE_KEYS =
  'v,library,id,format,counts,from,savedAt,createdAt,device,revision,titleRevision,bodyRevision,title,body,sum'

// "The first 16 hex digits of the SHA-256 of its UTF-8 bytes as written without
// ,"sum":"…", for a line without the line end."
export function withSum(value: Record<string, unknown>): string {
  const bare = JSON.stringify(value)
  return `${bare.slice(0, -1)},"sum":"${sha256(bare).slice(0, 16)}"}`
}
export function sumIsRight(text: string): boolean {
  const found = /,"sum":"([0-9a-f]{16})"\}$/.exec(text)
  return !!found && sha256(`${text.slice(0, found.index)}}`).slice(0, 16) === found[1]
}

export type Counts = Readonly<Record<string, number>>
export const covers = (counts: Counts, others: Counts): boolean =>
  Object.entries(others).every(([key, count]) => (counts[key] ?? 0) >= count)
export const sortedCounts = (counts: Counts): Counts =>
  Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
// A name for a file of another database. "A reader takes any name and learns nothing from it";
// this one only differs with the counts, so that two files of these tests do not meet.
export const nameOfCounts = (counts: Counts): string =>
  `${sha256(JSON.stringify(sortedCounts(counts))).slice(0, 20)}.json`

// Rule 7: the id of the note made of a text. "Hash the source id, ordered counts JSON, title
// and body separated by NUL with SHA-256. Use the first 128 bits as a UUID with version 8 and
// RFC variant."
export function copyIdOf(text: Pick<NoteFile, 'id' | 'counts' | 'title' | 'body'>): string {
  const { id, counts, title, body } = text
  const bytes = createHash('sha256')
    .update([id, JSON.stringify(sortedCounts(counts)), title, body].join('\0'))
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-')
}

export interface Line {
  readonly v: number
  readonly library?: string
  readonly kind: string
  readonly id: string
  readonly format: number
  readonly deleted: boolean
  readonly device: string
  readonly change: string
  readonly time: string
  readonly data: Record<string, unknown>
  readonly sum?: string
}
export type LineInput = Pick<Line, 'kind' | 'id' | 'change' | 'time' | 'data'> & Partial<Line>
// A line another computer could have written, without the line end.
export const lineText = (input: LineInput): string =>
  withSum({
    v: input.v ?? 1,
    library: input.library,
    kind: input.kind,
    id: input.id,
    format: input.format ?? 1,
    deleted: input.deleted ?? false,
    device: input.device ?? '00000000-0000-4000-a000-0000000000dd',
    change: input.change,
    time: input.time,
    data: input.data
  })

export interface NoteFile {
  readonly v: number
  readonly library?: string
  readonly id: string
  readonly format: number
  readonly counts: Counts
  readonly from: string | null
  readonly savedAt: string
  readonly createdAt: string
  readonly device: string
  readonly revision: string
  readonly titleRevision: string
  readonly bodyRevision: string
  readonly title: string
  readonly body: string
  readonly sum?: string
}
export type NoteFileInput = Pick<NoteFile, 'id' | 'counts' | 'savedAt' | 'title' | 'body'> &
  Partial<NoteFile>
export function noteFileText(input: NoteFileInput): string {
  const revision = input.revision ?? stableId(['test-revision', JSON.stringify(input)])
  return withSum({
    v: input.v ?? 1,
    library: input.library,
    id: input.id,
    format: input.format ?? 1,
    counts: sortedCounts(input.counts),
    from: input.from ?? null,
    savedAt: input.savedAt,
    createdAt: input.createdAt ?? input.savedAt,
    device: input.device ?? '00000000-0000-4000-a000-0000000000dd',
    revision,
    titleRevision: input.titleRevision ?? revision,
    bodyRevision: input.bodyRevision ?? revision,
    title: input.title,
    body: input.body
  })
}

// What another database saved going out from `base`: as every save does, it gives the file
// and each string it changed a revision of their own.
export function savedFrom(base: NoteFile, changes: Partial<NoteFile>): NoteFile {
  const next = { ...base, ...changes }
  const revision =
    changes.revision ?? stableId(['test-revision', JSON.stringify({ ...next, revision: null })])
  return {
    ...next,
    revision,
    titleRevision: next.title === base.title ? base.titleRevision : revision,
    bodyRevision: next.body === base.body ? base.bodyRevision : revision
  }
}

export interface FoundLine extends Line {
  readonly file: string
  readonly raw: string
}
export interface FoundNote extends NoteFile {
  readonly file: string
  readonly name: string
  readonly raw: string
}
export interface FolderContent {
  readonly vault: unknown
  readonly lines: readonly FoundLine[]
  readonly brokenLines: readonly { readonly file: string; readonly raw: string }[]
  readonly notes: readonly FoundNote[]
  readonly brokenNotes: readonly string[]
}

export type Tree = Map<string, { readonly bytes: Buffer; readonly modified: number }>

// Keep Buffers out of AssertionError.actual/expected: Node can expand a mismatched
// Buffer into a diff whose memory use is many times the size of the file.
export function assertBytes(
  actual: Uint8Array | null,
  expected: Uint8Array | null,
  message?: string
) {
  if (actual === expected || (actual && expected && Buffer.compare(actual, expected) === 0)) return
  let offset = 0
  if (actual && expected) {
    const common = Math.min(actual.length, expected.length)
    while (offset < common && actual[offset] === expected[offset]) offset++
  }
  const start = Math.max(0, offset - 4)
  function describe(bytes: Uint8Array | null) {
    if (bytes === null) return 'null (no file)'
    const preview = bytes.subarray(start, offset + 5)
    const hex = [...preview].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
    return bytes.length + ' bytes [' + (hex || 'no bytes') + ']'
  }
  const prefix = message ? message + ': ' : ''
  assert.fail(
    prefix +
      'first difference at byte ' +
      offset +
      ' (0-based); window starts at ' +
      start +
      '; actual ' +
      describe(actual) +
      '; expected ' +
      describe(expected)
  )
}

export function assertSomeFileBytes(
  candidates: readonly (Uint8Array | null)[],
  expected: Uint8Array,
  message: string
) {
  const candidate = candidates.find(
    (bytes) => bytes !== null && Buffer.compare(bytes, expected) === 0
  )
  assertBytes(candidate ?? candidates.find((bytes) => bytes !== null) ?? null, expected, message)
}

export async function assertFileBytes(
  file: string,
  expected: string | Uint8Array | null,
  message = file
) {
  const actual = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  assertBytes(actual, typeof expected === 'string' ? Buffer.from(expected) : expected, message)
}

export function assertTreeBytes(actual: Tree, expected: Tree) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), 'file names')
  for (const [file, wanted] of expected) {
    const found = actual.get(file)!
    assertBytes(found.bytes, wanted.bytes, file)
    assert.equal(found.modified, wanted.modified, file + ': modification time')
  }
}

export async function treeOf(directory: string, prefix = ''): Promise<Tree> {
  const result: Tree = new Map()
  let entries
  try {
    entries = await readdir(path.join(directory, prefix), { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
    throw error
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory())
      for (const [name, file] of await treeOf(directory, relative)) result.set(name, file)
    else {
      const file = path.join(directory, relative)
      result.set(relative, { bytes: await readFile(file), modified: (await stat(file)).mtimeMs })
    }
  }
  return result
}
// A name the drive ignores.
export const isTemporary = (file: string) => /^\.~.+\.tmp$/.test(path.posix.basename(file))
// The one form the program writes under, `.~<name>.<random UUID>.tmp`. Any other ignored
// name is an unknown file.
export const isOwnTemporary = (file: string) =>
  /^\.~.+\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/.test(path.posix.basename(file))
// For comparing: names and bytes; with `times` the times too.
export const printOf = (tree: Tree, times = false): Record<string, string> =>
  Object.fromEntries(
    [...tree].map(([name, file]) => [
      name,
      `${file.bytes.length}:${sha256(file.bytes)}${times ? `@${file.modified}` : ''}`
    ])
  )

// By its bytes: a broken byte can read like the character U+FFFD of the text.
export function isWhole(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString()
  return Buffer.from(text).equals(bytes) && sumIsRight(text)
}

// Everything a library has in the folder, read by the described format: that of the marker when
// no other is named. The names are those within the folder of the library. A file or line whose
// sum is right but whose form is not the described one fails here.
export async function readPart(root: string, library?: string): Promise<FolderContent> {
  const marker = await readFile(path.join(root, PART, 'vault.json'), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    }
  )
  const of = library ?? (marker && JSON.parse(marker).library)
  assert.ok(of, 'a marker, or the name of a library')
  const tree = await treeOf(path.join(root, placeOf(of)))
  const lines: FoundLine[] = []
  const brokenLines: { file: string; raw: string }[] = []
  const notes: FoundNote[] = []
  const brokenNotes: string[] = []
  const vault: unknown = marker && JSON.parse(marker)
  for (const [file, { bytes }] of tree) {
    if (isTemporary(file)) continue
    const text = bytes.toString('utf8')
    if (isLog(file))
      for (const line of bytes.toString('latin1').split('\n')) {
        if (!line) continue
        const lineBytes = Buffer.from(line, 'latin1')
        const raw = lineBytes.toString()
        if (!isWhole(lineBytes)) {
          brokenLines.push({ file, raw })
          continue
        }
        const value = JSON.parse(raw) as Line
        if (value.library !== of) continue
        assert.equal(Object.keys(value).join(), LINE_KEYS, `${file}: the keys of a line`)
        assert.equal(JSON.stringify(value), raw, `${file}: a line is plain JSON`)
        assert.equal(typeof value.data, 'object', `${file}: data is an object, not a string`)
        assert.equal(new Date(value.time).toISOString(), value.time, `${file}: the time of a line`)
        lines.push({ ...value, file, raw })
      }
    else if (/^notes\/(?!index\/)[^/]+\/[^/]+\.json$/.test(file)) {
      if (!isWhole(bytes)) {
        brokenNotes.push(file)
        continue
      }
      const value = JSON.parse(text) as NoteFile
      if (value.library !== of) continue
      const name = path.posix.basename(file)
      assert.equal(Object.keys(value).join(), NOTE_KEYS, `${file}: the keys of a note file`)
      assert.equal(
        JSON.stringify(value.counts),
        JSON.stringify(sortedCounts(value.counts)),
        `${file}: the counts are sorted`
      )
      assert.ok(value.from === null || typeof value.from === 'string', `${file}: from`)
      assert.equal(path.posix.dirname(file), `notes/${value.id}`, `${file}: lies with its note`)
      notes.push({ ...value, file, name, raw: text })
    }
  }
  return { vault, lines, brokenLines, notes, brokenNotes }
}

// The file of a text that became a note of its own stays where it is. It is known by the
// note made from it, or by the deletion of that note, whose counts cover it; equal counts
// speak for the same title and body only, of a deletion for the id made of them.
const setAside = ({ notes, lines }: FolderContent, file: FoundNote): boolean =>
  notes.some(
    (made) =>
      made.from === file.id &&
      covers(made.counts, file.counts) &&
      (!covers(file.counts, made.counts) || (made.title === file.title && made.body === file.body))
  ) ||
  lines.some(
    ({ kind, id, data }) =>
      kind === 'note-deletion' &&
      data.from === file.id &&
      covers(data.counts as Counts, file.counts) &&
      (!covers(file.counts, data.counts as Counts) || id === copyIdOf(file))
  )
// The greatest count of each key over all final deletions of the note, or null.
export function deletedCounts({ lines }: FolderContent, id: string): Counts | null {
  const found = lines.filter((line) => line.kind === 'note-deletion' && line.id === id)
  if (!found.length) return null
  const counts: Record<string, number> = {}
  for (const { data } of found)
    for (const [key, count] of Object.entries(data.counts as Counts))
      counts[key] = Math.max(counts[key] ?? 0, count)
  return counts
}
// The texts of the folder that no other file of their note goes on from, that became no note
// of their own and that no final deletion has seen: what the notes are now. The same text may
// lie under several names, so each is given once.
export function standing(content: FolderContent): FoundNote[] {
  const { notes } = content
  return notes.filter((file, place) => {
    const deleted = deletedCounts(content, file.id)
    return (
      !notes.some(
        (other, at) =>
          other.id === file.id &&
          (other.raw === file.raw
            ? at < place
            : covers(other.counts, file.counts) && !covers(file.counts, other.counts))
      ) &&
      !(deleted && covers(deleted, file.counts)) &&
      !setAside(content, file)
    )
  })
}

export const latest = (lines: readonly FoundLine[], kind: string, id: string) =>
  lines
    .filter((line) => line.kind === kind && line.id === id)
    .sort((a, b) => (a.time !== b.time ? (a.time < b.time ? -1 : 1) : a.change < b.change ? -1 : 1))
    .at(-1)

// --- note bodies -------------------------------------------------------------

export function bodyOf(text: string, blockId = 'p1', more: readonly unknown[] = []): string {
  return JSON.stringify({
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId }, content: [{ type: 'text', text }] },
        ...more
      ]
    }
  })
}
export function textOf(bodyJson: string): string {
  const content = JSON.parse(bodyJson).document.content as { content?: { text?: string }[] }[]
  return content
    .flatMap((block) => block.content ?? [])
    .map((inline) => inline.text ?? '')
    .join('')
}

// --- a computer ----------------------------------------------------------------

export class ProgramEnded extends Error {
  constructor() {
    super('The program ended here (test)')
  }
}
export type Operation = keyof FolderFiles | 'names'
// Legacy fixtures model no work time. Each pause is due at its starting instant.
export const instantPass = () => 0
export interface Point {
  readonly when: 'before' | 'after' | 'step'
  readonly what: Operation | DiskStep
  // Relative to the user's folder, with '/'.
  readonly file: string
  // Of a call: what it was given after the file.
  readonly given?: readonly unknown[]
}
const CHANGES: readonly string[] = ['append', 'writeNew', 'replace', 'remove', 'take']

export interface SeenNote {
  readonly id: string
  readonly title: string
  readonly text: string
  readonly trashed: boolean
}

type Engine = DatabaseEngine & Record<string, unknown>

export interface ComputerOptions {
  // Same library as another computer; its folder is brought first.
  readonly library?: string
  readonly root?: string
  // False: the folder is left without vault.json.
  readonly vault?: boolean
  readonly understood?: Readonly<Record<string, number>>
  readonly format?: number
}

export class Computer {
  engine!: DatabaseEngine
  folder!: Folder
  files!: FolderFiles
  notesOps!: ReturnType<typeof createNoteOperations>
  catalog!: ReturnType<typeof createNoteCatalog>
  words!: ReturnType<typeof createWordOperations>
  review!: ReturnType<typeof createReviewOperations>
  reading!: ReturnType<typeof createReadingOperations>
  resources!: ReturnType<typeof createResourceOperations>
  dictionaries!: ReturnType<typeof createDictionaryOperations>
  speaking!: ReturnType<typeof createSpeakingOperations>
  images!: ReturnType<typeof attachmentOperations>
  tasks!: ReturnType<typeof createTaskOperations>

  // How far the clock of this computer is from the clock of the world.
  skew = 0
  // Every call and step on the disk since the last `forget`.
  readonly points: Point[] = []
  // Called at each point; may throw, change files, or use the app. For a 'step' it
  // must do its work at once: nobody waits for it there.
  at: ((point: Point) => void | Promise<void>) | null = null
  // Called at each point before `at`; it only looks.
  watching: (() => void) | null = null
  // While set, every transaction is refused (a database that cannot be written).
  refuse = false
  refused = 0
  // What transactions of the app ended with.
  readonly failures: unknown[] = []
  private readonly broken: string[] = []
  // The program ended (test); nothing more reaches the disk or the database.
  ended = false

  constructor(
    readonly world: World,
    readonly name: string,
    readonly directory: string,
    readonly deviceId: string,
    public root: string
  ) {}

  get databaseFile() {
    return path.join(this.directory, 'library.sqlite')
  }
  get libraryId() {
    return this.engine.status.libraryId
  }
  get id() {
    return computerId(this.engine)
  }
  readonly now = () => new Date(this.world.time + this.skew)

  async open(
    understood?: Readonly<Record<string, number>>,
    library?: string,
    format?: number
  ): Promise<void> {
    this.ended = false
    this.refuse = false
    this.at = null
    const engine = (await openEngine({
      file: this.databaseFile,
      deviceId: this.deviceId,
      backupDirectory: path.join(this.directory, 'backups'),
      now: this.now,
      ...(format === undefined ? {} : { migrations: migrations.slice(0, format) }),
      ...(library ? { newLibraryId: library } : {})
    })) as Engine
    // Every way into the database can be refused, whatever else the engine offers.
    for (const [key, value] of Object.entries(engine))
      if (typeof value === 'function' && key !== 'close' && key !== 'backup')
        (engine as Record<string, unknown>)[key] = (...args: unknown[]) => {
          if (this.refuse) {
            this.refused++
            throw new Error('The database cannot be written (test)')
          }
          try {
            return Reflect.apply(value as (...values: unknown[]) => unknown, engine, args)
          } catch (error) {
            this.failures.push(error)
            throw error
          }
        }
    this.engine = engine
    const deps = { newId: this.world.newId, now: this.now }
    this.notesOps = createNoteOperations({
      store: createNoteStore(engine),
      ...deps,
      requestBudget: defaultNoteBudgets.request,
      bodyBudget: defaultNoteBudgets.body
    })
    this.catalog = createNoteCatalog({
      store: createCatalogStore(engine),
      ...deps,
      isEditing: this.notesOps.isEditing
    })
    this.words = createWordOperations({ store: createWordsStore(engine), ...deps, stableId })
    this.review = createReviewOperations({ store: createReviewStore(engine), ...deps, stableId })
    this.reading = createReadingOperations({ store: createReadingStore(engine), ...deps })
    this.resources = createResourceOperations({ store: createResourceStore(engine), ...deps })
    this.dictionaries = createDictionaryOperations({
      store: createDictionaryStore(engine),
      ...deps
    })
    this.speaking = createSpeakingOperations({ store: createSpeakingStore(engine), ...deps })
    this.images = attachmentOperations(engine)
    this.tasks = createTaskOperations({ store: createTaskStore(engine), ...deps })
    this.files = this.watched()
    this.folder = this.folderAt(this.root, understood)
  }

  folderAt(root: string, understood?: Readonly<Record<string, number>>): Folder {
    return createFolder({
      elapsed: instantPass,
      files: this.files,
      images: path.join(this.directory, 'objects'),
      root,
      store: createFolderStore(this.engine, {
        newId: this.world.newId,
        now: this.now,
        ...(understood ? { understood } : {})
      }),
      now: this.now
    })
  }

  // The real files of the disk; around each call and at each step a test can look,
  // change something or end the program. These promises of the design are watched at every
  // call of every test (rules 9 and 10, L6):
  // - no file is changed, read or listed but the marker and those in the folder of this library;
  // - `writeNew` is for the marker alone, and no copy ever goes into the name of a note;
  // - a note file is written, replaced and removed under names of this database only; at another
  //   name `replace` may only verify and flush the same text;
  // - what is written under a name goes on from everything that was ever tried under it and
  //   from the bytes that lie there, which are a whole text of this note.
  private watched(): FolderFiles {
    const relative = (file: string) => {
      const inside = path.relative(this.root, file)
      return inside.split(path.sep).join('/')
    }
    const reach = (point: Point): void | Promise<void> => {
      if (this.ended) throw new ProgramEnded()
      if (point.when === 'step' && isMovePublication(point.what) && isNoteFile(point.file))
        this.broken.push(`a copy went into the name of a note: ${point.file}`)
      this.points.push(point)
      this.watching?.()
      return this.at?.(point)
    }
    const real = createDiskFiles((what, file) => {
      void reach({ when: 'step', what, file: relative(file) })
    })
    const around =
      <A extends [string, ...unknown[]], R>(what: Operation, call: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        const file = relative(args[0])
        // The path below the folder of the user, which can be another one than `root`.
        const inside = file.includes(PART) ? file.slice(file.indexOf(PART)) : ''
        const way =
          (what === 'names' && path.resolve(args[0]) === path.join(this.directory, 'objects')) ||
          (what === 'list' && ['', PART].includes(inside))
        if (
          !way &&
          inside !== this.place('vault.json') &&
          !`${inside}/`.startsWith(`${this.place()}/`)
        )
          this.broken.push(`${what} outside the folder of the library: ${file}`)
        const note = isNoteFile(file)
        if (what === 'remove' && !note && !isOwnTemporary(file))
          this.broken.push(`a file was removed that no rule names: ${file}`)
        if (what === 'writeNew' && file !== `${PART}/vault.json`)
          this.broken.push(`written with writeNew, which is for the marker alone: ${file}`)
        if (
          what === 'replace' &&
          !note &&
          file !== `${PART}/vault.json` &&
          !/\/(images|recordings|read-aloud|dictionaries|files)\//.test(file)
        )
          this.broken.push(`replaced, and no note file: ${file}`)
        if (note && what === 'remove') {
          const owner = this.world.names.get(path.posix.basename(file))
          if (owner?.by !== this.id)
            this.broken.push(`removed under the name of another database: ${file}`)
        }
        await reach({ when: 'before', what, file, given: args.slice(1) })
        const result = await call(...args)
        await reach({ when: 'after', what, file })
        return result
      }
    return {
      names: around('names', (directory: string) => real.names(directory)),
      list: around('list', real.list),
      read: around('read', real.read),
      append: around('append', real.append),
      writeNew: around('writeNew', real.writeNew),
      replace: around('replace', (file: string, bytes: Uint8Array, may) =>
        !isNoteFile(relative(file))
          ? real.replace(file, bytes, may)
          : this.replacing(relative(file), bytes, may, (asking) =>
              real.replace(file, bytes, asking)
            )
      ),
      remove: around('remove', real.remove),
      take: around('take', real.take)
    } satisfies FolderFiles
  }
  private async replacing(
    file: string,
    bytes: Uint8Array,
    may: (actual: Uint8Array | null) => boolean,
    call: (may: (actual: Uint8Array | null) => boolean) => Promise<boolean>
  ): Promise<boolean> {
    const next = wholeNote(bytes)
    const [, id, name] = /\/notes\/([^/]+)\/([^/]+)$/.exec(file) ?? []
    const by = this.world.names.get(name ?? '')?.by
    const there = path.join(this.root, file)
    if (by !== this.id && existsSync(there) && readFileSync(there).equals(bytes)) {
      // The text lies whole under a name that is not of this database: it is flushed there.
      let same = true
      const done = await call((actual) => {
        same = !!actual && Buffer.from(actual).equals(bytes)
        return may(actual)
      })
      if (done && !same) this.broken.push(`replaced under the name of another database: ${file}`)
      return done
    }
    if (by && by !== this.id)
      this.broken.push(`replaced under the name of another database: ${file}`)
    if (!next || next.id !== id || !/^[0-9a-f-]{36}\.json$/.test(name ?? ''))
      this.broken.push(`no whole text of its note, or no name of a line of edits: ${file}`)
    else {
      const owner = this.world.names.get(name) ?? { by: this.id, tried: [] }
      this.world.names.set(name, owner)
      if (owner.tried.some((counts) => !covers(next.counts, counts)))
        this.broken.push(`does not go on from what was tried under this name: ${file}`)
      owner.tried.push(next.counts)
    }
    let allowed: Uint8Array | null = null
    const done = await call((actual) => {
      const answer = may(actual)
      allowed = answer ? actual : null
      return answer
    })
    // Typed anew: the callback above may have set it.
    const over = allowed as Uint8Array | null
    if (!done || !over || Buffer.from(over).equals(bytes)) return done
    const before = wholeNote(over)
    if (!before || before.id !== id || !next || !covers(next.counts, before.counts))
      this.broken.push(`took the place of what it does not go on from: ${file}`)
    return done
  }
  promisesKept() {
    assert.deepEqual(this.broken, [], `${this.name}: what may be changed in the folder`)
  }

  // The end of the program: nothing more reaches the disk or the database.
  end(): never {
    this.ended = true
    this.engine.close()
    throw new ProgramEnded()
  }
  // Ends at the point with this number, counted from now.
  endAt(number: number) {
    let count = 0
    this.at = () => {
      if (count++ === number) this.end()
    }
  }
  // A pass that may be cut by the end of the program; true if it was.
  async passToTheEnd(): Promise<boolean> {
    try {
      await this.folder.pass()
    } catch (error) {
      if (!this.ended) throw error
    }
    if (!this.ended) this.at = null
    return this.ended
  }
  close() {
    this.engine?.close()
  }
  async restart(understood?: Readonly<Record<string, number>>) {
    this.close()
    await this.open(understood)
  }

  async pass(options?: { readonly full?: boolean }): Promise<PassReport> {
    const report = await this.folder.pass(options)
    assert.equal(report.state, 'ours', `${this.name}: the folder is this library's`)
    return report
  }

  // --- what the user does; every act is one second later than the one before ---

  get caller() {
    return { libraryId: this.libraryId, deviceId: this.deviceId }
  }
  submit(useCase: 'notes.create' | 'notes.update', input: Record<string, unknown>): NoteSaveResult {
    this.world.tick()
    return this.notesOps.submit(
      { source: 'ui', ...this.caller },
      {
        contractVersion: 1,
        libraryId: this.libraryId,
        requestId: this.world.newId(),
        useCase,
        useCaseVersion: 1,
        input: { contractVersion: 1, libraryId: this.libraryId, ...input }
      }
    )
  }
  createNote(title: string, text: string, more: readonly unknown[] = []): string {
    const result = this.submit('notes.create', { title, bodyJson: bodyOf(text, 'p1', more) })
    assert.ok(result.kind === 'committed', JSON.stringify(result))
    return result.noteId
  }
  noteNow(noteId: string) {
    const found = this.catalog.details(noteId)
    assert.ok(found.kind === 'found', `${this.name}: note ${noteId} is there`)
    return found
  }
  tryEdit(noteId: string, text: string): NoteSaveResult {
    const { note } = this.noteNow(noteId)
    const more = JSON.parse(note.bodyJson).document.content.slice(1) as unknown[]
    return this.submit('notes.update', {
      noteId,
      changes: { body: { expectedRevision: note.bodyRevision, json: bodyOf(text, 'p1', more) } }
    })
  }
  editNote(noteId: string, text: string) {
    const result = this.tryEdit(noteId, text)
    assert.equal(result.kind, 'committed', `${this.name}: ${JSON.stringify(result)}`)
  }
  renameNote(noteId: string, title: string) {
    const { note } = this.noteNow(noteId)
    const result = this.submit('notes.update', {
      noteId,
      changes: { title: { expectedRevision: note.titleRevision, value: title } }
    })
    assert.equal(result.kind, 'committed', `${this.name}: ${JSON.stringify(result)}`)
  }
  tryLife(noteId: string, deleted: boolean, revision = this.noteNow(noteId).note.revision) {
    this.world.tick()
    return this.catalog.life(this.deviceId, {
      requestId: this.world.newId(),
      noteId,
      revision,
      deleted
    })
  }
  trashNote(noteId: string) {
    const result = this.tryLife(noteId, true)
    assert.ok(result.ok, JSON.stringify(result))
  }
  restoreNote(noteId: string) {
    const result = this.tryLife(noteId, false)
    assert.ok(result.ok, JSON.stringify(result))
  }
  tryPurge(noteId: string, revision = this.noteNow(noteId).note.revision) {
    this.world.tick()
    return this.catalog.purge(this.deviceId, { requestId: this.world.newId(), noteId, revision })
  }
  // Deleted for good, from wherever it is.
  purgeNote(noteId: string) {
    if (!this.noteNow(noteId).deleted) this.trashNote(noteId)
    assert.deepEqual(this.tryPurge(noteId), { ok: true, noteId })
  }
  // Every note the user can find, active or in the trash.
  notes(): SeenNote[] {
    const result: SeenNote[] = []
    for (const trash of [false, true]) {
      let cursor: { updatedAt: string; noteId: string } | undefined
      for (;;) {
        const page = this.catalog.browse({ trash, ...(cursor ? { cursor } : {}) })
        assert.ok(page.kind === 'found', JSON.stringify(page))
        for (const { noteId, title } of page.notes)
          result.push({
            id: noteId,
            title,
            text: textOf(this.noteNow(noteId).note.bodyJson),
            trashed: trash
          })
        if (!page.next) break
        cursor = page.next
      }
    }
    return result.sort((a, b) => (a.id < b.id ? -1 : 1))
  }
  texts(trashed?: boolean): string[] {
    return this.notes()
      .filter((note) => trashed === undefined || note.trashed === trashed)
      .map((note) => note.text)
      .sort()
  }

  saveWord(headword: string, sourceId: number | null = null, excerpt?: unknown): string {
    this.world.tick()
    const result = this.words.save(this.caller, {
      requestId: this.world.newId(),
      entry: {
        language: 'ja',
        headword,
        reading: headword,
        source: sourceId === null ? null : { kind: 'jmdict', sourceId, packDigest: 'a'.repeat(64) }
      },
      ...(excerpt ? { excerpt } : {})
    })
    assert.ok(result.kind === 'saved', JSON.stringify(result))
    return result.entryId
  }
  saveExample(entryId: string, ja: string): string {
    this.world.tick()
    const result = this.words.saveExamples(this.caller, {
      requestId: this.world.newId(),
      target: { kind: 'entry', entryId },
      addToWords: false,
      model: 'test-model',
      examples: [{ ja, reading: null, zh: null, edited: false }]
    })
    assert.ok(result.ok && result.exampleIds.length === 1, JSON.stringify(result))
    return result.exampleIds[0]
  }
  deleteExample(id: string) {
    this.world.tick()
    assert.deepEqual(this.words.deleteExample(this.caller, id), { ok: true })
  }
  unsaveWord(entryId: string) {
    this.world.tick()
    assert.deepEqual(this.words.unsave(this.caller, entryId), { kind: 'removed' })
  }
  wordExamples(entryId: string): string[] {
    return (this.words.detail(entryId)?.examples ?? []).map((example) => example.ja).sort()
  }
  headwords(): string[] {
    return this.words
      .list()
      .map((word) => word.headword)
      .sort()
  }

  setLimit(limit: number) {
    this.world.tick()
    assert.deepEqual(this.review.settings(this.caller, limit), { ok: true })
  }
  limit(): number {
    return this.review.queue({ dayStart: this.world.dayStart }).counts.newLimit
  }
  answer(
    entryId: string,
    rating: 1 | 2 | 3 | 4,
    { sequence = 1, meaning = 'meaning' }: { sequence?: number; meaning?: string } = {}
  ) {
    this.world.tick()
    const sessionId = this.world.newId()
    const headword = this.words.detail(entryId)!.headword
    const result = this.review.answer(this.caller, {
      requestId: this.world.newId(),
      entryId,
      rating,
      kind: 'recognition',
      prompt: {
        version: 2,
        kind: 'recognition',
        example: null,
        headword,
        reading: headword,
        meanings: [meaning]
      },
      response: {
        sessionId,
        sequence,
        dayStart: this.world.dayStart,
        dayEnd: new Date(Date.parse(this.world.dayStart) + DAY).toISOString()
      }
    })
    assert.ok(result.kind === 'answered', JSON.stringify(result))
    return { eventId: result.eventId as string, sessionId }
  }
  undo(given: { eventId: string; sessionId: string }) {
    this.world.tick()
    const result = this.review.undo(this.caller, { requestId: this.world.newId(), ...given })
    assert.ok(result.ok, JSON.stringify(result))
  }
  answersCounted(): number {
    const days = Array.from({ length: 12 }, (_, index) => {
      const start = Date.parse(this.world.dayStart) + (index - 6) * DAY
      return {
        date: String(index),
        start: new Date(start).toISOString(),
        end: new Date(start + DAY).toISOString()
      }
    })
    return this.review.stats({ days }).days.reduce((sum, day) => sum + day.reviews, 0)
  }

  addDictionary(title: string): string {
    this.world.tick()
    const digest = sha256(this.world.newId())
    const result = this.dictionaries.register(this.deviceId, {
      title,
      files: [{ role: 'mdx', digest, size: 10, name: `${title}.mdx` }]
    })
    assert.ok(result.kind === 'registered', JSON.stringify(result))
    return result.record.id
  }
  changeDictionary(change: Record<string, unknown>) {
    this.world.tick()
    const result = this.dictionaries.change(this.deviceId, change)
    assert.equal(result.kind, 'changed', JSON.stringify(result))
  }
  purgeDictionary(id: string) {
    this.changeDictionary({ kind: 'trash', id })
    this.world.tick()
    assert.deepEqual(this.dictionaries.purge(this.deviceId, { id }), { kind: 'purged' })
  }
  dictionaryTitles(): string[] {
    return this.dictionaries.list().map((dictionary) => dictionary.title)
  }
  saveLook(id: string, changes: Partial<DictionaryStyle>): string {
    this.world.tick()
    const now = this.dictionaries.styleOf({ id })
    assert.ok(now.kind === 'found')
    const result = this.dictionaries.saveStyle(this.deviceId, {
      id,
      style: { ...DEFAULT_DICTIONARY_STYLE, mode: 'custom', ...changes },
      expectedRevision: now.revision
    })
    assert.ok(result.kind === 'saved', JSON.stringify(result))
    return result.revision
  }
  // Decision 23: make a real format-2 record through import, with its own bytes.
  async addMaterial(name: string, size = 1234, bytes = Buffer.alloc(size, 0x61)) {
    this.world.tick()
    const { expectImport, picked, quietProgress, usingFiles } =
      await import('./library-files-support')
    const source = await picked(this, name, bytes)
    const asset = await usingFiles(this, async ({ imports }) =>
      expectImport(this, await imports.start([{ source }], quietProgress), source, bytes)
    )
    assert.ok(asset.fingerprint)
    return { ...asset, edition: asset.fingerprint }
  }
  async readTo(resourceId: string, page: number) {
    this.world.tick()
    const { usingFiles } = await import('./library-files-support')
    const asset = this.resources.list().find((one) => one.resourceId === resourceId)
    assert.ok(asset?.fingerprint)
    const edition = asset.fingerprint
    await usingFiles(this, async ({ bridge }) => {
      assert.deepEqual(await bridge.savePosition(resourceId, { kind: 'pdf-page', page }, edition), {
        ok: true
      })
    })
  }
  addImage(name = 'picture.png'): Record<string, unknown> {
    this.world.tick()
    const assetId = this.world.newId()
    const revision = sha256(assetId)
    this.images.register({
      assetId,
      revision,
      mime: 'image/png',
      size: 100,
      width: 10,
      height: 10,
      name
    })
    return {
      type: 'managedMedia',
      attrs: {
        blockId: `media-${assetId}`,
        mediaKind: 'image',
        asset: { libraryId: this.libraryId, assetId, revision },
        alt: '',
        title: name
      }
    }
  }
  speak(text: string, outcome?: Parameters<Computer['speaking']['finish']>[2], source?: unknown) {
    this.world.tick()
    const id = this.world.newId()
    const begun = this.speaking.begin(this.deviceId, {
      id,
      text,
      language: 'ja-JP',
      durationMs: 1500,
      digest: recordingDigest,
      ...(source ? { source } : {})
    })
    assert.equal(begun.kind, 'created', JSON.stringify(begun))
    if (outcome) {
      this.world.tick()
      assert.ok(this.speaking.finish(this.deviceId, id, outcome))
    }
    return id
  }

  // --- what the user sees ------------------------------------------------------

  sql<T = Record<string, unknown>>(query: string, ...params: (string | number)[]): T[] {
    return this.engine.transaction((db) =>
      db
        .prepare(query)
        .all(...params)
        .map((row) => ({ ...row }))
    ) as T[]
  }

  // Everything the pages show, and of the records that are not deleted the time and
  // the id of the last change. Two computers with the same data give the same.
  look() {
    const skew = this.skew
    this.skew = 0
    try {
      const notes = this.notes().map((seen) => {
        const { note } = this.noteNow(seen.id)
        const [times] = this.sql('SELECT created_at, updated_at FROM notes WHERE id = ?', seen.id)
        return {
          ...seen,
          bodyJson: note.bodyJson,
          titleRevision: note.titleRevision,
          bodyRevision: note.bodyRevision,
          ...times
        }
      })
      const dictionaries = this.dictionaries.list()
      const resources = this.resources.list()
      const spoken = this.sql<{ target_text: string }>(
        'SELECT DISTINCT target_text FROM speaking_attempts WHERE deleted = 0 ORDER BY 1'
      )
      const changes = Object.fromEntries(
        TABLES.map((table) => [
          table,
          this.sql(
            `SELECT id, change_id, updated_at, device_id FROM ${table} WHERE deleted = 0 ORDER BY id`
          )
        ])
      )
      const days = Array.from({ length: 5 }, (_, index) => {
        const start = Date.parse(this.world.dayStart) + (index - 3) * DAY
        return {
          date: String(index),
          start: new Date(start).toISOString(),
          end: new Date(start + DAY).toISOString()
        }
      })
      return JSON.parse(
        JSON.stringify({
          notes,
          words: this.words.list().map((word) => this.words.detail(word.entryId)),
          excerpts: this.words.excerpts(),
          queue: this.review.queue({ dayStart: this.world.dayStart, scan: true }),
          stats: this.review.stats({ days }),
          weak: this.review.weak({ limit: 50 }),
          dictionaries,
          looks: dictionaries.map(({ id }) => {
            const found = this.dictionaries.styleOf({ id })
            return found.kind === 'found'
              ? {
                  ...found,
                  earlier: found.versions.map(({ revision }) =>
                    this.dictionaries.styleVersion({ id, revision })
                  )
                }
              : found
          }),
          resources,
          positions: resources.map(({ resourceId }) => this.reading.position(resourceId)),
          images: this.images.list(),
          spoken: spoken.map(({ target_text }) => this.speaking.list(target_text, 'ja-JP', 50)),
          changes
        })
      ) as Record<string, unknown>
    } finally {
      this.skew = skew
    }
  }

  // --- the folder of this computer -----------------------------------------------

  // The marker, or a file in the folder of this library: as `points` and trees name it, and on
  // the disk.
  place(file = '') {
    return placeOf(this.libraryId, file)
  }
  part(file = '') {
    return path.join(this.root, ...this.place(file).split('/'))
  }
  content() {
    return readPart(this.root, this.libraryId)
  }
  async noteFiles(noteId: string): Promise<FoundNote[]> {
    return (await this.content()).notes.filter((note) => note.id === noteId)
  }
  // The file of what the note is now. Beside it may lie files of older lines of edits, of
  // other databases, and of texts that became notes of their own.
  async currentFile(noteId: string): Promise<FoundNote> {
    const files = standing(await this.content()).filter((note) => note.id === noteId)
    assert.equal(files.length, 1, `${this.name}: in rest one text for the note`)
    return files[0]
  }
  onlyNoteFile(noteId: string): Promise<FoundNote> {
    return this.currentFile(noteId)
  }
  // The file that holds this text of the note.
  async fileWith(noteId: string, text: string): Promise<FoundNote> {
    const file = (await this.noteFiles(noteId)).find(({ body }) => textOf(body) === text)
    assert.ok(file, `${this.name}: a file of the note holds: ${text}`)
    return file
  }
  // The names of files that this database wrote for the note and that lie there.
  async ownFiles(noteId: string): Promise<string[]> {
    return [...(await this.tree()).keys()].filter(
      (file) =>
        file.startsWith(this.place(`notes/${noteId}/`)) &&
        this.world.names.get(path.posix.basename(file))?.by === this.id
    )
  }
  tree() {
    return treeOf(this.root)
  }
  forget() {
    this.points.length = 0
  }
  changed(what?: Operation): Point[] {
    return this.points.filter(
      (point) =>
        point.when === 'before' && (what ? point.what === what : CHANGES.includes(point.what))
    )
  }
}

const TABLES = [
  'resources',
  'assets',
  'reading_positions',
  'dictionaries',
  'dictionary_styles',
  'language_entries',
  'entry_saves',
  'excerpts',
  'encounters',
  'exercises',
  'review_events',
  'review_retractions',
  'review_settings',
  'speaking_attempts',
  'word_examples',
  'managed_assets'
] as const

// --- writing files as somebody else ---------------------------------------------

export async function put(file: string, content: string | Uint8Array, modified?: Date) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
  if (modified) await utimes(file, modified, modified)
}

// --- the drive --------------------------------------------------------------------

export interface DriveChange {
  readonly file: string
  readonly to: 'a' | 'b' | 'both'
  readonly remove: boolean
}

// The drive between two folders. It knows what was the same on both sides last, so
// it carries a removal as a removal and a new file as a new file. Two different
// changes of one file become a "conflicted copy", as Dropbox makes them. Files with
// the ignored name stay where they are.
export class Drive {
  private readonly base = new Map<string, string>()
  constructor(
    readonly a: string,
    readonly b: string
  ) {}
  private async sides() {
    const read = async (root: string) => {
      const files = new Map<string, { hash: string; modified: number; bytes: Buffer }>()
      for (const [name, file] of await treeOf(root))
        if (!isTemporary(name)) files.set(name, { ...file, hash: sha256(file.bytes) })
      return files
    }
    return { a: await read(this.a), b: await read(this.b) }
  }
  async pending(): Promise<DriveChange[]> {
    const { a, b } = await this.sides()
    const changes: DriveChange[] = []
    for (const file of [...new Set([...a.keys(), ...b.keys(), ...this.base.keys()])].sort()) {
      const [left, right, base] = [a.get(file)?.hash, b.get(file)?.hash, this.base.get(file)]
      if (left === right) {
        if (left === undefined) this.base.delete(file)
        else this.base.set(file, left)
      } else if (left === base) changes.push({ file, to: 'a', remove: right === undefined })
      else if (right === base) changes.push({ file, to: 'b', remove: left === undefined })
      else if (left === undefined) changes.push({ file, to: 'a', remove: false })
      else if (right === undefined) changes.push({ file, to: 'b', remove: false })
      else changes.push({ file, to: 'both', remove: false })
    }
    return changes
  }
  // Carries what `choose` takes of the waiting changes, in the order it gives.
  async deliver(
    choose: (changes: DriveChange[]) => readonly DriveChange[] = (changes) => changes
  ): Promise<number> {
    const chosen = choose(await this.pending())
    for (const change of chosen) await this.carry(change)
    return chosen.length
  }
  private async carry({ file, to, remove }: DriveChange) {
    const [source, target] = to === 'a' ? [this.b, this.a] : [this.a, this.b]
    const [from, into] = [path.join(source, file), path.join(target, file)]
    if (remove) {
      await rm(into)
      // A folder that became empty goes too.
      const root = to === 'a' ? this.a : this.b
      for (let above = path.dirname(into); above !== root; above = path.dirname(above)) {
        if ((await readdir(above)).length) break
        await rmdir(above)
      }
      this.base.delete(file)
      return
    }
    if (to === 'both') {
      const extension = path.posix.extname(file)
      const other = `${file.slice(0, -extension.length)} (conflicted copy)${extension}`
      const second = await readFile(path.join(this.b, file))
      for (const root of [this.a, this.b]) await put(path.join(root, other), second)
      this.base.set(other, sha256(second))
    }
    const { mtime } = await stat(from)
    const bytes = await readFile(from)
    await put(into, bytes, mtime)
    this.base.set(file, sha256(bytes))
  }
}

// --- the world ----------------------------------------------------------------------

export class World {
  time = START
  // Every name a note file was tried under: the database that did it, and the counts of all
  // texts it tried there.
  readonly names = new Map<string, { readonly by: string; readonly tried: Counts[] }>()
  readonly random: Random
  readonly newId: () => string
  readonly computers: Computer[] = []
  constructor(
    readonly directory: string,
    seed: number
  ) {
    this.random = randomFrom(seed)
    const ids = randomFrom(seed ^ 0x5bd1e995)
    this.newId = () => uuidFrom(ids)
  }
  tick(milliseconds = SECOND) {
    this.time += milliseconds
  }
  get dayStart() {
    return `${new Date(this.time).toISOString().slice(0, 10)}T00:00:00.000Z`
  }
  iso(offset = 0) {
    return new Date(this.time + offset).toISOString()
  }

  async computer(name: string, options: ComputerOptions = {}): Promise<Computer> {
    const directory = path.join(this.directory, name)
    const root = options.root ?? path.join(directory, 'cloud')
    await mkdir(root, { recursive: true })
    const computer = new Computer(this, name, directory, this.newId(), root)
    this.computers.push(computer)
    await computer.open(options.understood, options.library, options.format)
    if (options.vault !== false && !(await treeOf(root)).has(`${PART}/vault.json`))
      assert.equal(
        await startVault(computer.files, root, computer.libraryId),
        true,
        'a new folder can be started'
      )
    computer.forget()
    return computer
  }
  // Another computer of the same library, with a copy of the folder as it is now.
  async join(
    from: Computer,
    name: string,
    options: Omit<ComputerOptions, 'library' | 'root'> = {}
  ): Promise<Computer> {
    const root = path.join(this.directory, name, 'cloud')
    await copyFolder(from.root, root)
    return this.computer(name, { ...options, library: from.libraryId, root })
  }
  async pair(prepare?: (a: Computer) => void) {
    const a = await this.computer('A')
    prepare?.(a)
    await a.pass()
    const drive = new Drive(a.root, path.join(this.directory, 'B', 'cloud'))
    const b = await this.join(a, 'B')
    await b.pass()
    await rest(drive, a, b)
    return { a, b, drive }
  }
}

export async function copyFolder(from: string, to: string) {
  await mkdir(to, { recursive: true })
  for (const [name, file] of await treeOf(from))
    await put(path.join(to, name), file.bytes, new Date(file.modified))
}

let worlds = 0
export async function withWorld<T>(run: (world: World) => Promise<T>, seed?: number): Promise<T> {
  const directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'lingo-craft-one-folder-'))
  const world = new World(directory, seed ?? ++worlds)
  try {
    const result = await run(world)
    for (const computer of world.computers) computer.promisesKept()
    return result
  } finally {
    for (const computer of world.computers) computer.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

// Passes until nothing waits. Where damaged or unread bytes lie under a name, the pass that
// meets them writes nothing there, and the text goes in the next one (rule 9).
export async function settle(computer: Computer, most = 4): Promise<PassReport[]> {
  const reports: PassReport[] = []
  for (let time = 0; time < most; time++) {
    reports.push(await computer.pass())
    if (!reports.at(-1)!.waiting) return reports
  }
  return assert.fail(`${computer.name}: something still waits after ${most} passes`)
}

// Everything is delivered and every computer looks at its folder, again and again,
// until nothing changes any more. That this comes is part of what is tested.
export async function rest(drive: Drive, ...computers: Computer[]): Promise<void> {
  const print = async () =>
    JSON.stringify(
      await Promise.all(computers.map(async (computer) => printOf(await computer.tree())))
    )
  let waits: string[] = []
  for (let round = 0; round < 15; round++) {
    const before = await print()
    let moved = await drive.deliver()
    waits = []
    for (const computer of computers) {
      if ((await computer.pass()).waiting) waits.push(computer.name)
      moved += await drive.deliver()
    }
    if (!moved && !waits.length && (await print()) === before) return
  }
  assert.deepEqual(waits, [], 'nothing waits when the folder is open')
  assert.fail('The computers never come to rest: they keep changing the folder')
}

export function sameEverywhere(...computers: Computer[]) {
  const [first, ...others] = computers
  for (const other of others)
    assert.deepEqual(other.look(), first.look(), `${other.name} shows the same as ${first.name}`)
}

// A database made anew from a copy of this folder.
export async function rebuilt(from: Computer, name: string): Promise<Computer> {
  const computer = await from.world.join(from, name)
  await computer.pass()
  return computer
}

// What the folder must hold when nothing waits: a database built from it alone shows
// all that this computer shows, and what a note is now lies there as one text.
export async function folderHoldsAll(computer: Computer, name: string): Promise<void> {
  const other = await rebuilt(computer, name)
  assert.deepEqual(other.look(), computer.look(), `${computer.name}: the folder alone holds all`)
  assert.deepEqual(
    standing(await computer.content())
      .map((note) => note.id)
      .sort(),
    computer
      .notes()
      .map((note) => note.id)
      .sort(),
    `${computer.name}: one text for each note`
  )
  other.close()
}

// What one computer has when nothing more ever comes: these texts, each in one note and in
// a file of its folder, and a database built from that folder alone has them too.
let alone = 0
export async function holdsAlone(computer: Computer, ...texts: string[]): Promise<void> {
  const wanted = [...texts].sort()
  assert.deepEqual(computer.texts(), wanted, `${computer.name} by itself: each text once`)
  const bodies = standing(await computer.content()).map(({ body }) => textOf(body))
  assert.deepEqual(bodies.sort(), wanted, `${computer.name}: each text is a file in its folder`)
  const other = await rebuilt(computer, `alone ${++alone}`)
  assert.deepEqual(other.texts(), wanted, `built from the folder of ${computer.name} alone`)
  assert.deepEqual(other.look(), computer.look(), `${computer.name}: the folder alone holds all`)
  other.close()
}

const seen = (computer: Computer) =>
  computer.notes().map(({ id, text, trashed }) => ({ id, text, trashed }))
const inOrder = <T extends { id: string }>(list: T[]) => list.sort((x, y) => (x.id < y.id ? -1 : 1))

// Both computers show two notes: the first keeps its id with `stays`; the other text
// is a note of its own, active, the same one on both.
export function twoNotes(
  id: string,
  stays: string,
  other: string,
  ...computers: Computer[]
): string {
  const copy = computers[0].notes().find((note) => note.id !== id)
  assert.ok(copy, `${computers[0].name}: the other text is a note: ${other}`)
  for (const computer of computers)
    assert.deepEqual(
      seen(computer),
      inOrder([
        { id, text: stays, trashed: false },
        { id: copy.id, text: other, trashed: false }
      ]),
      `${computer.name}: both texts, each once`
    )
  return copy.id
}

// Nothing of the note is left: no page, no history, no reference, no receipt, no file.
export async function gone(computer: Computer, id: string, ...texts: string[]) {
  const { name } = computer
  assert.equal(computer.catalog.details(id).kind, 'missing', `${name}: no page shows it`)
  assert.ok(!computer.notes().some((note) => note.id === id), `${name}: in no list`)
  assert.equal(computer.notesOps.read(id).kind, 'missing')
  for (const [table, column] of [
    ['note_revisions', 'note_id'],
    ['note_references', 'note_id'],
    ['note_revision_references', 'note_id'],
    ['sync_conflicts', 'copy_id'],
    ['sync_conflicts', 'entity_id']
  ])
    assert.deepEqual(
      computer.sql(`SELECT * FROM ${table} WHERE ${column} = ?`, id),
      [],
      `${name}: ${table}`
    )
  for (const text of texts) {
    assert.deepEqual(
      computer.sql(
        `SELECT request_key FROM operation_receipts
         WHERE instr(intent, ?) > 0 OR instr(result_json, ?) > 0`,
        text,
        text
      ),
      [],
      `${name}: no receipt keeps "${text}"`
    )
    assert.deepEqual(
      computer.sql('SELECT id FROM notes WHERE instr(body_json, ?) > 0', text),
      [],
      `${name}: no row keeps "${text}"`
    )
  }
  // Files of other databases stay, and the one of a text that became a note of its own.
  const files = standing(await computer.content()).filter((note) => note.id === id)
  assert.deepEqual(files, [], `${name}: no file of a text that is not deleted`)
}
// The text that a deletion had not seen: an active note of its own, with no line of the trash.
export async function kept(computer: Computer, id: string, text: string) {
  const [saved, ...more] = others(computer)
  assert.deepEqual([saved?.text, saved?.trashed, more], [text, false, []], computer.name)
  assert.notEqual(saved.id, id)
  const { lines } = await computer.content()
  assert.deepEqual(
    lines.filter((line) => line.id === saved.id),
    [],
    `${computer.name}: no line of the trash speaks of it`
  )
  assert.equal((await computer.currentFile(saved.id)).from, id)
  return saved
}
// All but the note that is there in every test of a deletion.
export const others = (computer: Computer) =>
  computer.notes().filter((note) => note.text !== '他の本文')

// Runs `scenario` again and again, the program ending one point later each time,
// until it gets through. Returns how many points there were.
export async function atEveryEnd(
  scenario: (world: World, end: number) => Promise<boolean>
): Promise<number> {
  for (let end = 0; ; end++) {
    let ended: boolean
    try {
      ended = await withWorld((world) => scenario(world, end), 1)
    } catch (error) {
      if (error instanceof Error) error.message = `Ended at point ${end}: ${error.message}`
      throw error
    }
    if (!ended) return end
    assert.ok(end < 2000, 'The pass never gets through')
  }
}

// Reads a database file without the program, for old files and for searching.
export function openPlain(file: string): DatabaseSync {
  return new DatabaseSync(file)
}

// The folder cannot be written (a full disk, a locked file). The system cannot be
// made to produce this here, so the refusal is made in front of the real files.
export function lockWriting(computer: Computer, code = 'ENOSPC') {
  computer.at = ({ when, what }) => {
    if (when === 'before' && CHANGES.includes(what))
      throw Object.assign(new Error(`${code}: writing is refused (test)`), { code })
  }
}
// Only some files are refused.
export function refuseWriting(
  computer: Computer,
  matches: (file: string) => boolean,
  code = 'EBUSY'
) {
  computer.at = ({ when, what, file }) => {
    if (when === 'before' && CHANGES.includes(what) && matches(file))
      throw Object.assign(new Error(`${code}: writing is refused (test)`), { code })
  }
}
// One file cannot be opened (locked, or not downloaded). Node cannot lock a file
// against itself, so this too is made in front of the real files.
export function lockReading(
  computer: Computer,
  matches: (file: string) => boolean,
  code = 'EBUSY'
) {
  computer.at = ({ when, what, file }) => {
    if (when === 'before' && what === 'read' && matches(file))
      throw Object.assign(new Error(`${code}: the file cannot be opened (test)`), { code })
  }
}
export function unlock(computer: Computer) {
  computer.at = null
}

// The drive takes a file away after the names of a directory were read and before the file
// itself is looked at. The removal and the answer of the disk are real; only the moment is
// arranged. Returns the files that went.
export async function vanishing(
  matches: (file: string) => boolean,
  run: () => Promise<unknown>
): Promise<string[]> {
  const real = { lstat: fsPromises.lstat, stat: fsPromises.stat }
  const went: string[] = []
  const looking = (look: (...args: unknown[]) => Promise<unknown>) =>
    async function (...args: unknown[]) {
      const file = String(args[0])
      if (matches(file) && !went.includes(file)) {
        went.push(file)
        await rm(file)
      }
      return look(...args)
    }
  const set = (functions: object) => {
    Object.assign(fsPromises, functions)
    syncBuiltinESMExports()
  }
  set({ lstat: looking(real.lstat as never), stat: looking(real.stat as never) })
  try {
    await run()
  } finally {
    set(real)
  }
  return went
}

export const isMovePublication = (step: string) => step === 'copied' || step === 'moved'

// Faults inside the real calls of the disk: a drive that knows no links, a flush that fails
// after the bytes were really written, a copy that ends halfway. Each function is asked at
// every call, with the real path; what it does not name is done by the real disk. Returns
// the files whose flush succeeded, in order.
export async function withDiskFaults(
  faults: {
    readonly noLinks?: boolean
    readonly flushFails?: (file: string) => boolean
    readonly copyIsCut?: (file: string) => boolean
    readonly afterCut?: (file: string) => void
    readonly cutTemporary?: boolean
  },
  run: (flushed: readonly string[]) => Promise<void>
): Promise<void> {
  const { link, open, copyFile } = fsPromises
  const failed = (code: string, what: string) =>
    Object.assign(new Error(`${code}: ${what} (test)`), { code })
  const flushed: string[] = []
  const named = (file: unknown) => String(file).split(path.sep).join('/')
  // Only what has its real name is a copy; the ignored one before it is written whole.
  const cuts = (file: string) =>
    (faults.cutTemporary || !isTemporary(file)) && !!faults.copyIsCut?.(file)
  const half = (bytes: Uint8Array) => bytes.subarray(0, Math.floor(bytes.length / 2))
  const set = (functions: object) => {
    Object.assign(fsPromises, functions)
    syncBuiltinESMExports()
  }
  set({
    ...(faults.noLinks
      ? {
          link: async () => {
            throw failed('EPERM', 'no links here')
          }
        }
      : {}),
    copyFile: async (...args: Parameters<typeof copyFile>) => {
      if (!cuts(named(args[1]))) return copyFile(...args)
      await writeFile(args[1], half(await readFile(args[0])), { flag: 'wx' })
      faults.afterCut?.(named(args[1]))
      throw failed('EIO', 'the copy ended halfway')
    },
    open: async (...args: Parameters<typeof open>) => {
      const handle = await open(...args)
      const file = named(args[0])
      const { sync, datasync, writeFile: whole, write } = handle
      const flush = (real: () => Promise<void>) => async () => {
        if (faults.flushFails?.(file)) throw failed('EIO', 'the flush failed')
        await real.call(handle)
        flushed.push(file)
      }
      const cut =
        (real: (...given: never[]) => Promise<unknown>) =>
        async (...given: unknown[]) => {
          if (!cuts(file)) return real.apply(handle, given as never[])
          await (write as (bytes: Uint8Array) => Promise<unknown>).call(
            handle,
            half(given[0] as Uint8Array)
          )
          faults.afterCut?.(file)
          throw failed('EIO', 'the copy ended halfway')
        }
      Object.assign(handle, { sync: flush(sync), datasync: flush(datasync) })
      // A copy may also be written by hand, into a file that must be new.
      const flags = args[1] ?? 'r'
      if (typeof flags === 'number' ? flags & constants.O_EXCL : flags.includes('x'))
        Object.assign(handle, { writeFile: cut(whole as never), write: cut(write as never) })
      return handle
    }
  })
  try {
    await run(flushed)
  } finally {
    set({ link, open, copyFile })
  }
}
// --- the drive as L6 speaks of it ------------------------------------------------------

function wholeNote(bytes: Uint8Array): NoteFile | null {
  return isWhole(bytes) ? (JSON.parse(Buffer.from(bytes).toString()) as NoteFile) : null
}

// A third folder that takes each change of a path by itself, in any order, and some never. It
// begins with what lies in the folder of a computer now and then sees every state of each path
// at every call and step on the disk. What it may have received is, for each path, any one of
// these states.
export class Cloud {
  private readonly states = new Map<string, (Buffer | null)[]>()
  // Paths that went here and that the drive still has.
  private readonly lost = new Set<string>()
  private looked = false
  constructor(readonly of: Computer) {
    this.look()
    of.watching = () => this.look()
  }
  look() {
    const root = path.join(this.of.root, PART)
    const own = `${this.of.libraryId}/`
    const found = new Map<string, Buffer>()
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name)
      if (!entry.isFile() || isTemporary(entry.name)) continue
      const name = path.relative(root, file).split(path.sep).join('/')
      found.set(name.startsWith(own) ? name.slice(own.length) : name, readFileSync(file))
    }
    for (const file of new Set([...found.keys(), ...this.states.keys()])) {
      const now = found.get(file) ?? null
      if (now) this.lost.delete(file)
      else if (this.lost.has(file)) continue
      const states = this.states.get(file)
      if (!states) this.states.set(file, this.looked ? [null, now] : [now])
      else if (now ? !states.at(-1)?.equals(now) : states.at(-1)) states.push(now)
    }
    this.looked = true
  }
  // A folder or a file goes here by no act of the program; the drive still has it.
  async vanish(relative: string) {
    for (const file of this.states.keys()) if (file.startsWith(relative)) this.lost.add(file)
    await rm(this.of.part(relative), { recursive: true })
  }
  // How often each file of a note changed, and what it held.
  statesOf(noteId: string): Map<string, readonly (string | null)[]> {
    return new Map(
      [...this.states]
        .filter(([file]) => file.startsWith(`notes/${noteId}/`))
        .map(([file, states]) => [file, states.map((bytes) => bytes?.toString('utf8') ?? null)])
    )
  }
  // Under each name of a note lay a whole text, and after it only texts that go on from it.
  // With this every choice of the drive holds what an earlier one held.
  onlyGoesOn() {
    for (const [file, states] of this.states) {
      if (!file.startsWith('notes/')) continue
      let last: NoteFile | null = null
      for (const state of states) {
        const now: NoteFile | null = state && wholeNote(state)
        assert.ok(now || (!state && !last), `${file}: a whole text, once there was one`)
        if (now && last)
          assert.ok(covers(now.counts, last.counts), `${file}: goes on from what lay there`)
        last = now
      }
    }
  }
  // Builds a database from every choice and asks each group of texts for one of them: a text
  // the drive had, or one that goes on from it.
  async everyChoice(groups: readonly (readonly string[])[]): Promise<number> {
    const { world, libraryId, name } = this.of
    let choices: Map<string, Buffer | null>[] = [new Map()]
    for (const [file, states] of this.states) {
      // Of a log the first and the last state; its lines are only added.
      const taken = isLog(file) ? [...new Set([states[0], states.at(-1)!])] : states
      choices = choices.flatMap((choice) =>
        taken.map((state) => new Map([...choice, [file, state] as const]))
      )
    }
    assert.ok(choices.length <= 200, `few enough to try them all: ${choices.length}`)
    for (const [place, choice] of choices.entries()) {
      const directory = `${name} cloud ${clouds++}`
      const root = path.join(world.directory, directory, 'cloud')
      for (const [file, bytes] of choice)
        if (bytes) await put(path.join(root, placeOf(libraryId, file)), bytes)
      const built = await world.computer(directory, { library: libraryId, root })
      await built.pass()
      const texts = built.texts()
      for (const group of groups)
        assert.ok(
          group.some((text) => texts.includes(text)),
          `choice ${place}: one of ${group.join(', ')} is there, not only ${texts.join(', ')}`
        )
      built.close()
    }
    return choices.length
  }
}
let clouds = 0

export const isNoteFile = (file: string) => /\/notes\/(?!index\/)[^/]+\/[^/]+\.json$/.test(file)
export const isRecords = (file: string) =>
  isLog(file.replace(new RegExp(`^.*?/${PART}/|^${PART}/`), ''))

export async function removeLogs(computer: Computer) {
  for (const home of logFolders) await rm(computer.part(home), { recursive: true, force: true })
}
