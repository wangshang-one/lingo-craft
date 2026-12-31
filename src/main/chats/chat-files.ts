import { DatabaseSync } from 'node:sqlite'
import { lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  CHAT_LIMITS,
  DEFAULT_CHAT_RETENTION,
  type ChatRetention,
  type ChatSummary,
  type SavedChat,
  type SavedChatMessage
} from '../../shared/contracts/chats'
import {
  savedAttachmentIds,
  validRetention,
  withOmittedMark,
  type SaveChatInput
} from '../use-cases/chats'
import type { AiAttachment } from '../../shared/contracts/ai'

// 0117: a file kept with a conversation, with its content.
export interface StoredAttachment extends AiAttachment {
  readonly bytes: Uint8Array
}

// Saved assistant conversations (0110), owned by the chat thread only. A local
// file of its own: not the learning library, no sync, no backup.
const APPLICATION_ID = 0x4c434348 // "LCCH"
// 2 (0117): attached files beside the conversations.
const FORMAT = 2
const DAY_MS = 24 * 60 * 60 * 1000

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    items_json TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS chats_by_activity ON chats (updated_at);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS attachments (
    chat_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    content BLOB NOT NULL,
    PRIMARY KEY (chat_id, id)
  ) STRICT;
`

export async function openChatFiles(
  root: string,
  options: {
    readonly now?: () => number
    // Tests use small file limits; the app always uses CHAT_LIMITS.
    readonly fileLimits?: { readonly perChat: number; readonly total: number }
  } = {}
) {
  const now = options.now ?? (() => Date.now())
  const fileLimits = options.fileLimits ?? {
    perChat: CHAT_LIMITS.attachmentBytesPerChat,
    total: CHAT_LIMITS.attachmentBytesTotal
  }
  await mkdir(root, { recursive: true })
  const file = path.join(root, 'chats.sqlite')
  try {
    if ((await lstat(file)).isSymbolicLink()) throw new Error('Chat file link')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const db = new DatabaseSync(file)
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    const application = Number(db.prepare('PRAGMA application_id').get()!.application_id)
    const objects = Number(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get()!.n)
    if (version > FORMAT || (objects > 0 && application !== APPLICATION_ID))
      throw new Error('Newer chat file')
    // Deleted text is overwritten in the file, not left in free pages; freed
    // pages are given back (0117: files make the file large), and the
    // write-ahead log is cut back to a small size after each checkpoint.
    if (Number(db.prepare('PRAGMA auto_vacuum').get()!.auto_vacuum) !== 2)
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM;')
    db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON; PRAGMA journal_size_limit = 4194304;'
    )
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(SCHEMA)
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${FORMAT};`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } catch (error) {
    db.close()
    throw error
  }

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = work()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function retention(): ChatRetention {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'retention'").get()
    if (!row) return DEFAULT_CHAT_RETENTION
    const value = JSON.parse(String(row.value)) as unknown
    return validRetention(value) ? value : DEFAULT_CHAT_RETENTION
  }

  const expiredBefore = (kept: ChatRetention) => (kept === null ? null : now() - kept * DAY_MS)

  // Conversations a retention would remove now: expired ones, then the oldest
  // beyond the count limit. `keep`: the conversation just saved is never one of
  // them (with the clock set back, it could otherwise sort last).
  function removable(kept: ChatRetention, keep: string | null = null): string[] {
    const before = expiredBefore(kept)
    const expired =
      before === null
        ? []
        : db
            .prepare('SELECT id FROM chats WHERE updated_at < ?')
            .all(before)
            .map((row) => String(row.id))
    const others = db
      .prepare('SELECT id FROM chats WHERE id IS NOT ? ORDER BY updated_at DESC, id DESC')
      .all(keep)
      .map((row) => String(row.id))
    const room = CHAT_LIMITS.conversations - (keep === null ? 0 : 1)
    return [...new Set([...expired, ...others.slice(room)])].filter((id) => id !== keep)
  }

  function removeAll(ids: readonly string[]): number {
    const remove = db.prepare('DELETE FROM chats WHERE id = ?')
    const files = db.prepare('DELETE FROM attachments WHERE chat_id = ?')
    for (const id of ids) {
      remove.run(id)
      files.run(id)
    }
    return ids.length
  }

  // 0117: the files of `chatId` it no longer names go; then the oldest files
  // of this conversation over its limit, then the oldest files of the least
  // recently used other conversations over the total. Returns how many went.
  function trimAttachments(chatId: string, named: readonly string[]): number {
    let removed = 0
    const wanted = new Set(named)
    for (const row of db.prepare('SELECT id FROM attachments WHERE chat_id = ?').all(chatId))
      if (!wanted.has(String(row.id))) {
        db.prepare('DELETE FROM attachments WHERE chat_id = ? AND id = ?').run(chatId, row.id)
        removed++
      }
    const bytes = (sql: string, ...values: (string | number)[]) =>
      Number(db.prepare(sql).get(...values)!.n)
    // Oldest first: in the order the conversation names them.
    for (const id of named) {
      if (
        bytes('SELECT coalesce(sum(size), 0) AS n FROM attachments WHERE chat_id = ?', chatId) <=
        fileLimits.perChat
      )
        break
      removed += Number(
        db.prepare('DELETE FROM attachments WHERE chat_id = ? AND id = ?').run(chatId, id).changes
      )
    }
    while (bytes('SELECT coalesce(sum(size), 0) AS n FROM attachments') > fileLimits.total) {
      const oldest = db
        .prepare(
          `SELECT a.chat_id, a.id FROM attachments a JOIN chats c ON c.id = a.chat_id
           WHERE a.chat_id <> ? ORDER BY c.updated_at, c.id, a.rowid LIMIT 1`
        )
        .get(chatId)
      if (!oldest) break
      db.prepare('DELETE FROM attachments WHERE chat_id = ? AND id = ?').run(
        oldest.chat_id,
        oldest.id
      )
      removed++
    }
    return removed
  }

  // After deleting, the write-ahead log still holds the old pages: fold it back
  // and empty it, so removed text does not linger on disk.
  function settle(removed: number): number {
    try {
      if (removed > 0) db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);')
    } catch (error) {
      console.error('Chat cleanup after commit failed', error)
    }
    return removed
  }

  const summary = (row: Record<string, unknown>): ChatSummary => ({
    id: String(row.id),
    title: String(row.title),
    createdAt: new Date(Number(row.created_at)).toISOString(),
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
    messages: Number(row.message_count)
  })

  function stored(row: Record<string, unknown>): StoredAttachment {
    return {
      id: String(row.id),
      name: String(row.name),
      type: String(row.type) as AiAttachment['type'],
      size: Number(row.size),
      bytes: row.content as Uint8Array
    }
  }
  function attachmentIds(id: string) {
    return db
      .prepare('SELECT id FROM attachments WHERE chat_id = ?')
      .all(id)
      .map((row) => String(row.id))
  }

  // The confirmed set and the new setting commit together, even for an empty set.
  function clearShown(shown: readonly string[], kept?: ChatRetention): string[] {
    const ids = transaction(() => {
      if (kept !== undefined)
        db.prepare(
          "INSERT INTO settings (key, value) VALUES ('retention', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
        ).run(JSON.stringify(kept))
      const wanted = new Set(shown)
      const found = db
        .prepare('SELECT id FROM chats')
        .all()
        .map((row) => String(row.id))
        .filter((id) => wanted.has(id))
      removeAll(found)
      return found
    })
    settle(ids.length)
    return ids
  }

  return {
    // Read only: listing never changes activity times or deletes anything.
    list(): ChatSummary[] {
      return db
        .prepare(
          `SELECT id, title, created_at, updated_at, message_count FROM chats
           ORDER BY updated_at DESC, id DESC LIMIT ?`
        )
        .all(CHAT_LIMITS.conversations)
        .map(summary)
    },
    // A file whose content was removed is marked missing (shown, not sent).
    open(id: string): SavedChat | null {
      const row = db.prepare('SELECT * FROM chats WHERE id = ?').get(id)
      if (!row) return null
      let items: SavedChatMessage[] = []
      try {
        items = JSON.parse(String(row.items_json)) as SavedChatMessage[]
      } catch {
        items = []
      }
      const kept = new Set(attachmentIds(id))
      // Spec A14: the store's mark comes back as the conversation's flag.
      const omitted = items[0]?.omittedBefore === true
      if (omitted) {
        const { omittedBefore: _mark, ...first } = items[0]
        items = [first, ...items.slice(1)]
      }
      return {
        ...summary(row),
        ...(omitted ? { omitted: true as const } : {}),
        items: items.map((item) =>
          item.attachments?.length
            ? {
                ...item,
                attachments: item.attachments.map((file) =>
                  kept.has(file.id) ? file : { ...file, missing: true }
                )
              }
            : item
        )
      }
    },
    // 0117: the files kept with a conversation, oldest first (read only).
    attachments(id: string): StoredAttachment[] {
      return db
        .prepare(
          'SELECT id, name, type, size, content FROM attachments WHERE chat_id = ? ORDER BY rowid'
        )
        .all(id)
        .map(stored)
    },
    attachmentIds,
    files(ids: readonly string[]): StoredAttachment[] {
      const read = db.prepare(
        'SELECT id, name, type, size, content FROM attachments WHERE id = ? LIMIT 1'
      )
      return ids.flatMap((id) => {
        const row = read.get(id)
        return row ? [stored(row)] : []
      })
    },
    // Writes the conversation, then keeps within the limits. Returns how many
    // other conversations that removed, and whether the stored copy omits the
    // conversation's earliest messages (spec A14, kept once marked).
    // The holder supplies its part of this snapshot, including any repeats.
    save(
      input: SaveChatInput,
      files: readonly StoredAttachment[] = []
    ): { removed: number; omitted: boolean; missing?: string[] } {
      let filesRemoved = 0
      let missing: string[] = []
      let chat = input
      const removed = transaction(() => {
        const marked = db
          .prepare(
            "SELECT json_extract(items_json, '$[0].omittedBefore') AS omitted FROM chats WHERE id = ?"
          )
          .get(input.id)
        // The mark fits: chatToSave keeps OMITTED_MARK_BYTES free within bytesPerChat.
        if (!input.omitted && Number(marked?.omitted) === 1) chat = withOmittedMark(input)
        const at = now()
        db.prepare(
          `INSERT INTO chats (id, title, created_at, updated_at, message_count, items_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at,
             message_count = excluded.message_count, items_json = excluded.items_json`
        ).run(chat.id, chat.title, at, at, chat.items.length, chat.json)
        const named = savedAttachmentIds(chat.items)
        const insert = db.prepare(
          `INSERT OR IGNORE INTO attachments (chat_id, id, name, type, size, content)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        for (const file of files)
          if (named.includes(file.id))
            insert.run(chat.id, file.id, file.name, file.type, file.bytes.length, file.bytes)
        filesRemoved = trimAttachments(chat.id, named)
        const kept = new Set(attachmentIds(chat.id))
        missing = named.filter((id) => !kept.has(id))
        return removeAll(removable(null, chat.id))
      })
      settle(removed + filesRemoved)
      return { removed, ...(missing.length ? { missing } : {}), omitted: chat.omitted === true }
    },
    remove(id: string): boolean {
      return (
        settle(
          transaction(() =>
            removeAll(
              db
                .prepare('SELECT id FROM chats WHERE id = ?')
                .all(id)
                .map((row) => String(row.id))
            )
          )
        ) > 0
      )
    },
    clear: (shown: readonly string[]) => clearShown(shown),
    retention,
    previewRetention: (kept: ChatRetention) => removable(kept),
    setRetention: (kept: ChatRetention, shown: readonly string[]) => clearShown(shown, kept),
    // The scheduled cleanup (at start and once a day).
    prune(): number {
      return settle(transaction(() => removeAll(removable(retention()))))
    },
    close(): void {
      db.close()
    }
  }
}

export type ChatFiles = Awaited<ReturnType<typeof openChatFiles>>
