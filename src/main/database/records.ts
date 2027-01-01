import { EMPTY_NOTE_BODY, removeNoteTraces } from './note-purge'
import { NOTE_FORMAT } from './notes'
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { inspectNoteBody } from '../modules/notes'
import { defaultNoteBudgets } from '../use-cases/note-operations'
import { normalizeRelativePath } from '../modules/resources'
import { materialPath } from '../modules/library'
import { isEdition } from '../modules/resources'
import { ASSET_FORMAT, RESOURCE_FORMAT } from './resources'
import { READING_FORMAT } from './reading'
import { DICTIONARY_FORMAT, DICTIONARY_STYLE_FORMAT } from './dictionaries'
import { WORDS_FORMAT, EXAMPLES_FORMAT } from './words'
import {
  REVIEW_FORMAT,
  REVIEW_EVENT_FORMAT,
  REVIEW_RETRACTION_FORMAT,
  REVIEW_SETTINGS_FORMAT
} from './review'
import { SPEAKING_FORMAT } from './speaking'

interface SyncRecord {
  readonly entity: string
  readonly id: string
  readonly baseSeq: number | null
  readonly serverSeq?: number
  readonly changeId: string
  readonly deleted: boolean
  readonly deviceId: string
  readonly updatedAt: string
  readonly formatVersion: number
  readonly data: string
}

// Simple synchronized entities: data key, table column, value type.
type SimpleEntity =
  | 'resource'
  | 'asset'
  | 'reading-position'
  | 'dictionary'
  | 'dictionary-style'
  | 'language-entry'
  | 'entry-save'
  | 'excerpt'
  | 'encounter'
  | 'exercise'
  | 'review-event'
  | 'review-retraction'
  | 'setting'
  | 'review-settings'
  | 'speaking-attempt'
  | 'word-example'
  | 'managed-asset'
const SIMPLE_ENTITIES: readonly SimpleEntity[] = [
  'resource',
  'asset',
  'reading-position',
  'dictionary',
  'dictionary-style',
  // Entries before the records that point to them.
  'language-entry',
  'entry-save',
  'excerpt',
  'encounter',
  'exercise',
  'review-event',
  'review-retraction',
  'setting',
  'review-settings',
  'speaking-attempt',
  'word-example',
  'managed-asset'
]
export const isSimple = (entity: string): entity is SimpleEntity =>
  (SIMPLE_ENTITIES as readonly string[]).includes(entity)
export const SIMPLE: Record<
  SimpleEntity,
  {
    readonly table:
      | 'resources'
      | 'assets'
      | 'reading_positions'
      | 'dictionaries'
      | 'dictionary_styles'
      | 'language_entries'
      | 'entry_saves'
      | 'excerpts'
      | 'encounters'
      | 'exercises'
      | 'review_events'
      | 'review_retractions'
      | 'library_settings'
      | 'review_settings'
      | 'speaking_attempts'
      | 'word_examples'
      | 'managed_assets'
    readonly format: number
    readonly fields: readonly (readonly [
      string,
      string,
      'string' | 'integer' | 'nullable-string' | 'json'
    ])[]
  }
> = {
  'managed-asset': {
    table: 'managed_assets',
    format: 1,
    fields: [
      ['revision', 'revision', 'string'],
      ['mime', 'mime', 'string'],
      ['size', 'size', 'integer'],
      ['width', 'width', 'integer'],
      ['height', 'height', 'integer'],
      ['name', 'name', 'string']
    ]
  },
  'word-example': {
    table: 'word_examples',
    format: EXAMPLES_FORMAT,
    fields: [
      ['entryId', 'entry_id', 'string'],
      ['ja', 'ja', 'string'],
      ['reading', 'reading', 'nullable-string'],
      ['zh', 'zh', 'nullable-string'],
      ['source', 'source', 'string'],
      ['model', 'model', 'nullable-string'],
      ['edited', 'edited', 'integer'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  resource: {
    table: 'resources',
    format: RESOURCE_FORMAT,
    fields: [
      ['name', 'name', 'string'],
      ['kind', 'kind', 'string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  asset: {
    table: 'assets',
    format: ASSET_FORMAT,
    fields: [
      ['resourceId', 'resource_id', 'string'],
      ['relativePath', 'relative_path', 'string'],
      ['originalName', 'original_name', 'string'],
      ['size', 'size', 'integer'],
      ['fingerprint', 'fingerprint', 'nullable-string']
    ]
  },
  // 0083: the position is checked when it is read (parsePosition), so a malformed
  // one from another computer is ignored instead of blocking sync.
  'reading-position': {
    table: 'reading_positions',
    format: READING_FORMAT,
    fields: [
      ['position', 'position_json', 'string'],
      ['edition', 'edition', 'string']
    ]
  },
  // 0085: the file list is checked when read (parseFiles); a damaged one is skipped.
  dictionary: {
    table: 'dictionaries',
    format: DICTIONARY_FORMAT,
    fields: [
      ['title', 'title', 'string'],
      ['files', 'files_json', 'string'],
      ['createdAt', 'created_at', 'string'],
      // 0108 (format 2); format-1 records take the defaults below.
      ['enabled', 'enabled', 'integer'],
      ['position', 'position', 'integer'],
      ['trashedAt', 'trashed_at', 'nullable-string']
    ]
  },
  // 0108: the style is checked when read (parseDictionaryStyle); a bad one shows
  // the dictionary's original look.
  'dictionary-style': {
    table: 'dictionary_styles',
    format: DICTIONARY_STYLE_FORMAT,
    fields: [
      ['revision', 'revision', 'string'],
      ['style', 'style_json', 'string']
    ]
  },
  // 0086: values are checked again when read (sources, anchors); bad ones are skipped.
  'language-entry': {
    table: 'language_entries',
    format: WORDS_FORMAT,
    fields: [
      ['language', 'language', 'string'],
      ['headword', 'headword', 'string'],
      ['reading', 'reading', 'string'],
      ['source', 'source_json', 'nullable-string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  'entry-save': {
    table: 'entry_saves',
    format: WORDS_FORMAT,
    fields: [
      ['entryId', 'entry_id', 'string'],
      ['savedAt', 'saved_at', 'string']
    ]
  },
  excerpt: {
    table: 'excerpts',
    format: 2,
    fields: [
      ['resourceId', 'resource_id', 'string'],
      ['assetId', 'asset_id', 'string'],
      ['edition', 'edition', 'string'],
      ['anchor', 'anchor_json', 'string'],
      ['text', 'text', 'string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  encounter: {
    table: 'encounters',
    format: WORDS_FORMAT,
    fields: [
      ['entryId', 'entry_id', 'string'],
      ['excerptId', 'excerpt_id', 'string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  // 0087: answers are only ever added; the schedule is replayed from them.
  exercise: {
    table: 'exercises',
    format: REVIEW_FORMAT,
    fields: [
      ['entryId', 'entry_id', 'string'],
      ['kind', 'kind', 'string'],
      ['prompt', 'prompt_json', 'string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  'review-event': {
    table: 'review_events',
    format: REVIEW_EVENT_FORMAT,
    fields: [
      ['exerciseId', 'exercise_id', 'string'],
      ['rating', 'rating', 'integer'],
      ['reviewedAt', 'reviewed_at', 'string'],
      ['scheduler', 'scheduler', 'string'],
      ['response', 'response_json', 'nullable-string']
    ]
  },
  'review-retraction': {
    table: 'review_retractions',
    format: REVIEW_RETRACTION_FORMAT,
    fields: [
      ['eventId', 'event_id', 'string'],
      ['createdAt', 'created_at', 'string']
    ]
  },
  setting: {
    table: 'library_settings',
    format: 1,
    fields: [['value', 'value_json', 'json']]
  },
  'review-settings': {
    table: 'review_settings',
    format: REVIEW_SETTINGS_FORMAT,
    fields: [['newLimit', 'new_limit', 'integer']]
  },
  // The legacy recording name is retained for older rows. Only the digest
  // and the current Keep change identify a playable folder copy.
  'speaking-attempt': {
    table: 'speaking_attempts',
    format: SPEAKING_FORMAT,
    fields: [
      ['text', 'target_text', 'string'],
      ['language', 'language', 'string'],
      ['status', 'status', 'string'],
      ['result', 'result_json', 'nullable-string'],
      ['error', 'error', 'nullable-string'],
      ['durationMs', 'duration_ms', 'integer'],
      ['recording', 'recording', 'nullable-string'],
      ['recordingDigest', 'recording_digest', 'nullable-string'],
      ['engine', 'engine', 'string'],
      ['createdAt', 'created_at', 'string'],
      ['source', 'source_json', 'nullable-string']
    ]
  }
}

// Stored style text (JSON) arriving by sync: 64 KB of CSS can grow when escaped.
const MAX_SYNCED_STYLE_LENGTH = 4 * 64 * 1024

const DICTIONARY_V1_DEFAULTS: Record<string, SQLInputValue> = {
  enabled: 1,
  position: 0,
  trashedAt: null
}

interface NoteData {
  readonly revision: string
  readonly titleRevision: string
  readonly bodyRevision: string
  readonly title: string
  readonly bodyJson: string
  readonly createdAt: string
  // 0115: deleted forever (format 2); title and body are then empty.
  readonly purged?: boolean
}

export function simpleRecord(entity: SimpleEntity, row: Record<string, unknown>): SyncRecord {
  const data: Record<string, unknown> = {}
  for (const [key, column, type] of SIMPLE[entity].fields) {
    data[key] = type === 'json' ? JSON.parse(String(row[column])) : (row[column] ?? null)
  }
  return {
    entity,
    id: String(row.id),
    baseSeq: row.server_seq === null ? null : Number(row.server_seq),
    changeId: String(row.change_id),
    deleted: row.deleted === 1,
    deviceId: String(row.device_id),
    updatedAt: String(row.updated_at),
    formatVersion: Number(row.format_version),
    data: JSON.stringify(data)
  }
}
export function simpleValues(entity: SimpleEntity, record: SyncRecord) {
  const { fields } = SIMPLE[entity]
  const raw = JSON.parse(record.data) as Record<string, unknown>
  if (
    (entity === 'asset' || entity === 'excerpt' || entity === 'reading-position') &&
    record.formatVersion !== 2
  )
    throw Error('Invalid format')
  if (
    entity === 'speaking-attempt' &&
    raw.source != null &&
    !isEdition(JSON.parse(String(raw.source))?.edition)
  )
    throw Error('Invalid edition')
  if (entity === 'asset') {
    const path = raw.relativePath
    const name = raw.originalName
    if (
      typeof path !== 'string' ||
      !path.startsWith('files/') ||
      !materialPath(path) ||
      !isEdition(raw.fingerprint) ||
      Number(raw.size) < 0 ||
      typeof name !== 'string' ||
      !name ||
      /[\\/\0]/.test(name) ||
      name !== name.normalize('NFC')
    )
      throw Error('Invalid material')
  }
  const values: SQLInputValue[] = fields.map(([key, , type]) => {
    if (type === 'json') {
      const json = JSON.stringify(raw[key])
      if (
        !/^[a-zA-Z0-9.-]{1,100}$/.test(record.id) ||
        json === undefined ||
        Buffer.byteLength(json) > 4096
      )
        throw Error('Invalid setting')
      return json
    }
    if (key === 'edition') {
      if (!isEdition(raw.edition)) throw Error('Invalid edition')
    }
    if (entity === 'speaking-attempt' && key === 'recordingDigest') {
      if (record.formatVersion < 3) return null
      if (
        raw?.[key] !== null &&
        (typeof raw?.[key] !== 'string' || !/^[0-9a-f]{64}$/.test(raw[key]))
      )
        throw Error('Invalid recording digest')
    }
    // Format-1 answers from an older backup have no response metadata, and
    // format-1 dictionaries no organization: enabled, first, not in the bin.
    const value =
      record.formatVersion === 1 &&
      ((entity === 'review-event' && key === 'response') ||
        (entity === 'speaking-attempt' && key === 'source'))
        ? null
        : record.formatVersion === 1 && entity === 'dictionary' && key in DICTIONARY_V1_DEFAULTS
          ? DICTIONARY_V1_DEFAULTS[key]
          : raw?.[key]
    if (
      type === 'integer'
        ? !Number.isSafeInteger(value)
        : type === 'nullable-string'
          ? value !== null && typeof value !== 'string'
          : typeof value !== 'string'
    )
      throw new Error(`Invalid synced ${entity} field: ${key}`)
    // 0108: enabled is 0 or 1; a style is at most a few times the CSS limit.
    if (entity === 'dictionary' && key === 'enabled' && value !== 0 && value !== 1)
      throw new Error('Invalid synced dictionary field: enabled')
    if (
      entity === 'dictionary-style' &&
      key === 'style' &&
      (value as string).length > MAX_SYNCED_STYLE_LENGTH
    )
      throw new Error('Invalid synced dictionary style: too long')
    if (key === 'relativePath') {
      const path = normalizeRelativePath(value)
      if (!path) throw new Error('Invalid synced file path')
      return path
    }
    return value as SQLInputValue
  })
  return values
}
export function recordTools(options: { newId: () => string }) {
  const statements = new Map<string, StatementSync>()
  function sql(db: DatabaseSync, text: string): StatementSync {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  const run = (db: DatabaseSync, text: string, ...params: SQLInputValue[]) =>
    sql(db, text).run(...params)
  const one = <T>(db: DatabaseSync, text: string, ...params: SQLInputValue[]) =>
    sql(db, text).get(...params) as T | undefined

  function insertNote(
    db: DatabaseSync,
    id: string,
    data: NoteData,
    meta: { at: string; device: string; change: string; dirty: boolean; trashed: boolean }
  ) {
    run(
      db,
      `INSERT INTO notes (id,revision,title_revision,body_revision,title,body_json,created_at,change_id,dirty,deleted,device_id,updated_at,format_version)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      data.revision,
      data.titleRevision,
      data.bodyRevision,
      data.title,
      data.bodyJson,
      data.createdAt,
      meta.change,
      +meta.dirty,
      +meta.trashed,
      meta.device,
      meta.at,
      NOTE_FORMAT
    )
  }
  function addHistory(
    db: DatabaseSync,
    id: string,
    data: Omit<NoteData, 'createdAt'>,
    deviceId: string,
    at: string
  ): void {
    run(
      db,
      `INSERT OR IGNORE INTO note_revisions
       (note_id, revision, title_revision, body_revision, title, body_json, source, device_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'sync', ?, ?)`,
      id,
      data.revision,
      data.titleRevision,
      data.bodyRevision,
      data.title,
      data.bodyJson,
      deviceId,
      at
    )
  }

  // Current references follow the current body; history keeps what each body used.
  function replaceReferences(db: DatabaseSync, id: string, bodyRevision: string, bodyJson: string) {
    run(db, 'DELETE FROM note_references WHERE note_id = ?', id)
    const body = inspectNoteBody(bodyJson, defaultNoteBudgets.body)
    if (body.kind !== 'editable') return
    for (const use of body.references) {
      const json = JSON.stringify(use.reference)
      run(
        db,
        'INSERT INTO note_references (note_id, usage, use_id, reference_json) VALUES (?, ?, ?, ?)',
        id,
        use.usage,
        use.useId,
        json
      )
      run(
        db,
        `INSERT OR IGNORE INTO note_revision_references
         (note_id, body_revision, usage, use_id, reference_json) VALUES (?, ?, ?, ?, ?)`,
        id,
        bodyRevision,
        use.usage,
        use.useId,
        json
      )
    }
  }

  function logConflict(
    db: DatabaseSync,
    id: string,
    kind: string,
    at: string,
    copyId: string | null = null,
    entity = 'note'
  ) {
    run(
      db,
      `INSERT INTO sync_conflicts (id, entity, entity_id, kind, copy_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      options.newId(),
      entity,
      id,
      kind,
      copyId,
      at
    )
  }

  const recordChange = (
    db: DatabaseSync,
    id: string,
    revision: string,
    at: string,
    entity = 'note'
  ) =>
    run(
      db,
      'INSERT INTO local_changes (entity, entity_id, revision, created_at) VALUES (?, ?, ?, ?)',
      entity,
      id,
      revision,
      at
    )

  function markPurged(
    db: DatabaseSync,
    exists: boolean,
    marker: {
      id: string
      revision: string
      titleRevision: string
      bodyRevision: string
      createdAt: string
      time: string
      change: string
      device: string
      format: number
      seq: number | null
      syncRevision: string | null
    }
  ) {
    removeNoteTraces(db, marker.id)
    const values = [
      marker.revision,
      marker.titleRevision,
      marker.bodyRevision,
      EMPTY_NOTE_BODY,
      marker.seq,
      marker.change,
      marker.device,
      marker.time,
      marker.format,
      marker.syncRevision
    ]
    if (exists)
      run(
        db,
        `UPDATE notes SET revision = ?, title_revision = ?, body_revision = ?, title = '',
         body_json = ?, server_seq = ?, change_id = ?, dirty = 0, deleted = 1, purged = 1,
         device_id = ?, updated_at = ?, format_version = ?, synced_revision = ? WHERE id = ?`,
        ...values,
        marker.id
      )
    else
      run(
        db,
        `INSERT INTO notes (revision, title_revision, body_revision, title, body_json, server_seq,
         change_id, dirty, deleted, purged, device_id, updated_at, format_version, synced_revision,
         id, created_at)
         VALUES (?, ?, ?, '', ?, ?, ?, 0, 1, 1, ?, ?, ?, ?, ?, ?)`,
        ...values,
        marker.id,
        marker.createdAt
      )
  }
  function writeSimple(
    db: DatabaseSync,
    entity: SimpleEntity,
    record: SyncRecord,
    values: SQLInputValue[],
    exists: boolean,
    at: string
  ) {
    const { table, fields } = SIMPLE[entity]
    const columns = fields.map(([, column]) => column)
    const common = [
      record.serverSeq ?? null,
      record.changeId,
      record.deleted ? 1 : 0,
      record.deviceId,
      record.updatedAt,
      record.formatVersion
    ]

    if (exists)
      run(
        db,
        `UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')}, server_seq = ?,
           change_id = ?, dirty = 0, deleted = ?, device_id = ?, updated_at = ?,
           format_version = ? WHERE id = ?`,
        ...values,
        ...common,
        record.id
      )
    else
      run(
        db,
        `INSERT INTO ${table} (${columns.join(', ')}, server_seq, change_id, dirty, deleted,
           device_id, updated_at, format_version, id)
           VALUES (${columns.map(() => '?').join(', ')}, ?, ?, 0, ?, ?, ?, ?, ?)`,
        ...values,
        ...common,
        record.id
      )
    recordChange(db, record.id, record.changeId, at, entity)
    // 0108: a dictionary deleted on another computer takes its local style
    // history with it, as a deletion here does.
    if (entity === 'dictionary' && record.deleted)
      run(db, 'DELETE FROM dictionary_style_versions WHERE dictionary_id = ?', record.id)
  }

  return {
    sql,
    run,
    one,
    insertNote,
    addHistory,
    replaceReferences,
    logConflict,
    recordChange,
    markPurged,
    writeSimple
  }
}
