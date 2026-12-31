# One folder, package 1: interface and rules (records and notes)

To the design [one-folder.md](one-folder.md). Package 1a builds what is described here, beside the present sync and without a page; 1b connects it to the app (choosing the folder, start, focus, twice a minute, closing, the settings page) and removes the sync through Supabase. Risk: critical.

## Parts

- `src/main/folder/`: the folder. Knows files and passes, no SQL.
- `src/main/database/folder-store.ts`: the database side; each method one short transaction. Takes over from `sync.ts` the table of simple kinds with their field checks, the references, the copies of notes and the traces of a deletion.
- Migration 18: per row what the rules below need, and per database a **computer id**, the last time given, and the folder it belongs to. The computer id is made when a database is created (`library_meta` is filled after the migrations), when an existing one is upgraded, and by `newComputer`. It is not `engine.status.deviceId`. Rows of today count as not yet in the folder; no more is done for them, they are test data.

```ts
// src/main/folder/index.ts
export interface FolderFiles {
  // the only way to the disk; tests wrap it to stop at any call
  list(directory: string): Promise<readonly FileEntry[] | null> // null: the directory is not there
  read(file: string): Promise<Uint8Array>
  append(file: string, bytes: Uint8Array, inspect: (actual: Uint8Array) => boolean): Promise<number> // inspect the open log before adding missing lines. False cancels the batch.
  writeNew(file: string, bytes: Uint8Array): Promise<void> // the marker only: exclusive, fails if anything is there
  replace(
    file: string,
    bytes: Uint8Array,
    may: (actual: Uint8Array | null) => boolean
  ): Promise<boolean> // every note file, the first of a name too. The new bytes lie flushed beside it, then the file is read again and asked about (null: nothing is there); true renames over it, false leaves it as it is. Never a copy. Identical bytes there: verify and flush them
  remove(
    file: string,
    proof:
      | {
          expected: Uint8Array
          required: readonly { file: string; bytes: Uint8Array }[] // whole lines of the logs
          stillCurrent: () => boolean
        }
      | { temporaryBefore: number }
  ): Promise<void>
}
export interface FileEntry {
  readonly name: string
  readonly directory: boolean
  readonly size: number
  readonly modified: number
}
export type DiskStep =
  | 'temporary-written'
  | 'flushed'
  | 'renamed'
  | 'appended'
  | 'append-flushed'
  | 'copied'
  | 'destination-flushed'
  | 'verified'
export function createDiskFiles(step?: (step: DiskStep, file: string) => void): FolderFiles
// `step` is called after each step on the disk. If it throws, the call ends there and cleans up nothing, like the end of the program.

export type VaultState =
  | { readonly kind: 'ours' }
  | { readonly kind: 'other'; readonly libraryId: string } // another library: another database is needed
  | { readonly kind: 'none' } // nothing below Lingo Craft/ yet: ask
  | { readonly kind: 'arriving' } // files, but no whole vault.json: never a new library
  | { readonly kind: 'newer' } // higher layout number
  | { readonly kind: 'missing' } // the user's folder is not there
  | { readonly kind: 'unreadable' } // vault.json is there and cannot be opened now, or a folder on the way to it cannot be listed: nothing is started, put back or written
export function inspectVault(
  files: FolderFiles,
  root: string,
  libraryId: string
): Promise<VaultState>
export function startVault(files: FolderFiles, root: string, libraryId: string): Promise<boolean> // only from 'none'

export interface PassReport {
  readonly state: VaultState['kind'] // the last look at the marker; anything but 'ours': from then on nothing was written or removed
  readonly waiting: number // changes that are not in the folder yet: texts, trash states and records counted apart
  readonly notes: readonly string[] // changed here by this pass (0114), copies included
  readonly other: boolean // other records changed here
  readonly copies: readonly { readonly noteId: string; readonly copyId: string }[] // two texts became two notes
  readonly skipped: readonly {
    readonly file: string
    readonly line?: number
    readonly reason: 'damaged' | 'newer' | 'unopened'
  }[]
}
export interface Folder {
  pass(options?: { readonly full?: boolean }): Promise<PassReport> // one at a time; full: forget what was read and read every file; a new date does the same by itself
  putVaultBack(): Promise<boolean> // the user's answer, only with a missing marker in 'none' or 'arriving', only for the folder this database already belongs to, not while the folder of another library lies there
}
export function createFolder(options: {
  readonly files: FolderFiles
  readonly root: string // the user's folder; the program's part is `Lingo Craft/` in it
  readonly store: FolderStore
  readonly now: () => Date
}): Folder

// src/main/database/folder-store.ts
export function createFolderStore(
  engine: DatabaseEngine,
  options: {
    readonly newId: () => string
    readonly now: () => Date
    readonly understood?: Readonly<Record<string, number>> // for tests: a lower highest format number for a kind, 'note-file' included; an older program
  }
): FolderStore
export function newComputer(engine: DatabaseEngine): string // a copy the program put back gets a new computer id
export function computerId(engine: DatabaseEngine): string
```

`FolderStore` itself is between these two parts and free; tests only pass it on. Tests make changes through the functions the app uses (note operations, note catalog, words, review, speaking, reading, resources, dictionaries), never by SQL; they may read with SQL.

The engine gets its clock from `openDatabase({ now })`, as today; the time of a change is taken from it.

See the [test cases](one-folder.md#what-tests-must-show). The disk adapter owns verification through the same handle. Its remove operation checks expected bytes and the proof under rule 9. For stale temporary files require only the exact form of the name and the age.

## What survives a restart

These are the tables of format 18; their names and the columns named here hold, because tests read them. Keep the application rows and their local history beside them. Preserve marks, keys and holds across upgrades.

- `folder_state` has one row. `computer` owns the logs. `root` binds the chosen folder to this library. Bind after a matching inspection. `last` is the greatest time assigned or observed. A restore calls `newComputer` before use. Keep the clock and outstanding changes.
- `folder_keys(id,branch,counts,current)` has one row for each line of edits that this database began for a note; at most one is current. `counts` covers every text saved on the line and every text ever tried under its name. After a final deletion a row stays until its file is gone. Clear all rows on a new computer.
- `folder_changes(kind,id)` collects keys touched in a local transaction. Triggers include inserts. Drain it before commit. Rollback undoes both data and stamps. Incoming transactions consume their own trigger entries without a local stamp.
- `folder_rows(kind,id,part)` holds the settled item in `item`, its identity in `change` and its own output mark in `waiting`. For text use `note-file` and its file revision. Index `from` as `parent` on texts and final deletions. Use empty `part` except for final note deletions, where each change id has a part forever. Keep one winner per ordinary key, including each distinct answer and undo. Keep at most 20 style versions per dictionary. Keep separate text and trash rows even while hidden. A final purge retires both. Retain enough in each final row to rebuild its line byte for byte.
- `folder_inputs` holds each distinct understood input still needing a decision. Keep its identity, whole payload and relationships. Include text versions, trash and deletions. Deduplicate by kind, id and exact bytes. Drop a row only in the transaction that accounts for it by the rules below. Retain unresolved rows over any number of passes. Settled history need not accumulate here.
- `folder_newer` holds one row per distinct unsupported input. Store the raw line or file, its source and the kind and id it protects. Deduplicate identical bytes for that key. Understood inputs related to it wait in `folder_inputs`. Growth follows distinct unresolved data until compatible settlement. Index both input tables by affected identity.

The cache covers one open folder. Database size follows current items, separate final changes and unresolved inputs. Monthly logs grow with changes. Note files grow with the notes and the computers that wrote them, and by one for each line that ended, not with the saves. An output mark lives on the exact item. Count each marked row once, including held work. Keep observations and actual output separate. A pass can end with waiting work even if no file changed.

## Files

All paths below but that of `vault.json` begin in `Lingo Craft/<library id>/`, the folder of the open library; `<library id>` is the id of the marker, a UUID. Listing, reading, the cache, writing, the search for missing texts, removing and the clean-up of temporary files stay inside it. What lies elsewhere in `Lingo Craft/` (the folder of another library, `notes/` or `records/` directly in it) is an unknown file: not read, not changed, not removed.

- `vault.json`: `{"layout":1,"library":"<id>"}`. A damaged marker counts as arriving and blocks creation.
- **A line** of `records/<computer id>/YYYY-MM.jsonl` (month of its time, UTC):
  `{"v":1,"kind":"entry-save","id":"…","format":1,"deleted":false,"device":"…","change":"<uuid>","time":"2026-12-27T14:00:00.000Z","data":{…},"sum":"…"}`. `kind`, `id`, `format` and `data` are those of the present records (`data` an object, not a string in a string). `device` is the `device_id` of the record, not of who writes the line: an undo counts only on the device of its answer. `time` becomes `updated_at`, also of the row on the computer that made the change; of a note it is the later of `savedAt` and the time of its `note` line.
- **The sum** of a line or a note file: the first 16 hex digits of the SHA-256 of its UTF-8 bytes as written without `,"sum":"…"`, for a line without the line end.
- **Of a note three things**, each with its own change id, time and mark; writing one marks no other as written:
  - its text: the file below;
  - `note`, format 1, `{"trashed":true|false}`, only once the trash state was ever changed; `deleted` is always false;
  - `note-deletion`, format 1, `{"counts":{…},"from":"<note id>"|null}`, final; `deleted` is always false.
- **`notes/<note id>/<name>.json`**: `{"v":1,"id","format","counts":{"<key>":n},"from":"<note id>"|null,"savedAt","createdAt","device","revision","titleRevision","bodyRevision","title","body","sum"}`, keys in this order, those of `counts` sorted. A key of `counts` is an id in UUID form, one for each unbroken line of edits (rule 1). `from` is the note this one was made from by rule 7, else null; it never changes. `title` and `body` are the strings the database holds. `revision` is the one the note had after the save that last changed its text, so that trash and restore change no file. `savedAt` is the time of that save. `<name>` is the key of the line it is written on (rule 9). A reader takes any name and learns nothing from it.
- An earlier look of a dictionary: kind `dictionary-style-version`, `{"dictionaryId","revision","style","savedAt"}`.
- Ignored name while writing: `.~<name>.<random UUID>.tmp`. A left one is no file of the folder and goes after a day. Any other name, `.~draft.tmp` for example, is an unknown file and stays.
- **A speaking result** has in the folder only: text, language, status, durationMs, engine, createdAt, recording (its name, no path), source (as `parseSpeakingSource` gives it), result (as `parseStoredResult` gives it) and error, only when it is one of the codes of `SpeechErrorCode`, else null.
- Never written: keys, sign-ins, chats, paths of this computer, error texts of services.

## Rules the code must keep

1. **Local commit.** Stamp a changed `change_id`, a style version, changed title or body revisions, a trash transition and a new purge. Use final values once per transaction. Use max(now, last + 1 ms). Save the new maximum. Rollback includes counts, marks and clock. Preserve original stamps on import, join, split and repair.
   - Continue the current line of the note only if the base covers its `counts`; raise its key by 1. Otherwise begin a new line, a fresh UUID at 1. Keep all other counts. Store the new counts with the line. Trash and restore raise nothing. Final deletion takes the counts and `from` before clearing text.
   - Reject guarded edits before stamping. Mark every new local output in this transaction. A repeated save with no change leaves marks alone.
2. **Pass.** Inspect the marker fresh. Proceed only for `ours` and the matching binding. List the program trees including conflict names. Read record logs recursively and JSON versions directly under each note id. Ignore symbolic links, temporary names and unrelated files. Validate UTF-8, sum, envelope, directory id, fields, kind limits and body. Report bad inputs as `damaged` with path and line where applicable. Continue past them. An inaccessible path is `unopened`.
   - Process bounded batches synchronously after reading. Before any await, callback or yield, including within a long log, commit the greatest valid time seen in any input with a correct sum, even a loser or skipped item. Include creation and save times. In that transaction compare ordinary lines, stage unresolved inputs and impose rule 11. Inspect the whole batch for holds first. A batch ends at the last item decoded. No accepted input may wait in memory across a yield. If the process dies before a batch commits, recovery needs that batch again. If commit fails, stop and report failure. Never credit those bytes to the cache.
   - Group notes after scanning. Stage trash and final deletions even when they arrive before the first text. Never clear a note on reading a line alone during the scan. Include unfinished groups from previous runs even if their files vanished. Use all inputs of this pass before purging, splitting or hiding. Decide on known evidence even after a partial scan. Never infer a deletion from an inaccessible path. Settle descendants before parents. Include the latest local state inside each transaction. A locked path leaves readable evidence usable. Revisit related groups when evidence changes. A failed local write cannot delay intake. Reject a stale confirmation if there are unsettled versions of the note. Use one transaction per settled group. Report each conflict once with both ids. Incoming ordinary records update the application row and folder row together.
   - Write eligible marked items in bounded pages. After a complete scan compare all current eligible rows with actual presence. Check each independent deletion and each text. A text is present when its exact bytes lie whole under any name in the directory of its note. Commit marks for missing items and try them. An identical change anywhere in a valid log suffices for presence. Finish with rule 9. Report waiting work after acknowledgements, actual changes, copies and skipped paths. A save behind the cursor stays due.
3. **Output.** A local winner keeps its mark. Every text, trash line, change and deletion is independent. An unsuccessful copy never delays the other side of a split. A winning item read whole enters unmarked. Mark a result made from saved input already known to be absent after a complete scan. Reobserving the same item cannot clear its mark. Mark a new join, copy or renamed version unless its exact result already came from the folder. Retire work as its item loses by rule 4, is continued, joined, transferred to a copy, finally deleted within coverage or falls outside rule 12. When hiding an accounted text, end its source mark only with durable evidence of the child or its deletion. A hold suspends work. Defer output of hidden text. Keep its trash line eligible. A failed write leaves settlement intact. Invalidate the file cache before starting any write.
   - Check the current item and guard before dispatch. Flush each destination independently. After flush read back the required bytes through that same open handle. Check the path still names that file. Require each complete requested line or the whole exact note. Retry the flush and checks even for bytes already visible. On mismatch, refusal, crash or uncertain identity keep the mark. After success clear it in a short transaction matching kind, id, part and exact item. Check the guard again in that transaction. A save during IO keeps its own mark. A failed acknowledgement repeats safely.
   - Run the synchronous inspect callback on the bytes of the open monthly log. Account for new lines under rule 2. Cancel if the batch became stale or needs settlement. Retry from the saved state. Separate an unterminated tail with a newline. Append missing complete lines once. Flush and verify even when none was missing. Return the observed length. Skip a refused path for the rest of this pass. Invalidate every attempted output path again on exit, even on failure. Other paths progress across every page.
   - Publish note files by `replace` only (rule 9), the marker by exclusive link or exclusive copy. Flush the actual destination too.
4. **Records.** Compare by kind and id, waiting rows included. Greatest UTC time wins, then greatest change id. For `exercise` take the least pair. A deleted dictionary wins over a live one. For two final dictionary lines use the greater pair. Repeated changes count once. Keep references whose targets have yet to arrive. Show them once usable. Each `note-deletion` wins forever for its id. Take the greatest count per key across those lines for that id.
5. **Trash.** Store a trash line even before text. Trash lines alone cannot create notes. Ignore trash after final deletion. Default to active without a line. Combine file revision and trash change id with `derived` when both exist. Otherwise use the text revision. Set the time to the later stamp. Update history, references and notices on an accepted change. Replay changes no revision or confirmation. A changed revision invalidates a pending restore or purge even when the text predates the trash line. Keep hidden trash current. A file arriving after trash inherits that state. A save from an open page writes no restore line. A pass that accepts neither text nor trash leaves the revision and report alone.
6. **Compare texts.** A covers B when every count of B is at most its counterpart in A. Missing keys count as zero. Strict coverage means the reverse fails. Gather visible local text, staged versions and whole observed files of the id. Deduplicate. First filter each text already held by rule 7 or deleted by rule 8. Then discard strictly covered alternatives. For incomparable versions with identical title and body strings, take the maximum per key. Keep all other fields from the greatest tuple of `savedAt`, `revision` and SHA-256 of JSON `[title,body]`. Sort keys. Recheck coverage after joining.
7. **Different texts.** The greatest tuple stays with its own counts. Give every other surviving text an active note with `from` set to the source id. Keep all other fields and counts. Use `copyOf`. Hash the source id, ordered counts JSON, title and body separated by NUL with SHA-256. Use the first 128 bits as a UUID with version 8 and RFC variant. Use the same `derived` operation for rule 5. Save all results, conflict notices and marks together. Write in any order.
   - A copy id already present or finally deleted accounts for that exact branch. Also check children by `from`, hidden rows included. Strict coverage by a child or its deletion accounts for an earlier text. At equal counts require the same title and body for a living child or the exact computed copy id for its deletion. For the text that stayed after a clash at equal counts, as long as this database knows of the clash, only the copy id of exactly this text accounts. Keep the relation through edits and deletion. Protect the source even if the child is held or cannot be opened.
   - Exclude an accounted text from display, comparison, joins and output under its source id. When it was the only local text set `notes.hidden`. Keep its fields, trash, receipts and history. Exclude it from lists, search and incoming link displays. A new unaccounted version can fill the gap. An open page can edit the hidden row. Preserve the field the page omitted and the trash state. Apply this in either arrival order.
   - Equal counts with different text mean damage. Report it. For these alternatives require exact copy identity. The staying version keeps its counts, and the current line of the note ends once, when the conflict is settled, not again each time the other file is seen. Preserve both texts.
8. **Final deletion.** Settle all versions against all deletion counts before clearing the row. Keep the id deleted even after a later restore. Make an independent active copy of each uncovered surviving branch under rule 7. Keep existing copies. Never treat an unseen text as covered just because another note has the same words. Clear history, references and receipts only for the purged id. End its current line and retire its text and trash in that same transaction. Commit deletions, copies, purge and marks together. Apply the same rule to late files.
9. **Names, replacing and removing.** A text that is due and lies whole under any name of its note is verified and flushed there. Otherwise it goes to `<key of the current line>.json`.
   - **The line.** If the text does not cover the `counts` of the current line, or there is none, begin a new one first; its key is not yet in any counts and stands for zero. Raise `counts` to those of the text and commit before anything is written. So every text ever published under a name is covered by the next one, whatever this computer sees in the folder.
   - **Replacing.** `replace` asks about the bytes it has just read again. Allow it for a whole, understood text of this note that the new one covers. Bytes that were not yet read are first taken in: cancel, and settle in the next pass. For damaged or uncovered bytes end the line; the text goes under a new name in the next pass. Bytes of a newer kind hold the note by rule 11: nothing of it is written anywhere, and the line stays. Nothing there is no hindrance: `replace` never shows a part of a text. A file that cannot be opened and a refused write are tried again later under the same name.
   - **Removing.** After a final deletion a database removes only files named by its own rows for that id, and only if the final lines for that id together cover the `counts` of the row. The deletion of a note that was made from a text removes no file of the note it came from. Require the marks of these lines clear, no protected input for the id, and no note made from it whose text still waits. The candidate must be a whole text that the same lines cover. Immediately before the unlink `remove` reads again, never from the cache, the candidate and each log line used, with its own change id and counts; a line first seen elsewhere needs the same bytes on the disk, one of this computer also the verified flush of rule 3. Then check identity, guards, coverage and marks once more in `stillCurrent`. If anything is missing, changed, unopened or refused, the file stays for another pass. Remove only that path, then the row. Every other note file stays: of another database, of a line that is not covered, a duplicate.
   - Separately remove only temporary files of the exact form above that are older than a day.

10. **Damage and marker.** Report damage and leave the damaged bytes. Write a missing text from the database by rule 9. In a repair only damaged or uncovered bytes under the name lead to a new one, at most one for a text in a pass (rule 9 begins a new line for a text that does not cover the counts, whatever lies there), until the exact text is verified. Only a note file by rule 9 is ever replaced, and an image by [decision 3](one-folder-images.md) of package 2. `startVault` requires an empty program area. `putVaultBack` requires the bound root and explicit recovery. Both require exclusive creation. Even an identical arrival defeats creation. Inspect again before use. A damaged or inaccessible marker permits neither operation. Return false on refusal. The marker is never a repair candidate. Check for a higher layout before matching the library. Refuse any ordinary mutation while the marker is absent or uncertain.
11. **Newer inputs.** For a valid sum and identifiable envelope, hold an unknown kind, higher version or format, or unsupported body block. Report `newer`. Map text, trash and final deletion to the same note key. Preserve raw bytes before yielding. Keep understood inputs for a held key in `folder_inputs`, including earlier unresolved deletions. Refuse local changes with `DatabaseError('record_newer')` and roll back the whole save. Suspend application, output, purge and removal for the key. Keep current rows, marks and every corresponding file. The guard covers indirect changes and cleanup too. Also defer a split, hiding or cleanup that needs a protected child or would change a protected parent. Unrelated work proceeds.
    - Absence, damage, a failed open and a complete scan cannot release a hold. A compatible program revalidates saved bytes even without a source file. Settle them together with the understood inputs and current rows. Clear the hold atomically with settlement only when all required formats are understood. Release requests no read: the saved bytes suffice. A new version of the program reads every file at its start.
12. **Style history.** Keep the newest 20 by save time per dictionary. Break ties by greater id. A final dictionary deletion clears its versions and prevents their return. Prune application and folder rows together, in the same transaction that changes membership.

## Reads and gaps

A pass starts with a fresh presence index. An interrupted group resumes from the database. If a deletion is readable but a text is locked, preserve any uncovered text when it finally opens. Settlement of staged data must work even if every original path disappeared.

Keep successes only for the metadata observed at read time. After a failed directory listing retain earlier observations for reuse only after a successful listing confirms each entry. Never count them as present during the failure.

List every pass. Reuse only a successful committed read of that path from the same date at the same size and modification time. Keep its actual items, locations and skipped reasons. Cache a log only after the last batch commits. Drop the entry on every attempted mutation, including a failed append or repair. Track verified output separately for this pass. Never construct a cached prefix or stamp it from a listing after writing.

Retry failed paths each pass. Keep successes through a partial scan. One disappearing entry leaves siblings usable. A directory observed absent differs from a failed listing. A listed file lost before opening makes this observation incomplete. A damaged but readable file counts as inspected. Report damage and continue. A failed listing or read prevents filling gaps. It cannot stop marked output elsewhere or serve as evidence for removal.

On recovery compare presence afresh even if metadata did not change. A full request empties the cache. With it, on a new date and at a start every file of records and notes is due once. A path that failed or changed stays due, and the others are not read again. An unchanged warm pass can use the index for presence. Always service durable inputs and marks. A cache hit cannot certify a flush or removal.
