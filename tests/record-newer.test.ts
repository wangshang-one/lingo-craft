import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { MessageChannel } from 'node:worker_threads'
import { connectDatabase, type DatabaseClient, type DatabaseCommands } from '../src/main/database'
import { serveDatabase, stableId, type ServerPort } from '../src/main/database/worker'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import type { DictionaryWorker } from '../src/main/dictionaries/worker-client'
import { ASSESSMENT_ENGINE } from '../src/main/modules/speech'
import { entryIdentity, saveIdentity } from '../src/main/modules/words'
import { createReaderBridge } from '../src/main/reader-bridge'
import { createResourcesBridge } from '../src/main/resources-bridge'
import { createReviewBridge } from '../src/main/review-bridge'
import { createSpeechHost } from '../src/main/speech/api'
import { createSpeechStore } from '../src/main/speech/store'
import { createWordsBridge } from '../src/main/words-bridge'
import type { DictionaryRecord } from '../src/main/use-cases/dictionaries'
import {
  sendChangeItems,
  sendExampleSave,
  sendNoteOperation,
  type ChangeItem,
  type ChangeKind,
  type SendGate
} from '../src/renderer/src/features/assistant/card-dispatch'
import { NoteSession } from '../src/renderer/src/features/notes/session'
import {
  DEFAULT_DICTIONARY_STYLE,
  type DictionaryApi,
  type DictionaryEntry
} from '../src/shared/contracts/dictionary'
import type { LibraryApi, LibrarySnapshot } from '../src/shared/contracts/library'
import type { NoteRecord, NotesApi } from '../src/shared/contracts/notes'
import type { OperationRequest } from '../src/shared/contracts/operations'
import type { ReaderApi } from '../src/shared/contracts/reader'
import type { ResourcesApi } from '../src/shared/contracts/resources'
import type { ReviewApi } from '../src/shared/contracts/review'
import type { SpeechApi } from '../src/shared/contracts/speech'
import type { WordsApi } from '../src/shared/contracts/words'
import {
  bodyOf,
  DAY,
  latest,
  lineText,
  nameOfCounts,
  noteFileText,
  openPlain,
  printOf,
  put,
  savedFrom,
  textOf,
  treeOf,
  withWorld,
  type Computer,
  type World
} from './folder-support'
import { threadHere } from './folder-app-dictionaries'
import { makeDictionary } from './mdict-fixtures.mjs'
import { observeRecordingDisk } from './recording-disk'

// A test snapshot uses the real disk too. Count only the application's recording IO.
const inspectingSpeech = new AsyncLocalStorage<true>()

// One folder (0136), package 1b, decision 11: a change of a note or a record that a newer
// program wrote is refused, whoever sends it. The answer says why, on the whole way from the
// database to the page, nothing at all is changed, and no other failure is told as this one.
//
// The way is the real one: SQLite, the commands of the database thread, the bridges, the
// checks of the channels and the preload script. Only Electron itself is replaced: a call of
// the page is a call of the function, with everything copied as between two processes.

// --- the page ---------------------------------------------------------------------------

interface Page {
  readonly notes: NotesApi
  readonly words: WordsApi
  readonly review: ReviewApi
  readonly reader: ReaderApi
  readonly resources: ResourcesApi
  readonly dictionary: DictionaryApi
  readonly speech: SpeechApi
}
type Listener = (event: unknown, ...args: unknown[]) => unknown
const channels = new Map<string, Listener>()
const exposed: Record<string, unknown> = {}
const frame = {}
const contents = { id: 1, mainFrame: frame, on() {} }
const file = require.resolve('electron')
require.cache[file] = {
  id: file,
  filename: file,
  path: path.dirname(file),
  loaded: true,
  children: [],
  paths: [],
  exports: {
    ipcMain: {
      handle: (channel: string, listener: Listener) => void channels.set(channel, listener),
      removeHandler: (channel: string) => void channels.delete(channel)
    },
    ipcRenderer: {
      async invoke(channel: string, ...args: unknown[]) {
        const listener = channels.get(channel)
        assert.ok(listener, `${channel} has a listener`)
        const event = { sender: contents, senderFrame: frame }
        return structuredClone(await listener(event, ...structuredClone(args)))
      }
    },
    contextBridge: {
      exposeInMainWorld: (name: string, api: unknown) => void (exposed[name] = api)
    }
  }
} as unknown as NodeJS.Module

const AZURE = {
  RecognitionStatus: 'Success',
  DisplayText: '春',
  NBest: [
    {
      Display: '春',
      PronunciationAssessment: {
        AccuracyScore: 82,
        FluencyScore: 90,
        CompletenessScore: 100,
        PronScore: 86
      },
      Words: [{ Word: '春', PronunciationAssessment: { AccuracyScore: 82, ErrorType: 'None' } }]
    }
  ]
}
// One second of silence as the page records it: 16 kHz, 16 bit, one channel.
function recording(): Uint8Array {
  const bytes = Buffer.alloc(44 + 32_000)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(36 + 32_000, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16_000, 24)
  bytes.writeUInt32LE(32_000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(32_000, 40)
  return new Uint8Array(bytes)
}

interface Stage {
  readonly world: World
  readonly a: Computer
  // Another computer of the same library, on which the newer program runs.
  readonly b: Computer
  readonly client: DatabaseClient
  readonly page: Page
  // Files of the material as the scan of the folder finds them.
  readonly files: { relativePath: string; name: string; kind: 'pdf' | 'audio'; size: number }[]
  readonly speechFolder: string
  // What the service of the assessment answers; null: no network.
  azure: unknown
  // How often the service was asked, and what happens before it answers.
  sent: number
  during: (() => Promise<void>) | null
  // What happens when a recording was read and is not yet handed on. Only with the real store.
  read: (() => Promise<void>) | null
  // Each use of a recording that is more than the look for a list. Only with the real store.
  readonly uses: string[]
  // Brings to A what the newer program made of these notes and records.
  hold(...what: Held[]): Promise<void>
}
// `by`: whose record the newer program changed or, for one that A does not have, made.
type Held =
  | { readonly note: string }
  | { readonly kind: string; readonly id: string; readonly by?: 'a' | 'b'; readonly data?: object }

async function onStage(
  t: TestContext,
  run: (stage: Stage) => Promise<void>,
  { observeAudio = false } = {}
): Promise<void> {
  // The bridges write each failure down; here most of them are meant.
  t.mock.method(console, 'error', () => {})
  await withWorld(async (world) => {
    const a = await world.computer('A')
    await a.pass()
    const b = await world.join(a, 'B')
    await b.pass()
    const { port1, port2 } = new MessageChannel()
    serveDatabase(port2 as unknown as ServerPort, engineOf(a))
    const client = connectDatabase(port1, a.engine.status, once(port1, 'close'))
    const database = Promise.resolve(client)
    const files: Stage['files'] = []
    const snapshot = { name: 'material', root: a.root, files, warnings: [], truncated: false }
    const current = async () => ({ ok: true, library: snapshot as unknown as LibrarySnapshot })
    const library = { current, known: current, refresh: current } as unknown as LibraryApi & {
      known: LibraryApi['current']
    }
    const pack = {
      entries: async (ids: readonly number[]) => ({
        entries: new Map(
          ids.map((id) => [
            id,
            { sourceId: id, senses: [{ glosses: ['meaning'] }] } as unknown as DictionaryEntry
          ])
        )
      })
    }
    const words = createWordsBridge({ database, pack })
    const dictionaries = createDictionaryLibrary({
      database,
      library,
      worker: {
        isOpen: () => false,
        openIds: () => [],
        call: () => assert.fail('no dictionary is open'),
        stop: async () => {}
      } as unknown as DictionaryWorker,
      pickMdx: async () => null
    })
    const speechFolder = path.join(world.directory, 'data', 'speech', a.libraryId)
    const uses: string[] = []
    const stage: Stage = {
      world,
      a,
      b,
      client,
      page: exposed as unknown as Page,
      files,
      speechFolder,
      azure: AZURE,
      sent: 0,
      during: null,
      read: null,
      uses,
      hold: (...what) => hold(stage, what)
    }
    const deps = {
      store: createSpeechStore(path.join(world.directory, 'speech'), {
        available: async () => true,
        encrypt: async (text) => Buffer.from(text),
        decrypt: async (data: Buffer) => data.toString()
      }),
      fetch: async () => {
        stage.sent++
        await stage.during?.()
        if (!stage.azure) throw new TypeError('fetch failed')
        return stage.azure instanceof Response
          ? stage.azure
          : new Response(JSON.stringify(stage.azure))
      },
      database,
      speech: speechFolder,
      root: async () => a.root,
      mayWrite: async () => a.root
    }
    const speech = createSpeechHost(deps)
    const window = () => ({ webContents: contents }) as never
    channels.clear()
    // By its name only: it is checked with the types of a page, which the tests do not have.
    const preload: string = '../src/preload/index'
    await import(preload)
    const notes = await import('../src/main/ipc/notes')
    notes.registerNotesIpc(window, database)
    ;(await import('../src/main/ipc/words')).registerWordsIpc(window, words)
    ;(await import('../src/main/ipc/review')).registerReviewIpc(
      window,
      createReviewBridge({ database, pack, words, now: a.now })
    )
    ;(await import('../src/main/ipc/reader')).registerReaderIpc(
      window,
      createReaderBridge({ root: async () => a.root, database, pdfjsData: a.root })
    )
    ;(await import('../src/main/ipc/resources')).registerResourcesIpc(
      window,
      createResourcesBridge({
        library,
        database,
        pickFiles: async () => [],
        importFiles: () => assert.fail('nothing is imported')
      })
    )
    ;(await import('../src/main/ipc/dictionary')).registerDictionaryIpc(
      window,
      dictionaries as unknown as DictionaryApi
    )
    ;(await import('../src/main/ipc/speech')).registerSpeechIpc(window, speech.api)
    const undo = observeAudio
      ? observeRecordingDisk(
          (file) => !inspectingSpeech.getStore() && file.startsWith(speechFolder + path.sep),
          async (step, file) => {
            uses.push(`${step} ${path.basename(file)}`)
            if (step === 'local readback') await stage.read?.()
          }
        )
      : undefined
    try {
      await run(stage)
    } finally {
      undo?.()
      await client.close()
    }
  })
}

async function hold({ world, a, b }: Stage, what: readonly Held[]): Promise<void> {
  const both = { a: (await a.content()).lines, b: (await b.content()).lines }
  const lines: string[] = []
  for (const held of what) {
    if ('note' in held) {
      const now = await a.currentFile(held.note)
      const counts = { ...now.counts, [world.newId()]: 1 }
      await put(
        a.part(`notes/${held.note}/${nameOfCounts(counts)}`),
        noteFileText(savedFrom(now, { counts, format: 99, savedAt: world.iso(1000) }))
      )
      continue
    }
    const { kind, id, by = 'a', data } = held
    const line = data ? { data, deleted: false } : latest(both[by], kind, id)
    assert.ok(line, `${kind} ${id} was written by ${by}`)
    lines.push(
      lineText({
        library: a.libraryId,
        kind,
        id,
        format: 99,
        deleted: line.deleted,
        device: b.deviceId,
        change: world.newId(),
        time: world.iso(1000),
        data: { ...line.data, later: { of: 'a newer program' } }
      })
    )
  }
  const log = a.part(`learning/words/${b.id}-${world.newId()}.jsonl`)
  if (lines.length) await put(log, lines.map((line) => `${line}\n`).join(''))
  await a.pass()
  for (const held of what) {
    const [kind, id] = 'note' in held ? ['note', held.note] : [held.kind, held.id]
    assert.equal(
      a.sql('SELECT 1 FROM folder_newer WHERE kind = ? AND id = ?', kind, id).length,
      1,
      `${kind} is held`
    )
  }
}

// --- what is asked and compared -----------------------------------------------------------

// Every row of every table, as another connection sees it: only what is committed.
function everything(a: Computer, but: readonly string[] = []): Record<string, string[]> {
  const db = openPlain(a.databaseFile)
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row.name))
    assert.ok(tables.length > 25 && but.every((table) => tables.includes(table)))
    return Object.fromEntries(
      tables
        .filter((table) => !but.includes(table))
        .map((table) => [
          table,
          db
            .prepare(`SELECT * FROM "${table}"`)
            .all()
            .map((row) =>
              JSON.stringify(row, (_key, value) =>
                value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value
              )
            )
            .sort()
        ])
    )
  } finally {
    db.close()
  }
}
// What was written: table by table how many rows are not there any more and how many are new.
// A row that is changed counts as both.
type Writes = Readonly<Record<string, string>>
function writesBetween(
  before: Record<string, string[]>,
  after: Record<string, string[]>
): Record<string, string> {
  const less = (rows: string[], others: string[]) => {
    const there = new Set(others)
    return rows.filter((row) => !there.has(row)).length
  }
  return Object.fromEntries(
    Object.keys(before).flatMap((table) => {
      // The counters of SQLite itself.
      if (table === 'sqlite_sequence') return []
      const [gone, made] = [less(before[table], after[table]), less(after[table], before[table])]
      return gone || made ? [[table, `-${gone} +${made}`]] : []
    })
  )
}
const added = '-0 +1'
const changed = '-1 +1'
// The commands go by the clock of the computer, not by that of the world.
const isNow = (time: unknown) => Math.abs(Date.now() - Date.parse(String(time))) < 60_000
// The rows of a query as plain objects.
const rowsOf = <T = Record<string, unknown>>(
  a: Computer,
  query: string,
  ...params: (string | number)[]
): T[] => a.sql<object>(query, ...params).map((row) => ({ ...row }) as T)
// What waits to go into the folder for this record: its last change, whole.
function waits(a: Computer, kind: string, id: string) {
  const rows = rowsOf<{ item: string; waiting: number }>(
    a,
    'SELECT item, waiting FROM folder_rows WHERE kind = ? AND id = ?',
    kind,
    id
  )
  assert.deepEqual(
    rows.map((row) => row.waiting),
    [1],
    `the change of ${kind} waits for the folder`
  )
  return JSON.parse(rows[0].item)
}
function receiptOf(a: Computer, requestId: string) {
  const rows = rowsOf<{ result_json: string; source: string }>(
    a,
    'SELECT result_json, source FROM operation_receipts WHERE instr(request_key, ?) > 0',
    requestId
  )
  assert.equal(rows.length, 1, 'one receipt for one request')
  return { result: JSON.parse(rows[0].result_json), source: rows[0].source }
}
// An answer, or what was thrown in its place. What a test itself finds wrong is no answer.
async function ask(work: () => unknown): Promise<unknown> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error
    return { thrown: (error as { code?: string }).code ?? String(error) }
  }
}
const says = (answer: unknown) => JSON.stringify(answer) ?? 'undefined'

// Real failures of the database, on the connection of the program itself.
function connectionOf(a: Computer) {
  return a.engine.transaction((db) => db)
}
// SQLite itself refuses each write; what is read before it is read as always.
const readers = new WeakSet<Computer>()
async function readOnly<T>(a: Computer, work: () => Promise<T>): Promise<T> {
  readers.add(a)
  try {
    return await work()
  } finally {
    readers.delete(a)
  }
}
function engineOf(a: Computer): Computer['engine'] {
  return {
    ...a.engine,
    transaction: (work) =>
      a.engine.transaction((db) => {
        if (!readers.has(a)) return work(db)
        db.exec('PRAGMA query_only = 1')
        try {
          return work(db)
        } finally {
          db.exec('PRAGMA query_only = 0')
        }
      })
  }
}
// Another program holds the lock for writing. Without the 5 seconds that the program waits.
async function locked<T>(a: Computer, work: () => Promise<T>): Promise<T> {
  const db = connectionOf(a)
  const other = openPlain(a.databaseFile)
  db.exec('PRAGMA busy_timeout = 0')
  other.exec('BEGIN IMMEDIATE')
  try {
    return await work()
  } finally {
    other.exec('ROLLBACK')
    other.close()
    db.exec('PRAGMA busy_timeout = 5000')
  }
}
// The disk is full: the file of the database gets no further page.
async function full<T>(a: Computer, work: () => Promise<T>): Promise<T> {
  const db = connectionOf(a)
  db.exec(`PRAGMA max_page_count = ${Number(db.prepare('PRAGMA page_count').get()!.page_count)}`)
  try {
    return await work()
  } finally {
    db.exec('PRAGMA max_page_count = 1073741823')
  }
}

// --- the operations -------------------------------------------------------------------------

type Command = keyof DatabaseCommands
interface Case<C> {
  readonly name: string
  readonly command: Command
  // Makes what one try works on. Called for the held one and for each that is not held.
  make(stage: Stage, number: number): C | Promise<C>
  held(thing: C): Held[]
  input(thing: C, stage: Stage): unknown
  // What the page has asked for before the act itself.
  ready?(page: Page, thing: C): Promise<unknown>
  // The same act on the page; without it the operation is one of the assistant or MCP.
  page?(page: Page, input: never, thing: C, stage: Stage, ready: never): Promise<unknown>
  // The form a refusal has here.
  readonly refusal: 'rejected' | 'code' | 'note'
  // What command and page answer today when the database only reads or is locked.
  readonly failure: readonly [unknown, unknown?]
  // Called before the act on a thing that is not held. What it gives back looks at the answer,
  // at the record and at everything that belongs to the change.
  saved(thing: C, input: never, stage: Stage): (answer: unknown, onPage: boolean) => void
  // Every row that this act writes, by the command and on the page.
  readonly writes: readonly [Writes, Writes?]
  // Tables in which the program notes the work itself, for the way of the page only.
  readonly log?: readonly string[]
  // Looks at what lies beside the database after the page was refused.
  after?(thing: C, stage: Stage): Promise<void>
}
const cases: Case<never>[] = []
const operation = <C>(value: Case<C>) => void cases.push(value as unknown as Case<never>)

const thrown = { thrown: 'internal' }
const storage = { kind: 'unresolved', reason: 'storage_error' }
const failed = { ok: false, code: 'failed' }
const unavailable = { ok: false, code: 'database_unavailable' }

let numbers = 1000
const jmdict = (headword: string, sourceId: number) =>
  ({
    language: 'ja',
    headword,
    reading: headword,
    source: { kind: 'jmdict', sourceId, packDigest: 'a'.repeat(64) }
  }) as const
const example = { ja: '新しい例文。', reading: null, zh: null, edited: false }
const saveOf = (entryId: string) => stableId(saveIdentity(entryId))
const entryOf = (a: Computer, entry: ReturnType<typeof jmdict>) =>
  stableId(entryIdentity(a.libraryId, entry.source))

// Notes. Each has an earlier version, a picture and the receipts of its requests.
function madeNote({ a }: Stage): string {
  const id = a.createNote('題', '初めの本文', [a.addImage()])
  a.editNote(id, '次の本文')
  return id
}
function trashedNote(stage: Stage): string {
  const id = madeNote(stage)
  stage.a.trashNote(id)
  return id
}
const noteRequest = (a: Computer, useCase: string, input: object): OperationRequest => ({
  contractVersion: 1,
  libraryId: a.libraryId,
  requestId: a.world.newId(),
  useCase,
  useCaseVersion: 1,
  input: { contractVersion: 1, libraryId: a.libraryId, ...input }
})
function editRequest(a: Computer, noteId: string, text = '打った文') {
  const { note } = a.noteNow(noteId)
  return noteRequest(a, 'notes.update', {
    noteId,
    changes: {
      title: { expectedRevision: note.titleRevision, value: '新しい題' },
      body: { expectedRevision: note.bodyRevision, json: bodyOf(text) }
    }
  })
}
const appendRequest = (a: Computer, noteId: string) =>
  noteRequest(a, 'notes.append', {
    noteId,
    expectedRevision: a.noteNow(noteId).note.revision,
    bodyJson: JSON.stringify({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [
          { type: 'horizontalRule', attrs: { blockId: a.world.newId() } },
          {
            type: 'paragraph',
            attrs: { blockId: a.world.newId() },
            content: [{ type: 'text', text: '足した文' }]
          }
        ]
      }
    })
  })
const contentOf = (bodyJson: string): unknown[] => JSON.parse(bodyJson).document.content
// A note after a save: the answer, the note, its history, the receipt and the text that goes
// to the folder.
interface Submitted {
  readonly source: string
  readonly request: OperationRequest
}
const noteSaved =
  (wanted: (was: NoteRecord, request: OperationRequest) => { title: string; content: unknown[] }) =>
  (noteId: string, { source, request }: Submitted, { a }: Stage) => {
    const { note: was } = a.noteNow(noteId)
    const should = wanted(was, request)
    return (answer: unknown) => {
      const { note, deleted } = a.noteNow(noteId)
      const { revision, titleRevision, bodyRevision, title, bodyJson } = note
      assert.deepEqual({ title, content: contentOf(bodyJson) }, should)
      assert.ok(!deleted && revision !== was.revision)
      const [{ seq }] = rowsOf(a, 'SELECT max(seq) AS seq FROM local_changes')
      assert.deepEqual(answer, {
        kind: 'committed',
        requestId: request.requestId,
        noteId,
        revision,
        titleRevision,
        bodyRevision,
        changeCursor: seq
      })
      assert.deepEqual(receiptOf(a, request.requestId), { result: answer, source })
      assert.deepEqual(
        rowsOf(
          a,
          'SELECT title, body_json, source FROM note_revisions WHERE note_id = ? AND revision = ?',
          noteId,
          revision
        ),
        [{ title, body_json: bodyJson, source }]
      )
      const text = waits(a, 'note-file', noteId)
      assert.deepEqual([text.revision, text.title, text.body], [revision, title, bodyJson])
    }
  }
const noteWrites = {
  folder_keys: changed,
  folder_rows: changed,
  local_changes: added,
  note_revisions: added,
  note_search: changed,
  notes: changed,
  operation_receipts: added
}
const edited = noteSaved(() => ({ title: '新しい題', content: contentOf(bodyOf('打った文')) }))
const appended = noteSaved((was, request) => ({
  title: was.title,
  content: [
    ...contentOf(was.bodyJson),
    ...contentOf((request.input as { bodyJson: string }).bodyJson)
  ]
}))
for (const [name, request, saved, writes] of [
  [
    'the text and the title of a note',
    editRequest,
    edited,
    { ...noteWrites, note_references: '-1 +0' }
  ],
  [
    'an addition to a note',
    appendRequest,
    appended,
    { ...noteWrites, note_revision_references: added }
  ]
] as const)
  for (const source of ['ui', 'ai', 'mcp'] as const)
    operation<string>({
      name: `${name}, from ${source}`,
      command: 'notes.submit',
      make: madeNote,
      held: (note) => [{ note }],
      input: (note, { a }) => ({ source, request: request(a, note) }),
      ...(source === 'ui'
        ? {
            page: (page: Page, input: { request: OperationRequest }) =>
              page.notes.save(input.request)
          }
        : {}),
      refusal: 'note',
      failure: [storage, storage],
      saved,
      writes: [writes]
    })
const lifeInput = (deleted: boolean) => (noteId: string, stage: Stage) => ({
  requestId: stage.world.newId(),
  noteId,
  revision: stage.a.noteNow(noteId).note.revision,
  deleted
})
const moved = {
  folder_rows: changed,
  local_changes: added,
  note_revisions: added,
  notes: changed,
  operation_receipts: added
}
function noteMoved(
  noteId: string,
  { requestId, deleted }: { requestId: string; deleted: boolean },
  { a }: Stage
) {
  const { note: was } = a.noteNow(noteId)
  return (answer: unknown) => {
    const now = a.noteNow(noteId)
    const { revision } = now.note
    assert.deepEqual(answer, { ok: true, noteId, revision })
    assert.notEqual(revision, was.revision)
    assert.equal(now.deleted, deleted)
    assert.deepEqual(now.note, { ...was, revision }, 'the text is the same')
    assert.deepEqual(receiptOf(a, requestId).result, answer)
    assert.deepEqual(waits(a, 'note', noteId).data, { trashed: deleted })
  }
}
for (const [name, make, deleted] of [
  ['a note to the trash', madeNote, true],
  ['a note back from the trash', trashedNote, false]
] as const)
  operation<string>({
    name,
    command: 'notes.life',
    make,
    held: (note) => [{ note }],
    input: lifeInput(deleted),
    page: (page, input) => page.notes.life(input),
    refusal: 'code',
    failure: [
      { ok: false, code: 'storage_error' },
      { ok: false, code: 'storage_error' }
    ],
    saved: noteMoved,
    writes: [deleted ? { ...moved, folder_rows: added } : moved]
  })
operation<string>({
  name: 'a note deleted for good',
  command: 'notes.purge',
  make: trashedNote,
  held: (note) => [{ note }],
  input(noteId, { a, world }) {
    // There is something to lose in each of these.
    for (const table of ['note_revisions', 'note_references', 'note_revision_references'])
      assert.ok(a.sql(`SELECT 1 FROM ${table} WHERE note_id = ?`, noteId).length, table)
    assert.ok(
      a.sql('SELECT 1 FROM operation_receipts WHERE instr(result_json, ?) > 0', noteId).length
    )
    return {
      requestId: world.newId(),
      noteId,
      revision: a.noteNow(noteId).note.revision
    }
  },
  page: (page, input) => page.notes.purge(input),
  refusal: 'code',
  failure: [
    { ok: false, code: 'storage_error' },
    { ok: false, code: 'storage_error' }
  ],
  saved:
    (noteId, { requestId }: { requestId: string }, { a }) =>
    (answer) => {
      assert.deepEqual(answer, { ok: true, noteId })
      assert.equal(a.catalog.details(noteId).kind, 'missing')
      for (const table of ['note_revisions', 'note_references', 'note_revision_references'])
        assert.deepEqual(rowsOf(a, `SELECT 1 FROM ${table} WHERE note_id = ?`, noteId), [], table)
      assert.deepEqual(receiptOf(a, requestId).result, answer)
      assert.equal(waits(a, 'note-deletion', noteId).data.from, null)
    },
  writes: [
    {
      folder_keys: changed,
      folder_rows: '-2 +1',
      local_changes: added,
      note_references: '-1 +0',
      note_revision_references: '-2 +0',
      note_revisions: '-3 +0',
      note_search: changed,
      notes: changed,
      // Those of its creation, its edit and its way to the trash go; the one of this act stays.
      operation_receipts: '-3 +1'
    }
  ]
})

// Words. A word of the dictionary has the same ids on every computer.
type Entry = ReturnType<typeof jmdict>
// The word as its page shows it, and what of it goes to the folder.
function wordIs(a: Computer, entryId: string, saved: boolean, entry?: Entry) {
  const word = a.words.detail(entryId)
  assert.ok(word, 'the word is there')
  assert.equal(word.saved, saved)
  if (entry) {
    const { headword, reading, source } = entry
    assert.deepEqual(
      { headword: word.headword, reading: word.reading, source: word.source },
      { headword, reading, source }
    )
    assert.equal(waits(a, 'language-entry', entryId).data.headword, headword)
  }
  return word
}
function listed(a: Computer, entryId: string, saved: boolean, entry?: Entry) {
  const line = waits(a, 'entry-save', saveOf(entryId))
  assert.deepEqual([line.data.entryId, line.deleted], [entryId, !saved])
  return wordIs(a, entryId, saved, entry)
}
const answersOf = (command: unknown, page: unknown) => (answer: unknown, onPage: boolean) =>
  assert.deepEqual(answer, onPage ? page : command)
const freshEntry = () => jmdict(`語${++numbers}`, numbers)
operation<Entry>({
  name: 'a word that the newer program saved first',
  command: 'words.save',
  make({ b }) {
    const entry = freshEntry()
    b.saveWord(entry.headword, entry.source.sourceId)
    return entry
  },
  held: (entry) => [
    { kind: 'language-entry', id: entryOf(theA, entry), by: 'b' },
    { kind: 'entry-save', id: saveOf(entryOf(theA, entry)), by: 'b' }
  ],
  input: (entry, { world }) => ({ requestId: world.newId(), entry }),
  page: (page, input) => page.words.save(input),
  refusal: 'rejected',
  failure: [thrown, unavailable],
  saved:
    (entry, _input, { a }) =>
    (answer, onPage) => {
      const entryId = entryOf(a, entry)
      answersOf({ kind: 'saved', entryId }, { ok: true, entryId })(answer, onPage)
      assert.deepEqual(listed(a, entryId, true, entry).encounters, [])
    },
  writes: [{ entry_saves: added, folder_rows: '-0 +2', language_entries: added }]
})
operation<Entry & { material: ReturnType<Computer['addMaterial']> }>({
  // The entry of the word is made here before the held record is reached, and the excerpt after.
  name: 'a word with the place it was met, of which only the list is newer',
  command: 'words.save',
  make({ a, b }) {
    const entry = freshEntry()
    b.saveWord(entry.headword, entry.source.sourceId)
    return { ...entry, material: a.addMaterial(`読む${numbers}.pdf`) }
  },
  held: (entry) => [{ kind: 'entry-save', id: saveOf(entryOf(theA, entry)), by: 'b' }],
  input: ({ material, ...entry }, { world }) => ({
    requestId: world.newId(),
    entry,
    excerpt: {
      resourceId: material.resourceId,
      assetId: material.assetId,
      assetSize: material.assetSize,
      anchor: { kind: 'pdf-text', page: 3, text: '桜の庭', rects: [[0.1, 0.1, 0.2, 0.1]] }
    }
  }),
  page: (page, input) => page.words.save(input),
  refusal: 'rejected',
  failure: [thrown, unavailable],
  saved:
    ({ material, ...entry }, { excerpt }: { excerpt: { anchor: { text: string } } }, { a }) =>
    (answer, onPage) => {
      const entryId = entryOf(a, entry)
      answersOf({ kind: 'saved', entryId }, { ok: true, entryId })(answer, onPage)
      const { encounters } = listed(a, entryId, true, entry)
      assert.equal(encounters.length, 1)
      const [{ encounterId, excerptId, createdAt: _at, ...met }] = encounters
      const { resourceId, assetId, assetSize } = material
      const { anchor } = excerpt
      assert.deepEqual(met, { resourceId, assetId, assetSize, anchor, text: anchor.text })
      assert.equal(waits(a, 'excerpt', excerptId).data.text, anchor.text)
      const { data } = waits(a, 'encounter', encounterId)
      assert.deepEqual([data.entryId, data.excerptId], [entryId, excerptId])
    },
  writes: [
    {
      encounters: added,
      entry_saves: added,
      excerpts: added,
      folder_rows: '-0 +4',
      language_entries: added
    }
  ]
})
const savedWord = ({ a }: Stage) => {
  const { headword, source } = freshEntry()
  return a.saveWord(headword, source.sourceId)
}
const removedWord = (stage: Stage) => {
  const id = savedWord(stage)
  stage.a.unsaveWord(id)
  return id
}
operation<string>({
  name: 'a word out of the list',
  command: 'words.unsave',
  make: savedWord,
  held: (entryId) => [{ kind: 'entry-save', id: saveOf(entryId) }],
  input: (entryId) => ({ entryId }),
  page: (page, input: { entryId: string }) => page.words.unsave(input.entryId),
  refusal: 'rejected',
  failure: [thrown, unavailable],
  saved:
    (entryId, _input, { a }) =>
    (answer, onPage) => {
      answersOf({ kind: 'removed' }, { ok: true })(answer, onPage)
      listed(a, entryId, false)
    },
  writes: [{ entry_saves: changed, folder_rows: changed }]
})
operation<string>({
  name: 'a word back into the list',
  command: 'words.restore',
  make: removedWord,
  held: (entryId) => [{ kind: 'entry-save', id: saveOf(entryId) }],
  input: (entryId) => ({ entryId }),
  page: (page, input: { entryId: string }) => page.words.restore(input.entryId),
  refusal: 'rejected',
  failure: [thrown, unavailable],
  saved:
    (entryId, _input, { a }) =>
    (answer, onPage) => {
      answersOf({ kind: 'restored' }, { ok: true })(answer, onPage)
      listed(a, entryId, true)
    },
  writes: [{ entry_saves: changed, folder_rows: changed }]
})
// The example with its word, and the receipt with both.
function exampleSaved(a: Computer, entryId: string, requestId: string, answer: unknown) {
  const examples = a.words.detail(entryId)!.examples
  assert.equal(examples.length, 1)
  const [{ id, createdAt: _at, ...kept }] = examples
  assert.deepEqual(kept, { entryId, ...example, source: 'ai', model: 'test-model' })
  assert.deepEqual(answer, {
    ok: true,
    entryId,
    exampleIds: [id],
    savedCount: 1,
    duplicateCount: 0
  })
  assert.deepEqual(receiptOf(a, requestId).result, answer)
  const { data } = waits(a, 'word-example', id)
  assert.deepEqual([data.entryId, data.ja], [entryId, example.ja])
}
operation<string>({
  name: 'examples of a word that is put into the list with them',
  command: 'words.saveExamples',
  make: removedWord,
  held: (entryId) => [{ kind: 'entry-save', id: saveOf(entryId) }],
  input: (entryId, { world }) => ({
    requestId: world.newId(),
    target: { kind: 'entry', entryId },
    addToWords: true,
    model: 'test-model',
    examples: [example]
  }),
  page: (page, input) => page.words.saveExamples(input),
  refusal: 'code',
  failure: [thrown, unavailable],
  saved:
    (entryId, { requestId }: { requestId: string }, { a }) =>
    (answer) => {
      listed(a, entryId, true)
      exampleSaved(a, entryId, requestId, answer)
    },
  writes: [
    { entry_saves: changed, folder_rows: '-1 +2', operation_receipts: added, word_examples: added }
  ]
})
operation<Entry>({
  name: 'examples of a word of the dictionary that the newer program saved first',
  command: 'words.saveExamples',
  make({ b }) {
    const entry = freshEntry()
    b.saveWord(entry.headword, entry.source.sourceId)
    return entry
  },
  held: (entry) => [{ kind: 'language-entry', id: entryOf(theA, entry), by: 'b' }],
  input: (entry, { world }) => ({
    requestId: world.newId(),
    target: { kind: 'dictionary', entry },
    addToWords: false,
    model: 'test-model',
    examples: [example]
  }),
  page: (page, input) => page.words.saveExamples(input),
  refusal: 'code',
  failure: [thrown, unavailable],
  saved:
    (entry, { requestId }: { requestId: string }, { a }) =>
    (answer) => {
      wordIs(a, entryOf(a, entry), false, entry)
      exampleSaved(a, entryOf(a, entry), requestId, answer)
    },
  writes: [
    {
      folder_rows: '-0 +2',
      language_entries: added,
      operation_receipts: added,
      word_examples: added
    }
  ]
})
operation<string>({
  name: 'an example deleted',
  command: 'words.deleteExample',
  make: (stage) => stage.a.saveExample(savedWord(stage), '春が来た。'),
  held: (id) => [{ kind: 'word-example', id }],
  input: (id) => ({ id }),
  page: (page, input: { id: string }) => page.words.deleteExample(input.id),
  refusal: 'code',
  failure: [thrown, unavailable],
  saved(id, _input, { a }) {
    const [{ entry_id: entryId }] = rowsOf<{ entry_id: string }>(
      a,
      'SELECT entry_id FROM word_examples WHERE id = ?',
      id
    )
    assert.equal(wordIs(a, entryId, true).examples.length, 1)
    return (answer) => {
      assert.deepEqual(answer, { ok: true })
      assert.deepEqual(wordIs(a, entryId, true).examples, [])
      assert.equal(waits(a, 'word-example', id).deleted, true)
    }
  },
  writes: [{ folder_rows: changed, word_examples: changed }]
})

// Review. The exercise of a word has the same id on every computer.
interface Card {
  readonly entryId: string
  readonly headword: string
}
const exerciseOf = (entryId: string) => stableId(['exercise', entryId, 'recognition'])
function reviewedThere({ a, b }: Stage): Card {
  const { headword, source } = freshEntry()
  const entryId = a.saveWord(headword, source.sourceId)
  b.saveWord(headword, source.sourceId)
  b.answer(entryId, 3)
  return { entryId, headword }
}
type Asked = Awaited<ReturnType<typeof question>>
// Asks for questions until the one for this word comes, as the page does.
async function question(page: Page, entryId: string) {
  const begun = await page.review.begin()
  assert.ok(begun.ok)
  const options = { sessionId: begun.sessionId, kind: 'recognition', examples: false } as const
  let skipCardId: string | undefined
  for (;;) {
    const queue = await page.review.queue({ ...options, ...(skipCardId ? { skipCardId } : {}) })
    assert.ok(queue.ok && queue.cards.length === 1, says(queue))
    const [card] = queue.cards
    if (card.entryId === entryId)
      return { sessionId: begun.sessionId, cardId: card.cardId!, rating: 3 } as const
    skipCardId = card.cardId
  }
}
const reviewWrites = {
  exercises: added,
  folder_rows: '-0 +2',
  operation_receipts: added,
  review_events: added
}
// The exercise with its question, the answer and the receipt.
function reviewed({ entryId, headword }: Card, { requestId }: { requestId: string }, a: Computer) {
  const rows = rowsOf(a, 'SELECT * FROM exercises WHERE entry_id = ?', entryId)
  assert.deepEqual(
    rows.map(({ id, kind }) => [id, kind]),
    [[exerciseOf(entryId), 'recognition']]
  )
  assert.equal(JSON.parse(String(rows[0].prompt_json)).headword, headword)
  assert.equal(waits(a, 'exercise', exerciseOf(entryId)).data.entryId, entryId)
  const events = rowsOf(a, 'SELECT * FROM review_events WHERE exercise_id = ?', exerciseOf(entryId))
  assert.equal(events.length, 1)
  const [{ id: eventId, rating, reviewed_at: at }] = events
  assert.ok(rating === 3 && isNow(at))
  assert.equal(waits(a, 'review-event', String(eventId)).data.rating, 3)
  const { result } = receiptOf(a, requestId)
  assert.deepEqual([result.kind, result.eventId, result.schedule.reps], ['answered', eventId, 1])
  assert.ok(result.schedule.due > String(at))
  const session = JSON.parse(String(events[0].response_json))?.sessionId ?? null
  return { result, session }
}
operation<Card>({
  name: 'the first review of a word that the newer program reviewed first',
  command: 'review.answer',
  make: reviewedThere,
  held: ({ entryId }) => [{ kind: 'exercise', id: exerciseOf(entryId), by: 'b' }],
  input: ({ entryId, headword }, { world }) => ({
    requestId: world.newId(),
    entryId,
    kind: 'recognition',
    rating: 3,
    prompt: {
      version: 2,
      kind: 'recognition',
      headword,
      reading: headword,
      meanings: ['meaning'],
      example: null
    },
    response: {
      sessionId: world.newId(),
      sequence: 1,
      choiceId: null,
      promptDigest: 'b'.repeat(64),
      dayStart: world.dayStart,
      dayEnd: new Date(Date.parse(world.dayStart) + DAY).toISOString()
    }
  }),
  ready: (page, { entryId }) => question(page, entryId),
  page: (page, input: { requestId: string }, _card, _stage, asked: Asked) =>
    page.review.submit({ requestId: input.requestId, ...asked }),
  refusal: 'rejected',
  failure: [thrown, failed],
  saved:
    (card, input: { requestId: string; response: { sessionId: string } }, { a }) =>
    (answer, onPage) => {
      const { result, session } = reviewed(card, input, a)
      answersOf(result, { ok: true, due: result.schedule.due })(answer, onPage)
      assert.ok(onPage ? session : session === input.response.sessionId, 'answered in a session')
    },
  writes: [reviewWrites]
})
operation<Card>({
  name: 'the first review of such a word, answered without a session',
  command: 'review.answer',
  make: reviewedThere,
  held: ({ entryId }) => [{ kind: 'exercise', id: exerciseOf(entryId), by: 'b' }],
  input: ({ entryId, headword }, { world }) => ({
    requestId: world.newId(),
    entryId,
    rating: 3,
    prompt: { headword, reading: headword, meanings: ['meaning'] }
  }),
  page: (page, input: { requestId: string }, { entryId }) =>
    page.review.answer(input.requestId, entryId, 3),
  refusal: 'rejected',
  failure: [thrown, failed],
  saved:
    (card, input: { requestId: string }, { a }) =>
    (answer, onPage) => {
      const { result, session } = reviewed(card, input, a)
      answersOf(result, { ok: true, due: result.schedule.due })(answer, onPage)
      assert.equal(session, null)
    },
  writes: [reviewWrites]
})

// Dictionaries.
const madeDictionary = ({ a }: Stage) => a.addDictionary('辞書')
const trashedDictionary = (stage: Stage) => {
  const id = madeDictionary(stage)
  stage.a.changeDictionary({ kind: 'trash', id })
  return id
}
// All dictionaries in their order; `changes` names what these acts change.
const changedIn = (
  before: readonly DictionaryRecord[],
  changes: Readonly<Record<string, Partial<DictionaryRecord>>>
): DictionaryRecord[] =>
  before
    .map((record) => ({ ...record, ...changes[record.id] }))
    .sort((x, y) => x.position - y.position)
for (const [name, make, change, becomes] of [
  [
    'another name for a dictionary',
    madeDictionary,
    { kind: 'rename', title: '新しい名前' },
    () => ({ title: '新しい名前' })
  ],
  [
    'a dictionary turned off',
    madeDictionary,
    { kind: 'enable', enabled: false },
    () => ({ enabled: false })
  ],
  [
    'a dictionary to the trash',
    madeDictionary,
    { kind: 'trash' },
    ({ trashedAt }: DictionaryRecord) => (assert.ok(isNow(trashedAt)), { trashedAt })
  ],
  [
    'a dictionary back from the trash',
    trashedDictionary,
    { kind: 'restore' },
    () => ({ trashedAt: null })
  ]
] as const)
  operation<string>({
    name,
    command: 'dictionaries.change',
    make,
    held: (id) => [{ kind: 'dictionary', id }],
    input: (id) => ({ ...change, id }),
    page: (page, input) => page.dictionary.change(input),
    refusal: 'rejected',
    failure: [thrown, failed],
    saved(id, _input, { a }) {
      const before = a.dictionaries.list()
      return (answer, onPage) => {
        const now = a.dictionaries.list()
        const record = now.find((item) => item.id === id)!
        const changes = becomes(record)
        assert.deepEqual(now, changedIn(before, { [id]: changes }))
        answersOf({ kind: 'changed', record }, { ok: true })(answer, onPage)
        const { data } = waits(a, 'dictionary', id)
        for (const [key, value] of Object.entries(changes))
          assert.equal(data[key], typeof value === 'boolean' ? Number(value) : value, key)
      }
    },
    writes: [{ dictionaries: changed, folder_rows: changed }]
  })
// Two that stand one after the other. The neighbour is written first, then the one that moves.
for (const [name, held] of [
  ['the neighbour is held, which is written first', 0],
  ['the dictionary itself is held, which is written last', 1]
] as const)
  operation<readonly [string, string]>({
    name: `the order of dictionaries, ${name}`,
    command: 'dictionaries.change',
    make: (stage) => [madeDictionary(stage), madeDictionary(stage)],
    held: (pair) => [{ kind: 'dictionary', id: pair[held] }],
    input: ([, id]) => ({ kind: 'move', id, direction: 'up' }),
    page: (page, input) => page.dictionary.change(input),
    refusal: 'rejected',
    failure: [thrown, failed],
    saved([neighbour, id], _input, { a }) {
      const place = (wanted: string) =>
        a.dictionaries.list().find((item) => item.id === wanted)!.position
      const [above, below] = [place(neighbour), place(id)]
      assert.ok(above < below)
      const should = changedIn(a.dictionaries.list(), {
        [id]: { position: above },
        [neighbour]: { position: below }
      })
      return (answer, onPage) => {
        const record = should.find((item) => item.id === id)
        answersOf({ kind: 'changed', record }, { ok: true })(answer, onPage)
        assert.deepEqual(a.dictionaries.list(), should)
        assert.equal(waits(a, 'dictionary', id).data.position, above)
        assert.equal(waits(a, 'dictionary', neighbour).data.position, below)
      }
    },
    writes: [{ dictionaries: '-2 +2', folder_rows: '-2 +2' }]
  })
const dictionaryWithLooks = ({ a }: Stage, count = 2) => {
  const id = a.addDictionary('辞書')
  for (let number = 1; number <= count; number++)
    a.saveLook(id, { css: `a { margin: ${number}px }` })
  return id
}
// The earlier looks of a dictionary, the oldest first. Each is a record of its own.
const VERSION = 'dictionary-style-version'
function looksOf(a: Computer, id: string) {
  const looks = rowsOf<{ id: string; revision: string }>(
    a,
    'SELECT id, revision FROM dictionary_style_versions WHERE dictionary_id = ? ORDER BY saved_at, id',
    id
  )
  const known = rowsOf<{ id: string }>(
    a,
    `SELECT id FROM folder_rows WHERE kind = '${VERSION}'
     AND json_extract(item, '$.data.dictionaryId') = ? ORDER BY id`,
    id
  )
  assert.deepEqual(
    known.map((row) => row.id),
    looks.map((row) => row.id).sort(),
    'each look has its row for the folder'
  )
  return looks
}
const MOST_LOOKS = 20
for (const [name, looks, held] of [
  ['the look of a dictionary', 2, (id: string) => ({ kind: 'dictionary-style', id })],
  [
    'one look more than are kept, of which the oldest is held',
    MOST_LOOKS,
    (id: string) => ({ kind: VERSION, id: looksOf(theA, id)[0].id })
  ]
] as const)
  operation<string>({
    name,
    command: 'dictionaries.saveStyle',
    make: (stage) => dictionaryWithLooks(stage, looks),
    held: (id) => [held(id)],
    input(id, { a }) {
      assert.equal(looksOf(a, id).length, looks)
      const now = a.dictionaries.styleOf({ id })
      assert.ok(now.kind === 'found')
      return {
        id,
        style: { ...DEFAULT_DICTIONARY_STYLE, mode: 'custom', css: 'p { margin: 0 }' },
        expectedRevision: now.revision
      }
    },
    page: (page, { id, style, expectedRevision }: Look) =>
      page.dictionary.saveStyle(id, style, expectedRevision),
    refusal: 'rejected',
    failure: [thrown, failed],
    saved(id, { style }: Look, { a }) {
      const before = looksOf(a, id).map((look) => look.revision)
      return (answer, onPage) => {
        const now = a.dictionaries.styleOf({ id })
        assert.ok(now.kind === 'found' && now.revision && !before.includes(now.revision))
        const { revision } = now
        answersOf({ kind: 'saved', revision }, { ok: true, revision })(answer, onPage)
        assert.deepEqual(now.style, style)
        const after = looksOf(a, id)
        assert.deepEqual(
          after.map((look) => look.revision),
          [...before, revision].slice(-MOST_LOOKS)
        )
        for (const [kind, record] of [
          ['dictionary-style', id],
          [VERSION, after.at(-1)!.id]
        ] as const)
          assert.deepEqual(JSON.parse(waits(a, kind, record).data.style), style)
      }
    },
    writes: [
      looks === MOST_LOOKS
        ? { dictionary_style_versions: changed, dictionary_styles: changed, folder_rows: '-2 +2' }
        : { dictionary_style_versions: added, dictionary_styles: changed, folder_rows: '-1 +2' }
    ]
  })
interface Look {
  readonly id: string
  readonly style: typeof DEFAULT_DICTIONARY_STYLE
  readonly expectedRevision: string | null
}
const purged = {
  dictionaries: changed,
  dictionary_style_versions: '-2 +0',
  dictionary_styles: changed,
  // The two looks go; the deletions of the dictionary and of its style take their places.
  folder_rows: '-4 +2'
}
interface Stored {
  readonly id: string
  readonly file: string
}
for (const [name, held] of [
  ['which is held', (id: string) => ({ kind: 'dictionary', id })],
  [
    'of which only the look is held, written after it',
    (id: string) => ({ kind: 'dictionary-style', id })
  ],
  [
    'of which only an earlier look is held, removed last',
    (id: string) => ({ kind: VERSION, id: looksOf(theA, id)[0].id })
  ]
] as const)
  operation<Stored>({
    name: `a dictionary deleted for good, ${name}`,
    command: 'dictionaries.purge',
    async make(stage) {
      const id = dictionaryWithLooks(stage)
      stage.a.changeDictionary({ kind: 'trash', id })
      const [{ digest }] = stage.a.dictionaries.list().find((item) => item.id === id)!.files
      const file = stage.a.part(`dictionaries/${id}/${digest}.mdx`)
      await put(file, id)
      return { id, file }
    },
    held: ({ id }) => [held(id)],
    input({ id }, { a }) {
      assert.equal(looksOf(a, id).length, 2)
      return { id }
    },
    page: (page, input: { id: string }) => page.dictionary.purge(input.id),
    refusal: 'rejected',
    failure: [thrown, thrown],
    saved({ id, file }, _input, { a }) {
      const should = a.dictionaries.list().filter((item) => item.id !== id)
      return (answer, onPage) => {
        answersOf({ kind: 'purged' }, { ok: true, filesKept: 0 })(answer, onPage)
        assert.deepEqual(a.dictionaries.list(), should)
        assert.deepEqual(looksOf(a, id), [])
        for (const kind of ['dictionary', 'dictionary-style'])
          assert.equal(waits(a, kind, id).deleted, true)
        assert.deepEqual(a.dictionaries.purge(a.deviceId, { id }), { kind: 'gone' })
        // Its files are the page's part of the work.
        assert.equal(existsSync(file), !onPage)
        if (onPage) assert.deepEqual(a.tasks.unfinished(), [])
      }
    },
    writes: [purged, { ...purged, tasks: added }],
    log: ['tasks'],
    async after({ id, file }, { client }) {
      assert.equal(await readFile(file, 'utf8'), id, 'its file is still there')
      assert.deepEqual(await client.call('tasks.unfinished', null), [], 'nothing goes on later')
    }
  })

// "When it is held for a newer program (decision 11), nothing is copied and the answer is
// `record_newer`": the same main file once more, whatever is missing of the dictionary.
for (const missing of [['甲.mdx', 'look.css'], ['look.css']])
  test(`a dictionary whose ${missing.join(' and ')} is missing, imported again: held for a newer program, nothing is written`, (t) =>
    onStage(t, async (stage) => {
      const { a, client } = stage
      const downloads = path.join(stage.world.directory, 'Downloads')
      const bytes: Record<string, Buffer> = {
        '甲.mdx': makeDictionary([{ key: '甲', body: '<p>甲</p>' }]).bytes,
        'look.css': Buffer.from('.d {}')
      }
      const files = Object.entries(bytes).map(([name, content]) => ({
        role: path.extname(name).slice(1),
        digest: createHash('sha256').update(content).digest('hex'),
        size: content.length,
        name
      }))
      for (const [name, content] of Object.entries(bytes))
        await put(path.join(downloads, name), content)
      const made = a.dictionaries.register(a.deviceId, { title: '辞書', files })
      assert.ok(made.kind === 'registered')
      const { id } = made.record
      for (const { name, digest, role } of files)
        if (!missing.includes(name))
          await put(a.part(`dictionaries/${id}/${digest}.${role}`), bytes[name])
      await a.pass()
      await stage.hold({ kind: 'dictionary', id })
      const [there, before] = [printOf(await treeOf(a.root), true), everything(a)]

      const current = async () => {
        const library = { name: 'source', root: a.root, files: [], warnings: [], truncated: false }
        return { ok: true as const, library }
      }
      const service = createDictionaryLibrary({
        database: Promise.resolve(client),
        library: { current },
        worker: threadHere(),
        pickMdx: async () => path.join(downloads, '甲.mdx')
      })
      const proposal = await service.proposeImport()
      assert.ok(proposal.ok, JSON.stringify(proposal))
      assert.deepEqual(await service.confirmImport(proposal.token, ['look.css']), {
        ok: false,
        code: 'record_newer'
      })
      assert.deepEqual(printOf(await treeOf(a.root), true), there, 'the folder is as it was')
      assert.deepEqual(a.tasks.unfinished(), [])
      assert.deepEqual(everything(a), before, 'and so is the database')
    }))

// Material.
const madeMaterial = (stage: Stage) => {
  const name = `本${++numbers}.pdf`
  const made = stage.a.addMaterial(name)
  stage.a.readTo(made.resourceId, 4)
  const moved = `別の所/${name}`
  stage.files.push({ relativePath: moved, name, kind: 'pdf', size: made.assetSize })
  return { ...made, moved }
}
type Material = ReturnType<typeof madeMaterial>
operation<Material>({
  name: 'the new place of a file of the material',
  command: 'resources.relocate',
  make: madeMaterial,
  held: ({ assetId }) => [{ kind: 'asset', id: assetId }],
  input: ({ assetId, assetSize, moved }) => ({ assetId, relativePath: moved, size: assetSize }),
  page: (page, input: { assetId: string; relativePath: string }) =>
    page.resources.relocate(input.assetId, input.relativePath),
  refusal: 'rejected',
  failure: [storage, failed],
  saved({ assetId, moved }, _input, { a }) {
    const should = a.resources
      .list()
      .map((asset) => (asset.assetId === assetId ? { ...asset, relativePath: moved } : asset))
    return (answer, onPage) => {
      const page = { ok: true, registered: 0, skipped: 0, imported: [], unsupported: [] }
      answersOf({ kind: 'moved' }, page)(answer, onPage)
      const sorted = (list: readonly { assetId: string }[]) =>
        [...list].sort((x, y) => (x.assetId < y.assetId ? -1 : 1))
      assert.deepEqual(sorted(a.resources.list()), sorted(should))
      assert.equal(waits(a, 'asset', assetId).data.relativePath, moved)
    }
  },
  writes: [{ assets: changed, folder_rows: changed, local_changes: added }]
})
operation<Material>({
  name: 'the page up to which was read',
  command: 'reader.savePosition',
  make: madeMaterial,
  held: ({ resourceId }) => [{ kind: 'reading-position', id: resourceId }],
  input: ({ resourceId }) => ({ resourceId, position: { kind: 'pdf-page', page: 5 } }),
  page: (page, input: { resourceId: string; position: { kind: 'pdf-page'; page: number } }) =>
    page.reader.savePosition(input.resourceId, input.position),
  refusal: 'rejected',
  failure: [storage, failed],
  saved:
    ({ resourceId }, { position }: { position: object }, { a }) =>
    (answer, onPage) => {
      answersOf({ kind: 'saved' }, { ok: true })(answer, onPage)
      assert.deepEqual(a.reading.position(resourceId), position)
      const { data } = waits(a, 'reading-position', resourceId)
      assert.deepEqual(JSON.parse(data.position), position)
    },
  writes: [{ folder_rows: changed, reading_positions: changed }]
})

// Speaking.
const recordingDigest = createHash('sha256').update(recording()).digest('hex')
const attempt = (id: string) => ({
  id,
  text: '春',
  language: 'ja-JP',
  durationMs: 1000,
  digest: recordingDigest
})
const assess = (id: string) =>
  ({ requestId: id, text: '春', language: 'ja-JP', audio: recording() }) as const
const assessed = {
  kind: 'assessed',
  engine: 'test',
  result: {
    pronunciation: 86,
    accuracy: 82,
    fluency: 90,
    completeness: 100,
    recognized: '春',
    words: [{ word: '春', accuracy: 82, errorType: 'None' }]
  }
}
const heard = { status: 'assessed', result: assessed.result }
const attemptOf = (id: string) => ({
  id,
  text: '春',
  language: 'ja-JP',
  durationMs: 1000,
  status: 'pending',
  result: null,
  error: null
})
// The attempt as it is kept, and as the page shows it with its recording.
function spoken(a: Computer, id: string, should: object, engine: string) {
  const record = a.speaking.get(id)
  assert.ok(record)
  const { createdAt, recording } = record
  const kept = {
    ...attemptOf(id),
    status: record.status,
    result: record.result,
    error: record.error
  }
  assert.deepEqual(kept, should)
  assert.equal(recording, `${id}.wav`)
  const { data } = waits(a, 'speaking-attempt', id)
  assert.deepEqual([data.status, data.error, data.engine], [kept.status, kept.error, engine])
  assert.equal(data.recordingDigest, recordingDigest)
  assert.deepEqual(JSON.parse(data.result ?? 'null'), kept.result)
  const url = `lingo-asset://speech/recordings/${id}.wav`
  const attempt = {
    ...kept,
    createdAt,
    recording: url,
    recordingState: 'available',
    keep: 'no',
    keepChange: null
  }
  return { record, page: { ok: true, attempt } }
}
operation<string>({
  // The page gives each recording an id of its own, so two computers never meet here by
  // themselves. Decision 11 names the answer all the same.
  name: 'a recording under the id of one of the newer program',
  command: 'speaking.begin',
  make: ({ b }, number) => (number ? b.world.newId() : b.speak('春')),
  held: (id) => [{ kind: 'speaking-attempt', id, by: 'b' }],
  input: attempt,
  page(page, _input, id, stage) {
    stage.azure = AZURE
    return page.speech.assess(assess(id))
  },
  refusal: 'rejected',
  failure: [thrown, failed],
  // On the page it is assessed at once.
  saved:
    (id, _input, { a }) =>
    (answer, onPage) => {
      const should = onPage ? { ...attemptOf(id), ...heard } : attemptOf(id)
      const { record, page } = spoken(a, id, should, onPage ? ASSESSMENT_ENGINE : '')
      answersOf({ kind: 'created', attempt: record }, page)(answer, onPage)
    },
  writes: [{ folder_rows: added, speaking_attempts: added }]
})
// Recorded while no service was set up: the attempt waits for its assessment.
async function waitingAttempt({ page, a }: Stage): Promise<string> {
  const id = a.world.newId()
  const kept = await page.speech.assess(assess(id))
  assert.ok(kept.ok && kept.attempt.status === 'pending', says(kept))
  return id
}
for (const [name, outcome, azure, again, becomes] of [
  ['the assessment of a recording, asked for again', assessed, AZURE, false, heard],
  ['the assessment of a recording that is sent again', assessed, AZURE, true, heard],
  [
    'an assessment that heard nothing',
    { kind: 'no_speech', engine: 'test' },
    { RecognitionStatus: 'NoMatch' },
    false,
    { status: 'no_speech' }
  ],
  [
    'an assessment without a network',
    { kind: 'failed', error: 'network' },
    null,
    false,
    { error: 'network' }
  ]
] as const)
  operation<string>({
    name,
    command: 'speaking.finish',
    make: waitingAttempt,
    held: (id) => [{ kind: 'speaking-attempt', id }],
    input: (id) => ({ id, outcome }),
    page(page, _input, id, stage) {
      stage.azure = azure
      return again ? page.speech.assess(assess(id)) : page.speech.retryAssessment(id)
    },
    refusal: 'rejected',
    failure: [thrown, failed],
    saved:
      (id, _input, { a }) =>
      (answer, onPage) => {
        const engine = onPage ? ASSESSMENT_ENGINE : 'test'
        const should = { ...attemptOf(id), ...becomes }
        const { record, page } = spoken(a, id, should, azure ? engine : '')
        answersOf(record, page)(answer, onPage)
      },
    writes: [{ folder_rows: changed, speaking_attempts: changed }],
    async after(id, { speechFolder }) {
      const kept = await readFile(path.join(speechFolder, 'recordings', `${id}.wav`))
      assert.ok(kept.equals(recording()), 'the recording is still there')
    }
  })

// The ids of words and cards are made from the id of the library, which A and B share.
let theA: Computer

const refusals = {
  rejected: () => ({ kind: 'rejected', reason: 'record_newer' }),
  code: () => ({ ok: false, code: 'record_newer' }),
  note: (input: unknown) => ({
    kind: 'not_committed',
    requestId: (input as { request: OperationRequest }).request.requestId,
    reason: 'record_newer'
  })
}
const pageRefusal = (refusal: Case<never>['refusal'], input: unknown) =>
  refusal === 'note' ? refusals.note(input) : refusals.code()

// --- the tests ------------------------------------------------------------------------------

test('each operation: refused with its reason, nothing changed, and only where a newer program wrote', (t) =>
  onStage(t, async (stage) => {
    const { a, b, client, page } = stage
    theA = a
    // More first reviews a day than there are cases here, on both computers.
    a.setLimit(100)
    b.setLimit(100)
    const all: { it: Case<unknown>; held: unknown; free: unknown[] }[] = []
    for (const it of cases as unknown as Case<unknown>[]) {
      const things: unknown[] = []
      for (let number = 0; number < 3; number++) things.push(await it.make(stage, number))
      all.push({ it, held: things[0], free: things.slice(1) })
    }
    assert.deepEqual(await page.speech.saveCredentials('azure', KEY), { ok: true })
    await a.pass()
    await b.pass()
    await stage.hold(...all.flatMap(({ it, held }) => it.held(held)))
    // The words and reviews that the other computer made for the counterparts never come here.
    const folder = printOf(await a.tree())

    const send = (it: Case<unknown>, input: unknown) =>
      ask(() => client.call(it.command, input as never))
    // What the page has read before stands; the act is what is refused, or fails.
    const press = async (it: Case<unknown>, input: unknown, thing: unknown) => {
      const ready = await it.ready?.(page, thing)
      return () => ask(() => it.page!(page, input as never, thing, stage, ready as never))
    }

    for (const { it, held } of all)
      await t.test(`refused: ${it.name}`, async (t) => {
        await t.test('by the use case', async () => {
          const before = everything(a)
          const input = it.input(held, stage)
          const answer = await send(it, input)
          assert.deepEqual(everything(a), before, 'nothing at all is changed')
          assert.deepEqual(answer, refusals[it.refusal](input))
        })
        if (it.page)
          await t.test('on the page', async () => {
            const before = everything(a, it.log)
            const input = it.input(held, stage)
            const answer = await (await press(it, input, held))()
            assert.deepEqual(everything(a, it.log), before, 'nothing at all is changed')
            await it.after?.(held, stage)
            assert.deepEqual(answer, pageRefusal(it.refusal, input))
          })
      })
    await t.test('the refusals leave nothing for the folder', async () => {
      assert.equal((await a.pass()).waiting, 0)
      assert.deepEqual(printOf(await a.tree()), folder)
    })

    for (const { it, free } of all)
      await t.test(`not held: ${it.name}`, async (t) => {
        const ways = [
          {
            way: 'by the use case',
            thing: free[0],
            act: async (input: unknown) => () => send(it, input),
            failure: it.failure[0],
            writes: it.writes[0]
          },
          {
            way: 'on the page',
            thing: free[1],
            act: (input: unknown) => press(it, input, free[1]),
            failure: it.failure[1],
            writes: it.writes[1] ?? it.writes[0]
          }
        ].slice(0, it.page ? 2 : 1)
        for (const { way, thing, act, failure, writes } of ways) {
          for (const [state, broken] of [
            ['a database that only reads', readOnly],
            ['a locked database', locked]
          ] as const)
            await t.test(`${way}, ${state} keeps its answer`, async () => {
              const before = everything(a)
              const go = await act(it.input(thing, stage))
              const answer = await broken(a, go)
              assert.deepEqual(answer, failure)
              assert.deepEqual(everything(a), before)
            })
          await t.test(`${way}, it is saved as before`, async () => {
            const input = it.input(thing, stage)
            const go = await act(input)
            const check = it.saved(thing, input as never, stage)
            const before = everything(a)
            const answer = await go()
            const written = writesBetween(before, everything(a))
            check(answer, way === 'on the page')
            assert.deepEqual(
              written,
              { folder_state: changed, ...writes },
              'this is written and nothing else'
            )
          })
        }
      })
  }))

test('the limit of new words a day, of which there is one record', (t) =>
  onStage(t, async (stage) => {
    const { a, client, page } = stage
    const answers = [
      () => client.call('review.settings', { newLimit: 5 }),
      () => page.review.settings(5)
    ]
    await t.test('not held', async () => {
      a.setLimit(9)
      const before = everything(a)
      const today = [thrown, failed]
      for (const [place, answer] of answers.entries()) {
        assert.deepEqual(await readOnly(a, () => ask(answer)), today[place])
        assert.deepEqual(await locked(a, () => ask(answer)), today[place])
      }
      assert.deepEqual(everything(a), before)
      for (const answer of answers) {
        a.setLimit(9)
        const before = everything(a)
        assert.deepEqual(await ask(answer), { ok: true })
        assert.equal(a.limit(), 5)
        const id = stableId(['review-settings', a.libraryId])
        assert.equal(waits(a, 'review-settings', id).data.newLimit, 5)
        assert.deepEqual(writesBetween(before, everything(a)), {
          folder_rows: changed,
          folder_state: changed,
          review_settings: changed
        })
      }
    })
    a.setLimit(9)
    await a.pass()
    await stage.hold({
      kind: 'review-settings',
      id: stableId(['review-settings', a.libraryId])
    })
    const before = everything(a)
    for (const [place, answer] of answers.entries())
      await t.test(`refused ${place ? 'on the page' : 'by the use case'}`, async () => {
        const given = await ask(answer)
        assert.deepEqual(everything(a), before)
        assert.equal(a.limit(), 9)
        assert.deepEqual(given, refusals.code())
      })
  }))

test('an answer taken back that the newer program has taken back already', (t) =>
  onStage(t, async (stage) => {
    const { a, b, client, page, world } = stage
    // An answer in the present session, and what the two ways to take it back say.
    async function answered() {
      const entryId = savedWord(stage)
      const asked = await question(page, entryId)
      const given = await page.review.submit({ requestId: world.newId(), ...asked })
      assert.ok(given.ok, says(given))
      const [{ id: eventId }] = a.sql<{ id: string }>(
        'SELECT id FROM review_events WHERE exercise_id = ?',
        exerciseOf(entryId)
      )
      const { sessionId } = asked
      return {
        entryId,
        eventId,
        ways: [
          (requestId = world.newId()) =>
            client.call('review.undo', { requestId, sessionId, eventId }),
          (requestId = world.newId()) => page.review.undo(sessionId, requestId)
        ]
      }
    }
    const own = await answered()
    await a.pass()
    // Only the computer of an answer takes it back, so this record comes from this computer
    // itself: from a newer program that ran before its database was put back. The line is a
    // real one, of an answer that B took back, with the id of this answer.
    const { headword, source } = freshEntry()
    const given = b.answer(b.saveWord(headword, source.sourceId), 3)
    b.undo(given)
    await b.pass()
    const record = (eventId: string) => stableId(['review-retract', eventId])
    const line = latest((await b.content()).lines, 'review-retraction', record(given.eventId))
    assert.equal(line?.data.eventId, given.eventId)
    await stage.hold({
      kind: 'review-retraction',
      id: record(own.eventId),
      data: { ...line.data, eventId: own.eventId }
    })
    const before = everything(a)
    for (const [place, way] of own.ways.entries())
      await t.test(`refused ${place ? 'on the page' : 'by the use case'}`, async () => {
        const answer = await ask(() => way())
        assert.deepEqual(everything(a), before)
        assert.deepEqual(answer, refusals.code())
      })
    for (const place of [0, 1])
      await t.test(`not held, ${place ? 'on the page' : 'by the use case'}`, async () => {
        const other = await answered()
        const way = other.ways[place]
        const before = everything(a)
        const today = [thrown, failed][place]
        assert.deepEqual(await readOnly(a, () => ask(() => way())), today)
        assert.deepEqual(await locked(a, () => ask(() => way())), today)
        assert.deepEqual(everything(a), before)
        const requestId = world.newId()
        const answer = await ask(() => way(requestId))
        assert.deepEqual(answer, { ok: true, kind: 'recognition', entryId: other.entryId })
        assert.deepEqual(receiptOf(a, requestId).result, answer)
        assert.deepEqual(
          rowsOf(a, 'SELECT id FROM review_retractions WHERE event_id = ?', other.eventId),
          [{ id: record(other.eventId) }]
        )
        assert.equal(
          waits(a, 'review-retraction', record(other.eventId)).data.eventId,
          other.eventId
        )
        assert.deepEqual(writesBetween(before, everything(a)), {
          folder_rows: added,
          folder_state: changed,
          operation_receipts: added,
          review_retractions: added
        })
        const { fresh } = a.review.queue({ dayStart: world.dayStart, scan: true })
        assert.ok(
          fresh.some((item) => item.entryId === other.entryId),
          'the word is new again'
        )
      })
  }))

test('a full disk keeps its answer', (t) =>
  onStage(t, async (stage) => {
    const { a, page } = stage
    const note = madeNote(stage)
    const dictionary = madeDictionary(stage)
    const css = `a { content: '${'x'.repeat(60_000)}' }`
    const look = { ...DEFAULT_DICTIONARY_STYLE, mode: 'custom', css } as const
    const long = editRequest(a, note, '長'.repeat(200_000))
    const before = everything(a)
    await full(a, async () => {
      assert.deepEqual(await ask(() => page.notes.save(long)), storage)
      assert.match(String(a.failures.at(-1)), /full/, 'SQLite says so itself')
      assert.deepEqual(await ask(() => page.dictionary.saveStyle(dictionary, look, null)), failed)
      assert.match(String(a.failures.at(-1)), /full/)
    })
    assert.deepEqual(everything(a), before)
    const saved = await page.notes.save(long)
    const now = a.noteNow(note).note
    assert.ok(saved.kind === 'committed' && saved.revision === now.revision)
    assert.deepEqual([now.title, textOf(now.bodyJson)], ['新しい題', '長'.repeat(200_000)])
    const kept = await page.dictionary.saveStyle(dictionary, look, null)
    const styled = a.dictionaries.styleOf({ id: dictionary })
    assert.ok(kept.ok && styled.kind === 'found' && styled.revision === kept.revision)
    assert.deepEqual(styled.style, look)
  }))

test('speaking: a refusal for another reason names that reason', (t) =>
  onStage(t, async ({ a, client, page }) => {
    const before = everything(a)
    const id = a.world.newId()
    const answer = await client.call('speaking.begin', { ...attempt(id), durationMs: 32_000 })
    assert.equal(answer.kind, 'rejected')
    const { reason } = answer as { reason?: unknown }
    assert.ok(typeof reason === 'string' && reason && reason !== 'record_newer', says(answer))
    assert.deepEqual(await page.speech.assess({ ...assess(id), language: 'fr-FR' as never }), {
      ok: false,
      code: 'invalid_request'
    })
    assert.deepEqual(everything(a), before)
  }))

test('the cards of the assistant get the reason and count nothing as done', (t) =>
  onStage(t, async (stage) => {
    const { a, page, world } = stage
    const note = madeNote(stage)
    const kept = savedWord(stage)
    const removed = freshEntry()
    const removedId = a.saveWord(removed.headword, removed.source.sourceId)
    a.unsaveWord(removedId)
    const exampleId = a.saveExample(kept, '春が来た。')
    await a.pass()
    await stage.hold(
      { note },
      { kind: 'entry-save', id: saveOf(kept) },
      { kind: 'entry-save', id: saveOf(removedId) },
      { kind: 'word-example', id: exampleId }
    )
    const before = everything(a)
    const gate: SendGate = { record: async () => true, canApply: () => true }
    const items: [ChangeKind, Partial<ChangeItem>][] = [
      ['add-words', { entry: removed }],
      ['remove-words', { entryId: kept }],
      ['delete-examples', { exampleId }],
      ['trash-notes', { noteId: note, revision: a.noteNow(note).note.revision }]
    ]
    for (const [kind, given] of items)
      await t.test(kind, async () => {
        const item = {
          key: 'one',
          label: '',
          detail: null,
          selected: true,
          problem: null,
          requestId: world.newId(),
          ...given
        }
        const result = await sendChangeItems(
          { kind, proposalId: 'p', entryId: kept, items: [item] },
          { gate, api: page, live: () => true, done: () => assert.fail('it was not done') }
        )
        assert.equal(result.error, 'record_newer')
      })
    for (const request of [editRequest(a, note), appendRequest(a, note)])
      await t.test(request.useCase, async () => {
        assert.deepEqual(await sendNoteOperation(gate, 'p', request, page.notes), {
          sent: true,
          result: refusals.note({ request })
        })
      })
    await t.test('examples', async () => {
      const request = {
        requestId: world.newId(),
        target: { kind: 'entry', entryId: removedId },
        addToWords: true,
        model: 'test-model',
        examples: [example]
      } as const
      assert.deepEqual(await sendExampleSave(gate, 'p', request, page.words), {
        sent: true,
        result: refusals.code()
      })
    })
    assert.deepEqual(everything(a), before)
  }))

// The interface for the code. `sendChangeItems` answers with `failures` beside `error`: the key
// and the own reason of every item that was sent and failed, in the order of the card. Without
// such an item it is left out. Which reason `error` gives when there are several is free.
test('a card of several: each item keeps its own result, and the newer program is not forgotten', (t) =>
  onStage(t, async (stage) => {
    const { a, page, world } = stage
    const word = savedWord(stage)
    let sentence = 0
    interface Thing {
      readonly id: string
      readonly entry?: Entry
    }
    interface Kind {
      readonly kind: ChangeKind
      make(): Thing
      held(thing: Thing): Held
      item(thing: Thing): Partial<ChangeItem>
      // Why the other item fails: the database is locked, or the note was edited meanwhile.
      readonly other: string
      // What the item that goes through leaves, and what the card is told of it.
      done(thing: Thing): Partial<ChangeItem> | undefined
      readonly writes: Writes
    }
    const kinds: Kind[] = [
      {
        kind: 'add-words',
        make() {
          const entry = freshEntry()
          const id = a.saveWord(entry.headword, entry.source.sourceId)
          a.unsaveWord(id)
          return { id, entry }
        },
        held: ({ id }) => ({ kind: 'entry-save', id: saveOf(id) }),
        item: ({ entry }) => ({ entry }),
        other: 'database_unavailable',
        done({ id }) {
          listed(a, id, true)
          return { entryId: id }
        },
        writes: { entry_saves: changed, folder_rows: changed }
      },
      {
        kind: 'remove-words',
        make: () => ({ id: savedWord(stage) }),
        held: ({ id }) => ({ kind: 'entry-save', id: saveOf(id) }),
        item: ({ id }) => ({ entryId: id }),
        other: 'database_unavailable',
        done: ({ id }) => void listed(a, id, false),
        writes: { entry_saves: changed, folder_rows: changed }
      },
      {
        kind: 'delete-examples',
        make: () => ({ id: a.saveExample(word, `${++sentence}番目の例文。`) }),
        held: ({ id }) => ({ kind: 'word-example', id }),
        item: ({ id }) => ({ exampleId: id }),
        other: 'database_unavailable',
        done: ({ id }) => void assert.equal(waits(a, 'word-example', id).deleted, true),
        writes: { folder_rows: changed, word_examples: changed }
      },
      {
        kind: 'trash-notes',
        make: () => ({ id: madeNote(stage) }),
        held: ({ id }) => ({ note: id }),
        item: ({ id }) => ({ noteId: id, revision: a.noteNow(id).note.revision }),
        other: 'conflict',
        done({ id }) {
          const { note, deleted } = a.noteNow(id)
          assert.ok(deleted)
          return { revision: note.revision }
        },
        writes: { ...moved, folder_rows: added }
      }
    ]
    const orders = [
      ['other', 'held', 'free'],
      ['held', 'other', 'free']
    ] as const
    const cards = kinds.flatMap((it) =>
      orders.map((order) => ({
        it,
        order,
        things: { other: it.make(), held: it.make(), free: it.make() }
      }))
    )
    await a.pass()
    await stage.hold(...cards.map(({ it, things }) => it.held(things.held)))
    for (const { it, order, things } of cards)
      await t.test(`${it.kind}: ${order.join(', ')}`, async () => {
        const items = order.map((key): ChangeItem => ({
          key,
          label: '',
          detail: null,
          selected: true,
          problem: null,
          requestId: world.newId(),
          ...it.item(things[key])
        }))
        if (it.kind === 'trash-notes') a.editNote(things.other.id, 'その間に直した文')
        // Each item is one call.
        let calls = 0
        const inTurn =
          <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
          (...args: A) =>
            order[calls++] === 'other' && it.kind !== 'trash-notes'
              ? locked(a, () => call(...args))
              : call(...args)
        const told: [string, Partial<ChangeItem> | undefined][] = []
        const before = everything(a)
        const result = await sendChangeItems(
          { kind: it.kind, proposalId: 'p', entryId: word, items },
          {
            gate: { record: async () => true, canApply: () => true },
            api: {
              words: {
                save: inTurn(page.words.save),
                unsave: inTurn(page.words.unsave),
                deleteExample: inTurn(page.words.deleteExample),
                saveExamples: inTurn(page.words.saveExamples)
              },
              notes: { life: inTurn(page.notes.life), save: inTurn(page.notes.save) }
            },
            live: () => true,
            done: (key, update) => void told.push([key, update])
          }
        )
        assert.equal(calls, 3)
        assert.deepEqual(told, [['free', it.done(things.free)]], 'one is done')
        assert.deepEqual(writesBetween(before, everything(a)), {
          folder_state: changed,
          ...it.writes
        })
        const reasons = { other: it.other, held: 'record_newer' }
        assert.ok(Object.values(reasons).includes(String(result.error)), says(result))
        assert.deepEqual(
          result.failures,
          order.flatMap((key) => (key === 'free' ? [] : [{ key, code: reasons[key] }]))
        )
      })
  }))

// --- speaking: what a refusal must not cost ---------------------------------------------------

const KEY = { key: '0123456789abcdef0123456789abcdef', region: 'japaneast' }

const storeOf = ({ speechFolder }: Stage) =>
  inspectingSpeech.run(true, async () => printOf(await treeOf(speechFolder), true))

test('speaking: an attempt known as held is refused before anything is sent, read or changed', (t) =>
  onStage(
    t,
    async (stage) => {
      const { a, b, page, uses } = stage
      const held = await waitingAttempt(stage)
      const free = await waitingAttempt(stage)
      const there = b.speak('春')
      assert.deepEqual(await page.speech.saveCredentials('azure', KEY), { ok: true })
      await a.pass()
      await b.pass()
      await stage.hold(
        { kind: 'speaking-attempt', id: held },
        { kind: 'speaking-attempt', id: there, by: 'b' }
      )
      const store = await storeOf(stage)
      const before = everything(a)
      for (const [name, way] of [
        ['asked for again', () => page.speech.retryAssessment(held)],
        ['sent again with its recording', () => page.speech.assess(assess(held))],
        ['a recording under an id that is held', () => page.speech.assess(assess(there))]
      ] as const)
        await t.test(name, async () => {
          stage.sent = uses.length = 0
          const answer = await way()
          assert.equal(stage.sent, 0, 'nothing is sent')
          assert.deepEqual(await storeOf(stage), store, 'the store is as it was')
          assert.deepEqual(uses, [], 'no recording is asked for, read or written')
          assert.deepEqual(everything(a), before)
          assert.deepEqual(answer, refusals.code())
        })
      // The same act on one that is not held does all of this, so that it would be seen above.
      await t.test('not held: it is read, sent once, and assessed', async () => {
        stage.sent = uses.length = 0
        const answer = await page.speech.retryAssessment(free)
        assert.ok(answer.ok && answer.attempt.status === 'assessed', says(answer))
        assert.deepEqual(answer.attempt.result, assessed.result)
        assert.equal(stage.sent, 1)
        assert.ok(uses.includes(`local readback ${free}.wav`))
        assert.deepEqual(await storeOf(stage), store, 'retrying does not rewrite the recording')
        assert.deepEqual(await page.speech.retryAssessment(free), answer)
        assert.equal(stage.sent, 1, 'what is assessed is not sent again')
      })
    },
    { observeAudio: true }
  ))

// One property over every path of an assessment: from the moment at which the attempt is held,
// whatever that moment is, nothing more is sent and nothing at all is changed.
test('speaking: once an attempt is held nothing more is sent, on every way and at every moment', (t) =>
  onStage(
    t,
    async (stage) => {
      const { a, b, page, speechFolder, world } = stage
      const status = (code: number) => () => new Response('{}', { status: code })
      const success = () => AZURE
      // What the service answers first. `again`: today it is then asked a second time.
      const firsts = [
        { answer: 'no network', of: () => null, again: true, error: 'network' },
        { answer: '500', of: status(500), again: true, error: 'service_unavailable' },
        { answer: '503', of: status(503), again: true, error: 'service_unavailable' },
        { answer: 'success', of: success, again: false, error: null },
        { answer: 'nothing heard', of: () => ({ RecognitionStatus: 'NoMatch' }), again: false },
        { answer: '401', of: status(401), again: false, error: 'unauthorized' }
      ] as const
      const ways = [
        {
          way: 'first assessment',
          isNew: true,
          go: (id: string) => page.speech.assess(assess(id))
        },
        { way: 'same id again', isNew: false, go: (id: string) => page.speech.assess(assess(id)) },
        { way: 'retry', isNew: false, go: (id: string) => page.speech.retryAssessment(id) }
      ] as const
      const moments = [
        'before the start',
        'after the recording was read',
        'during the first request',
        'during the second request'
      ] as const
      const cases = []
      for (const moment of moments)
        for (const { way, isNew, go } of ways)
          for (const first of firsts) {
            if (moment === 'during the second request' && !first.again) continue
            // These two differ from the others only in what is then to be written.
            const other = first.answer === 'nothing heard' || first.answer === '401'
            if (other && moment !== 'during the first request') continue
            // A new recording is here only once it is assessed. Before that it can be held only
            // as a record of the other computer under the same id.
            const early = moment === 'before the start'
            const id = !isNew ? await waitingAttempt(stage) : early ? b.speak('春') : world.newId()
            const by = isNew && early ? 'b' : 'a'
            cases.push({ moment, way, isNew, first, go, id, by } as const)
          }
      const free = []
      for (const { way, isNew, go } of ways)
        for (const first of firsts)
          for (const second of first.again ? [success, first.of] : [success])
            free.push({
              way,
              go,
              first,
              second,
              id: isNew ? world.newId() : await waitingAttempt(stage)
            })
      assert.deepEqual(await page.speech.saveCredentials('azure', KEY), { ok: true })
      await a.pass()
      await b.pass()
      await stage.hold(
        ...cases
          .filter(({ moment }) => moment === 'before the start')
          .map(({ id, by }) => ({ kind: 'speaking-attempt', id, by }))
      )

      // The state in the moment in which the attempt is held; from then on it must stay.
      const now = async () => ({
        sent: stage.sent,
        uses: [...stage.uses],
        database: everything(a),
        store: await storeOf(stage)
      })
      for (const { moment, way, isNew, first, go, id, by } of cases)
        await t.test(`held ${moment}: ${way}, ${first.answer}`, async () => {
          stage.sent = stage.uses.length = 0
          let then: Awaited<ReturnType<typeof now>> | null = null
          const becomesHeld = async () => {
            assert.equal(then, null)
            // The other computer has to know a record before it can change it.
            if (isNew) await a.pass()
            await stage.hold({ kind: 'speaking-attempt', id })
            then = await now()
          }
          if (moment === 'before the start') then = await now()
          stage.read =
            moment === 'after the recording was read'
              ? async () => {
                  // On a first assessment, the write is read back before the attempt
                  // exists. Only the later assessment read can race a newer record.
                  if (isNew && !a.sql('SELECT id FROM speaking_attempts WHERE id=?', id).length)
                    return
                  stage.read = null
                  await becomesHeld()
                }
              : null
          stage.during = async () => {
            stage.azure = stage.sent === 1 ? first.of() : AZURE
            if (moment === 'during the first request' && stage.sent === 1) await becomesHeld()
            if (moment === 'during the second request' && stage.sent === 2) await becomesHeld()
          }
          const answer = await go(id)
          assert.ok(then, 'the moment came')
          assert.equal(stage.sent, then.sent, 'nothing is sent once it is held')
          assert.deepEqual(answer, refusals.code())
          if (by === 'a') {
            const kept = await inspectingSpeech.run(true, () =>
              readFile(path.join(speechFolder, 'recordings', `${id}.wav`))
            )
            assert.ok(kept.equals(recording()), 'the recording is still there')
          }
          assert.deepEqual(await page.speech.retryAssessment(id), refusals.code())
          assert.deepEqual(
            await now(),
            then,
            'nothing at all is sent, read or changed, also when asked again'
          )
        })
      for (const { way, go, first, second, id } of free)
        await t.test(
          `never held: ${way}, ${first.answer}${first.again ? (second === success ? ', then success' : ' twice') : ''}`,
          async () => {
            stage.sent = 0
            stage.read = null
            stage.during = async () => {
              stage.azure = (stage.sent === 1 ? first.of : second)()
            }
            const answer = await go(id)
            assert.equal(stage.sent, first.again ? 2 : 1, 'sent as often as today')
            assert.ok(answer.ok, says(answer))
            const { status, result, error } = answer.attempt
            assert.deepEqual(
              { status, result, error },
              first.answer === 'nothing heard'
                ? { status: 'no_speech', result: null, error: null }
                : first.answer === 'success' || (first.again && second === success)
                  ? { ...heard, error: null }
                  : { status: 'pending', result: null, error: first.error }
            )
          }
        )
    },
    { observeAudio: true }
  ))

// --- the page of a note -----------------------------------------------------------------------

function openNote({ a, page, world }: Stage, noteId: string) {
  const sent: OperationRequest[] = []
  const session = new NoteSession(
    {
      save(request) {
        sent.push(request)
        return page.notes.save(request)
      },
      reconcile: (request) => page.notes.reconcile(request)
    },
    a.libraryId,
    a.noteNow(noteId).note,
    world.newId
  )
  // Types as the editor does. The copy is made before the session gets the text, so that
  // nothing the session does with it, also at once, can change what is compared.
  function type(title: string, text: string) {
    const typed = { title, bodyJson: bodyOf(text) }
    const copy = structuredClone(typed)
    session.update(typed)
    return copy
  }
  return { session, sent, type }
}

test('the page of a held note keeps what is typed, knows why, and sends nothing more by itself', (t) =>
  onStage(t, async (stage) => {
    const { a } = stage
    const cases = [
      { name: 'typed once', note: madeNote(stage), meanwhile: false },
      { name: 'typed on during the first save', note: madeNote(stage), meanwhile: true }
    ]
    await a.pass()
    await stage.hold(...cases.map(({ note }) => ({ note })))
    const before = everything(a)
    for (const { name, note, meanwhile } of cases)
      await t.test(name, async () => {
        const { session, sent, type } = openNote(stage, note)
        const refusal = { noteId: note, state: 'failed', reason: 'record_newer' }
        const first = type('打った題', '打った文')
        assert.deepEqual(session.current(), first)
        const saving = session.flush()
        let typed = first
        if (meanwhile) {
          typed = type('保存の間の題', '保存の間に打った文')
          // The clock of the page asks to save it too.
          void session.flush()
        }
        assert.deepEqual(session.current(), typed, 'the text is there while it is saved')
        await saving
        assert.deepEqual(session.current(), typed, 'the text is there after the refusal')
        assert.deepEqual(session.snapshot(), refusal)
        assert.equal(sent.length, 1, 'what was refused is not sent again')
        const { changes } = sent[0].input as {
          changes: { title: { value: string }; body: { json: string } }
        }
        assert.deepEqual({ title: changes.title.value, bodyJson: changes.body.json }, first)

        for (const text of ['拒まれた後に打った文', 'もう一度打った文']) {
          const last = type('最後の題', text)
          assert.deepEqual(session.current(), last)
          assert.deepEqual(session.snapshot(), refusal, 'the reason stays')
          // What the clock of the page, the end of the title and leaving the page call.
          await session.flush()
          await session.flush()
          assert.deepEqual(session.current(), last)
          assert.deepEqual(session.snapshot(), refusal)
          assert.equal(sent.length, 1)
        }
      })
    assert.deepEqual(everything(a), before)
  }))

test('the page of a note: after a failure of the database it can be tried again', (t) =>
  onStage(t, async (stage) => {
    const { a } = stage
    const note = madeNote(stage)
    const { session, sent, type } = openNote(stage, note)
    const typed = type('打った題', '打った文')
    await readOnly(a, () => session.flush())
    assert.deepEqual(session.snapshot(), {
      noteId: note,
      state: 'failed',
      reason: 'storage_error'
    })
    assert.deepEqual(session.current(), typed)
    await session.retry()
    assert.equal(session.snapshot().state, 'saved')
    assert.equal(sent.length, 2)
    assert.deepEqual(sent[1], sent[0], 'the same request')
    const saved = a.noteNow(note).note
    assert.deepEqual({ title: saved.title, bodyJson: saved.bodyJson }, typed)
  }))
