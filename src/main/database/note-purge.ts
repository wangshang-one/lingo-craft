import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

// Deleting a note forever (0115). The row stays as a small synced marker (purged,
// deleted, no title, an empty body) so other computers delete it too; everything
// else this computer kept about the note goes: its history, its references and
// their history, its conflict records, and the receipts of requests about it
// (they keep the text that was sent). Its search entry follows the emptied body
// (trigger). Image files it used are kept (cleaned up separately later). Not
// covered: assistant conversations saved on this computer (0110), which the user
// clears separately.

export const EMPTY_NOTE_BODY = '{"schemaVersion":1,"document":{"type":"doc","content":[]}}'

export function removeNoteTraces(db: DatabaseSync, noteId: string): void {
  const run = (text: string, ...params: SQLInputValue[]) => db.prepare(text).run(...params)
  run('DELETE FROM note_revisions WHERE note_id = ?', noteId)
  run('DELETE FROM note_references WHERE note_id = ?', noteId)
  run('DELETE FROM note_revision_references WHERE note_id = ?', noteId)
  run(
    `DELETE FROM note_conflict_seen WHERE conflict_id IN (
       SELECT id FROM sync_conflicts WHERE entity = 'note' AND (entity_id = ? OR copy_id = ?))`,
    noteId,
    noteId
  )
  run(
    "DELETE FROM sync_conflicts WHERE entity = 'note' AND (entity_id = ? OR copy_id = ?)",
    noteId,
    noteId
  )
  // A note's own requests name it in what was sent or in the answer.
  run(
    `DELETE FROM operation_receipts
     WHERE (instr(intent, ?) > 0 OR instr(result_json, ?) > 0)
       AND request_key NOT LIKE 'note-purge:%'`,
    noteId,
    noteId
  )
}
