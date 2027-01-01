import { installFolder, installTriggers } from './folder-stamps'
import type { DatabaseSync } from 'node:sqlite'

// PRAGMA application_id marks the file as a Lingo Craft library ('LCRF').
export const APPLICATION_ID = 0x4c435246

// Each migration upgrades from version - 1 to version inside its own transaction.
// Published migrations are never edited; a format change adds a new entry.
export interface Migration {
  readonly version: number
  readonly up: (db: DatabaseSync) => void
}

// Columns every synchronizable table carries (0076 record-state sync).
// server_seq: last server version this row is based on (NULL = never synced).
// change_id: id of the latest local change, used to deduplicate re-uploads.
// dirty: set in the same transaction as the business write; cleared after upload.
export const SYNC_COLUMNS = `
  server_seq INTEGER,
  change_id TEXT NOT NULL,
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  device_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  format_version INTEGER NOT NULL`

export const migrations: readonly Migration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE library_meta (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          library_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
        -- One receipt per request; a retry with the same key returns it (0075).
        CREATE TABLE operation_receipts (
          request_key TEXT PRIMARY KEY,
          encoding_version INTEGER NOT NULL,
          intent TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('committed', 'not_committed')),
          result_json TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('ui', 'ai', 'mcp', 'sync')),
          device_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE sync_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          pull_cursor INTEGER NOT NULL DEFAULT 0
        ) STRICT;
      `)
    }
  },
  {
    // M2: notes. The current row is synchronized; history and references are local.
    version: 2,
    up(db) {
      db.exec(`
        CREATE TABLE notes (
          id TEXT PRIMARY KEY,
          revision TEXT NOT NULL,
          title_revision TEXT NOT NULL,
          body_revision TEXT NOT NULL,
          title TEXT NOT NULL,
          body_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX notes_dirty ON notes (dirty) WHERE dirty = 1;
        CREATE TABLE note_revisions (
          note_id TEXT NOT NULL REFERENCES notes (id),
          revision TEXT NOT NULL,
          title_revision TEXT NOT NULL,
          body_revision TEXT NOT NULL,
          title TEXT NOT NULL,
          body_json TEXT NOT NULL,
          source TEXT NOT NULL,
          device_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (note_id, revision)
        ) STRICT;
        CREATE TABLE note_references (
          note_id TEXT NOT NULL REFERENCES notes (id),
          usage TEXT NOT NULL CHECK (usage IN ('object', 'source', 'media')),
          use_id TEXT NOT NULL,
          reference_json TEXT NOT NULL,
          PRIMARY KEY (note_id, usage, use_id)
        ) STRICT;
        -- Which references each body revision used; kept when current links change.
        CREATE TABLE note_revision_references (
          note_id TEXT NOT NULL,
          body_revision TEXT NOT NULL,
          usage TEXT NOT NULL,
          use_id TEXT NOT NULL,
          reference_json TEXT NOT NULL,
          PRIMARY KEY (note_id, body_revision, usage, use_id)
        ) STRICT;
        -- Local change sequence for pages to reload after saves (not sync).
        CREATE TABLE local_changes (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          entity TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          revision TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
      `)
    }
  },
  {
    // M4: record-state sync (0076).
    version: 3,
    up(db) {
      db.exec(`
        -- Revision last confirmed with the server: the base for merging local edits.
        ALTER TABLE notes ADD COLUMN synced_revision TEXT;
        -- What sync had to resolve, so the page can point the user at it later.
        CREATE TABLE sync_conflicts (
          id TEXT PRIMARY KEY,
          entity TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          copy_id TEXT,
          created_at TEXT NOT NULL
        ) STRICT;
        -- Remote records in a newer format than this app understands: kept, not applied.
        CREATE TABLE sync_deferred (
          entity TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          server_seq INTEGER NOT NULL,
          record_json TEXT NOT NULL,
          PRIMARY KEY (entity, entity_id, server_seq)
        ) STRICT;
      `)
    }
  },
  {
    // M5: files registered in place inside the cloud-drive source folder (0074).
    version: 4,
    up(db) {
      db.exec(`
        -- What the user sees as one item of study material.
        CREATE TABLE resources (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        -- One registered file. Located by its path relative to the source folder;
        -- the fingerprint is computed on demand (NULL until then) so registering
        -- never forces a cloud drive to download every file.
        CREATE TABLE assets (
          id TEXT PRIMARY KEY,
          resource_id TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          original_name TEXT NOT NULL,
          size INTEGER NOT NULL,
          fingerprint TEXT,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX assets_path ON assets (relative_path) WHERE deleted = 0;
        CREATE INDEX assets_resource ON assets (resource_id);
        CREATE INDEX resources_dirty ON resources (dirty) WHERE dirty = 1;
        CREATE INDEX assets_dirty ON assets (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // Reading (0083): where the user last was in each resource. One row per
    // resource (id = resource id); it is a learning record and syncs.
    version: 5,
    up(db) {
      db.exec(`
        CREATE TABLE reading_positions (
          id TEXT PRIMARY KEY,
          position_json TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX reading_positions_dirty ON reading_positions (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // Long tasks (0075 rule 8, first used by 0084): one row per task on this
    // computer. Not synced; the work itself runs outside database transactions
    // and records its stage and a checkpoint so a restart can continue.
    version: 6,
    up(db) {
      db.exec(`
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          input_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'failed')),
          stage TEXT NOT NULL,
          checkpoint_json TEXT,
          result_json TEXT,
          error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE INDEX tasks_running ON tasks (kind) WHERE state = 'running';
      `)
    }
  },
  {
    // Imported MDict dictionaries (0085). The files live in the source folder under
    // Lingo Craft/dictionaries/<dictionary>/<digest>.<role>; this row names them and syncs.
    version: 7,
    up(db) {
      db.exec(`
        CREATE TABLE dictionaries (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          files_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX dictionaries_dirty ON dictionaries (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // Saved words and excerpts (0086, 0061). A language entry is the app's own
    // identity for a word; when it maps to JMdict its ID is derived from the
    // library and the JMdict number, so two computers never create two entries
    // for the same word. Saving, excerpts and encounters are separate records.
    version: 8,
    up(db) {
      db.exec(`
        CREATE TABLE language_entries (
          id TEXT PRIMARY KEY,
          language TEXT NOT NULL,
          headword TEXT NOT NULL,
          reading TEXT NOT NULL,
          source_json TEXT,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        -- In the word list; deleted = 1 means removed from it (the entry stays).
        CREATE TABLE entry_saves (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL,
          saved_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        -- Text the user kept from a resource, with where it was (an anchor).
        CREATE TABLE excerpts (
          id TEXT PRIMARY KEY,
          resource_id TEXT NOT NULL,
          asset_id TEXT NOT NULL,
          asset_size INTEGER NOT NULL,
          anchor_json TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        -- One real meeting of a word in an excerpt.
        CREATE TABLE encounters (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL,
          excerpt_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX entry_saves_entry ON entry_saves (entry_id);
        CREATE INDEX encounters_entry ON encounters (entry_id);
        CREATE INDEX excerpts_created ON excerpts (created_at);
        CREATE INDEX language_entries_dirty ON language_entries (dirty) WHERE dirty = 1;
        CREATE INDEX entry_saves_dirty ON entry_saves (dirty) WHERE dirty = 1;
        CREATE INDEX excerpts_dirty ON excerpts (dirty) WHERE dirty = 1;
        CREATE INDEX encounters_dirty ON encounters (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // Review (0087, 0004). An exercise keeps what it shows; every real answer is
    // an event that is only ever added. The schedule is not stored: it is replayed
    // from the answers, so it is the same on every computer.
    version: 9,
    up(db) {
      db.exec(`
        CREATE TABLE exercises (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          prompt_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE TABLE review_events (
          id TEXT PRIMARY KEY,
          exercise_id TEXT NOT NULL,
          rating INTEGER NOT NULL,
          reviewed_at TEXT NOT NULL,
          scheduler TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX exercises_entry ON exercises (entry_id);
        CREATE INDEX review_events_exercise ON review_events (exercise_id, reviewed_at);
        CREATE INDEX exercises_dirty ON exercises (dirty) WHERE dirty = 1;
        CREATE INDEX review_events_dirty ON review_events (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // Speaking practice (0089, 0015). One row per recording; the assessment result
    // is added later. The recording file itself stays on the computer that made it.
    version: 10,
    up(db) {
      db.exec(`
        CREATE TABLE speaking_attempts (
          id TEXT PRIMARY KEY,
          target_text TEXT NOT NULL,
          language TEXT NOT NULL,
          status TEXT NOT NULL,
          result_json TEXT,
          error TEXT,
          duration_ms INTEGER NOT NULL,
          recording TEXT,
          engine TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX speaking_attempts_target ON speaking_attempts (target_text, language, created_at);
        CREATE INDEX speaking_attempts_dirty ON speaking_attempts (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    // A2: adopted example candidates are knowledge records; the conversation is
    // never persisted. Request receipts reuse the existing local M2 table.
    version: 11,
    up(db) {
      db.exec(`
        CREATE TABLE word_examples (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL,
          ja TEXT NOT NULL,
          reading TEXT,
          zh TEXT,
          source TEXT NOT NULL,
          model TEXT,
          edited INTEGER NOT NULL CHECK (edited IN (0, 1)),
          created_at TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX word_examples_entry ON word_examples (entry_id, created_at);
        CREATE INDEX word_examples_dirty ON word_examples (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    version: 12,
    up(db) {
      db.exec(`
        ALTER TABLE review_events ADD COLUMN response_json TEXT;
        CREATE TABLE review_retractions (
          id TEXT PRIMARY KEY, event_id TEXT NOT NULL, created_at TEXT NOT NULL, ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX review_retractions_event ON review_retractions (event_id);
        CREATE INDEX review_retractions_dirty ON review_retractions (dirty) WHERE dirty = 1;
        CREATE TABLE review_settings (
          id TEXT PRIMARY KEY, new_limit INTEGER NOT NULL CHECK(new_limit BETWEEN 0 AND 100), ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX review_settings_dirty ON review_settings (dirty) WHERE dirty = 1;
      `)
    }
  },
  {
    version: 13,
    up(db) {
      const projection = `(SELECT coalesce(group_concat(CAST(value AS TEXT),''),'') FROM json_tree(CASE WHEN json_valid(body_json) THEN body_json ELSE '{}' END) WHERE type='text' AND key IN ('text','label','alt'))`
      db.exec(`
        CREATE TABLE note_search (note_id TEXT PRIMARY KEY, plain_text TEXT NOT NULL) STRICT;
        INSERT INTO note_search SELECT id, ${projection} FROM notes;
        CREATE TRIGGER note_search_insert AFTER INSERT ON notes BEGIN
          INSERT INTO note_search SELECT NEW.id, (SELECT coalesce(group_concat(CAST(value AS TEXT),''),'') FROM json_tree(CASE WHEN json_valid(NEW.body_json) THEN NEW.body_json ELSE '{}' END) WHERE type='text' AND key IN ('text','label','alt'));
        END;
        CREATE TRIGGER note_search_update AFTER UPDATE OF body_json ON notes BEGIN
          UPDATE note_search SET plain_text=(SELECT coalesce(group_concat(CAST(value AS TEXT),''),'') FROM json_tree(CASE WHEN json_valid(NEW.body_json) THEN NEW.body_json ELSE '{}' END) WHERE type='text' AND key IN ('text','label','alt')) WHERE note_id=NEW.id;
        END;
        CREATE TABLE note_conflict_seen (conflict_id TEXT PRIMARY KEY) STRICT;
      `)
    }
  },
  {
    version: 14,
    up(db) {
      db.exec(`
    CREATE TABLE managed_assets (id TEXT PRIMARY KEY,revision TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,name TEXT NOT NULL,${SYNC_COLUMNS}) STRICT;
    CREATE INDEX managed_assets_dirty ON managed_assets(dirty) WHERE dirty=1;
  `)
    }
  },
  {
    version: 15,
    up(db) {
      db.exec('ALTER TABLE speaking_attempts ADD COLUMN source_json TEXT;')
    }
  },
  {
    // D2 (0108): how imported dictionaries are organized (enabled, order, recycle
    // bin), their display style (synced, one row per dictionary, id = dictionary
    // id) and a local history of saved styles (at most 20 per dictionary).
    version: 16,
    up(db) {
      db.exec(`
        ALTER TABLE dictionaries ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1));
        ALTER TABLE dictionaries ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE dictionaries ADD COLUMN trashed_at TEXT;
        CREATE TABLE dictionary_styles (
          id TEXT PRIMARY KEY,
          revision TEXT NOT NULL,
          style_json TEXT NOT NULL,
          ${SYNC_COLUMNS}
        ) STRICT;
        CREATE INDEX dictionary_styles_dirty ON dictionary_styles (dirty) WHERE dirty = 1;
        CREATE TABLE dictionary_style_versions (
          id TEXT PRIMARY KEY,
          dictionary_id TEXT NOT NULL,
          revision TEXT NOT NULL,
          style_json TEXT NOT NULL,
          saved_at TEXT NOT NULL
        ) STRICT;
        CREATE INDEX dictionary_style_versions_by_dictionary
          ON dictionary_style_versions (dictionary_id, saved_at);
      `)
      // Existing dictionaries keep their import order, 1024 apart. Every computer
      // computes the same numbers from the same records, so nothing is marked dirty.
      const update = db.prepare('UPDATE dictionaries SET position = ? WHERE id = ?')
      db.prepare('SELECT id FROM dictionaries ORDER BY created_at, id')
        .all()
        .forEach((row, index) => update.run((index + 1) * 1024, String(row.id)))
    }
  },
  {
    // 0115: a note deleted forever keeps only a synced marker row (purged = 1).
    version: 17,
    up(db) {
      db.exec(
        'ALTER TABLE notes ADD COLUMN purged INTEGER NOT NULL DEFAULT 0 CHECK (purged IN (0, 1))'
      )
    }
  },
  { version: 18, up: installFolder },
  {
    version: 19,
    up(db) {
      // One row per distinct image name ever observed by this computer.
      db.exec(`CREATE TABLE folder_images(
        name TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK(state IN ('there','gone','noted')),
        finding INTEGER NOT NULL DEFAULT 0
      ) STRICT`)
    }
  },
  {
    version: 20,
    up(db) {
      // One local row per recording name observed or learned from a Keep line.
      db.exec(`ALTER TABLE speaking_attempts ADD COLUMN recording_digest TEXT;
        CREATE TABLE recording_files (
          name TEXT PRIMARY KEY,
          id TEXT NOT NULL,
          known INTEGER NOT NULL DEFAULT 0,
          seen INTEGER NOT NULL DEFAULT 0,
          days INTEGER NOT NULL DEFAULT 0,
          last TEXT NOT NULL DEFAULT '',
          removed TEXT,
          undo TEXT,
          verified TEXT
        ) STRICT;
        CREATE INDEX recording_attempt ON recording_files(id);`)
    }
  },
  {
    version: 21,
    up(db) {
      // One row per unfinished file.
      db.exec(`ALTER TABLE excerpts ADD COLUMN edition TEXT;
 ALTER TABLE reading_positions ADD COLUMN edition TEXT;
 ALTER TABLE excerpts DROP COLUMN asset_size;
 CREATE TABLE file_imports(copy TEXT PRIMARY KEY,asset_id TEXT UNIQUE NOT NULL,resource_id TEXT NOT NULL,staged TEXT UNIQUE NOT NULL,source TEXT NOT NULL,source_file TEXT NOT NULL,source_size INTEGER NOT NULL,source_modified TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,digest TEXT,started_at TEXT NOT NULL,original TEXT NOT NULL,kept TEXT) STRICT;`)
    }
  },
  {
    version: 22,
    up(db) {
      // One row per removed path until that folder is current again.
      db.exec(`ALTER TABLE file_imports ADD COLUMN done TEXT;
 CREATE TABLE former_removed(folder TEXT NOT NULL,path TEXT NOT NULL,PRIMARY KEY(folder,path)) STRICT;`)
    }
  },
  {
    version: 23,
    up(db) {
      // One current JSON value per distinct setting key, including unknown ones.
      db.exec(`CREATE TABLE library_settings (
        id TEXT PRIMARY KEY, value_json TEXT NOT NULL, ${SYNC_COLUMNS}
      ) STRICT;`)
      installTriggers(db, 'setting', 'library_settings')
    }
  }
]

export function latestVersion(list: readonly Migration[]): number {
  list.forEach((migration, index) => {
    if (migration.version !== index + 1) throw new Error('Migrations must be numbered 1..n')
  })
  if (!list.length) throw new Error('At least one migration is required')
  return list.length
}
export const currentDatabaseFormat = latestVersion(migrations)
