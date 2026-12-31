# Complete N2 notes: Images and cross-computer plans

On 2026-11-15, **the user confirmed A and all three steps were completed**. This package covers recoverable deletion, search, note links, conflict-copy notices, and images. It builds on the [Roadmap](../roadmap.md#remaining-work-execution-plan-2026-11-14-current), 0062, 0079, and the existing [Note body contract](storage.md#authoritative-note-body-format-0062). After confirmation of A, implementation followed the three steps at the end. It used only isolated libraries, custom images, and fake transport without operating on real materials or connecting external services.

## Confirmed direction

The original N2 comparison is below. Since then the [library folder](one-folder-app.md) carries note text, image references and the images themselves, and no complete backups with images are made any more ([below](#images-since-package-2-of-the-one-folder)). Permanent deletion of a note does not automatically reclaim its images.

**Adopt A: Store images with the local learning store and include them in backup sets.** The first version supports choosing image files and pasting clipboard images, with static PNG/JPEG/WebP. Limit each image to 10 MiB and 20 million decoded pixels. Explain failures above those limits without silently compressing originals.

| Option         | Local image location                                                                                          | How another computer obtains the images                                        | Main cost                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A, adopted** | Local application data, beside the learning store                                                             | Restore a complete backup into an empty environment                            | Complete backups occupy more space than database-only backups                                                                                                            |
| B              | Hidden app directory in the selected materials folder, with the existing cloud drive transferring image files | Image bytes use the cloud drive. Note records still require backup and restore | Select and keep the folder available before inserting images. Handle undownloaded, conflicting, or missing cloud-drive files. Future attachments have two transfer paths |

```mermaid
flowchart LR
  I[User selects an image or pastes a screenshot] --> V[Local validation and staging]
  V --> A[Managed image version in the learning store]
  A --> N[Note saves a fixed image reference]
  A --> B[Complete backup of database and images]
  B --> R[Explicit recovery to an empty environment]
  N --> S[Note and image reference in the library folder]
```

## Baseline verified at proposal time, before implementation

- The learning database is at `<userData>/data/library.sqlite` and currently uses format 12. Standalone notes do not depend on a selected materials folder.
- `NoteAssetReference` already represents `libraryId / assetId / revision`, and bodies have `managedMedia` nodes. The editor now displays the media caption only and has not imported, read, or displayed real images. Ordinary save use cases still reject new media references.
- The `assets` for registered PDF/audio files are associated with paths in the materials folder. Do not register images directly as files of a course material. Keep their original IDs, anchors, reading positions, and provenance chains.
- `folder-backup.ts` currently copies one daily database backup into `.lingo-craft/backups/<deviceId>/` under the materials folder and keeps 7 per device. This does not include note images, which are unimplemented. Existing SQLite backups are distinct from future complete image backups.
- Note use cases already query by title and validate note object references. The page still has no search, link picker, or navigation entry, and no body search, recoverable deletion, or conflict-copy notice. M4's conflict-copy records do not establish that notices are implemented.

## Files, identity, and write order in A

Store original images in `<userData>/data/attachments/<libraryId>/objects/`, organized by actual byte digest. Put temporary files in separate staging on the same volume. Filenames and drive letters do not identify images. Bodies keep fixed `NoteAssetReference`, dimensions, and captions.

Each independent import has a stable asset ID and an exact byte version identified by digest. Retry the same operation with the original ID. Identical bytes in a library can share one physical file. Copying an image block still creates a new block ID. Replacing an image changes only that block's reference. Keep the old image for historical versions without silently affecting other notes.

Implement in the following order. The database and filesystem do not share one atomic transaction:

1. Receive the current user choice through ordinary image selection or paste. Stream the copy, verify type, size, dimensions, and digest, and record the import request and staging state. Do heavy work off the GUI thread and leave original files untouched.
2. After validation, publish immutable bytes and register the asset version. Until it finishes, show “Checking and inserting image…”. Cancellation or failure leaves no false saveable image reference.
3. In a short transaction, ordinary note save use cases check note version, asset ownership, and publication receipt, then save the body, current and historical references, commit receipt, and sync marker together. Keep drafts on autosave failure and use the original ID to check or retry.
4. After a crash, recover using import logs and commit receipts. Keep published bytes not yet adopted by notes as pending. Do not remove committed images as temporary garbage. Handle only staging files registered by this application and do not scan and take over unknown files.

Extend public asset registration and reading so standalone managed images and original PDF/audio path assets each resolve through their own adapters. Preserve course material asset identity and avoid separate private image stores per note. Increment database migrations in actual implementation order without reserving version numbers.

## Image states in the UI

Add “Insert image” to the toolbar and support deliberate screenshot pasting. Select images in the note body to edit captions and display width or replace them. Display width changes do not re-encode originals. First version excludes OCR, online image search, batch downloads, and video or audio attachments.

| State                                         | UI and available actions                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Available locally                             | Display on demand and keep only fixed references in the body. Release display resources when scrolled out of view or on leaving                                                |
| Importing                                     | Show current import status with cancellation. Successful callbacks check the original note and draft and never insert into a different note opened afterward                   |
| Reference exists but local file is missing    | Keep the image block and caption and show “Image is not on this computer” (图片未在本机). Other text can still be edited and saved. A missing image does not make a note empty |
| Incomplete backup recovery or digest mismatch | Clearly show missing or validation failure. Do not automatically link by similar filename. Use controlled recovery or provide the exact file again                             |

Pasting webpage content does not automatically request linked images. Users can save them locally and insert them. Image bytes do not go into note bodies, AI read tools, or conversation requests. The existing assistant reads only authorized text. The UI reads through controlled access by asset ID and version without persisting absolute paths, temporary URLs, or keys.

## Backup, deletion, and recovery

**With images in N2, a successful complete backup must include the database snapshot, required images, and a validation manifest.** List image versions from the snapshot, covering current notes, retained revisions, recently deleted notes, and conflict copies. Copy identical bytes only once per backup.

Keep the existing cadence of at most once a day and the latest 7 per device. Publish the new set as one complete directory with `library.sqlite`, `manifest.json`, image objects, and a completion marker generated last. Mark it complete externally only after staging, copying, and digest checks all succeed. On failure, retain the previous good backup and report failure without leaving a partial set that looks complete. Cleanup for the new backups recognizes only its own manifest and does not touch user files or other devices' backups.

Daily complete backups stay on this computer beside the library database. Manual backups require a destination outside the shared folder. Show the destination and required space before copying.

Recovery checks library ID, version, manifest, and image digests first, then restores to an empty environment. Do not overwrite the active learning store on another computer with an old backup. At minimum, verify that notes, historical references, and images are still aligned by their original IDs after isolated recovery to an empty environment.

Removing an image from a note only removes its current reference. Deleting a note moves it to “Recently deleted” (最近删除). It can be restored under its original note ID, and images and history stay on disk. N2 has no permanent deletion or automatic reclamation of committed images. Future cleanup requires checking current, historical, trash, conflict, and backup references together, with an explicit retention policy first. Prioritize recoverability now, with the tradeoff that local usage does not immediately fall.

## Images since package 2 of the one folder

[Images in the folder](one-folder-images.md) replaces what this page says about where images lie, about complete backups and their recovery. An image is kept on the computer only until it lies whole in the folder. Copies with images, daily and by hand, are made no more; the cloud drive is the way back. References and captions stay as described here, also where an image has not arrived.

## Complete the other four N2 capabilities

| Capability            | First-version behavior and data requirements                                                                                                                                                                                                                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recoverable deletion  | Save the current draft normally, then use a fixed request ID and version check to move to “Recently deleted.” Restore the same note ID. Keep the current draft on save/delete conflict without silent overwrite. Explain recoverability when a link points to a deleted note                                                                               |
| Search                | Search titles and derived plain text of current bodies, supporting Chinese and Japanese text matching. Paginate after database filtering beyond the page's 500 most recent notes. Treat input as literal text. No OCR, AI semantic search, or image recognition. Update the derived search projection consistently with body saves and make it rebuildable |
| Note links            | Use the note picker to insert a stable ID. Click to navigate and view notes that “Links to this note”. Renaming preserves link identity, and saved labels are not silently changed. Handle current autosave failure before navigation. Retain links and explain missing or deleted targets without guessing targets by matching names                      |
| Conflict copy notices | Mark notes with copies in the ordinary list, show related copies, and allow opening them. Keep both versions. Notices can be marked as read without equating reading a copy with a completed merge. Do not join both bodies automatically or add a general merge editor in the first version                                                               |

Assistant append operations still follow A3 version and editing-occupancy checks. Delete and restore, image insertion, and link editing offer no direct model write channel. UI uses existing `ui/` shadcn/ui components across three languages and both themes. Do not build native form controls directly in the note page.

## Implementation order and acceptance after confirmation

1. **Note data flow**: Add ordinary interfaces, idempotent transactions, and derived queries for deletion and recovery, body search, linking, and conflict notices. Verify save conflicts, edit occupancy, same-ID retries, and folder passes. Preserve existing notes and A3 behavior.
2. **Images and complete backups**: Implement managed asset versions, file staging, publication and recovery, fixed image references, and complete backups. Check cancellation, bytes published without body commit, lost replies after commit, missing files, digest errors, and copy failures. Do not present filesystem and database work as one transaction.
3. **Production UI and full package acceptance**: Implement recently deleted notes, search, links, conflict notices, and image inserts and placeholders. Verify leaving the page, rapid note changes, stale callbacks, three languages, and both themes. Run check and desktop with custom images and material, fake transport, and isolated libraries. Run preview separately only if the launcher, HMR, or shutdown is affected. Real cloud drives, Mac, external services, and charges are outside automated acceptance.

Code ownership: Keep note rules and commits in `main/modules/notes` and `use-cases/note-operations`. Common resource and asset capabilities own asset versions, host file adapters own bytes, database adapters own registrations, references, and receipts, and renderer notes owns controlled drafts and presentation. Contracts carry only stable identity and limited parameters. Identify files under [Workspace ownership](../development/workspace.md) before implementation. Do not create empty feature modules or install dependencies while proposing the change.

**Implementation status (2026-11-15)**: The user confirmed A and first-version limits, with no N2 product decisions pending. Steps 1 and 2 are complete and the handoff was updated. For Step 3, the production page, engineering checks with 213 cases, 16 full desktop scenarios, and 17 preview cases passed. Final focused checks, three-language light and dark screenshots, and state images were reviewed. Phase 1 remains incomplete.

## Implemented data and runtime boundaries

- Learning store **14**. Version 13 adds derived plain text in `note_search` and local `note_conflict_seen`. Version 14 adds `managed_assets`. Retain a database backup before upgrades, and older writers reject newer formats. Search for literal substrings, with 50 results per page after database filtering. Adjacent formatting fragments support matching Chinese and Japanese text. This is distinct from tokenized full-text search and may match across adjacent paragraphs. Link picker allows up to 50 results. Backlinks and conflict details allow up to 100 each.
- `note-catalog` owns ordinary catalog, detail, delete and restore, and mark-read operations. Deletion and recovery use the same note ID, version, and fixed request ID and record a revision, receipt, and pending sync record. Confirm the current autosave before internal navigation, creation, or deletion. Retain drafts on failure. Lock editing while reading the target. Show target-missing state, with a recovery entry for deleted targets. Leaving the outer page or closing the window follows the existing last-save and lease-release order.
- Header limits belong to the pure resource module. Host attachment workers handle file reads, hashing, staging and publication, and backup copying and validation. Full decoding runs in a separate renderer Worker using Chromium's decoder. Adopt an image only after validation. No new decoding dependency. Sources: [PNG IHDR](https://www.w3.org/TR/png-3/#11IHDR), [WebP RIFF](https://developers.google.com/speed/webp/docs/riff_container), and [JPEG T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf). Header checks are distinct from full decoding.
- Import logs bind the original request and input digest. Independent imports have separate asset IDs, and identical bytes share a digest file. Preparation, adoption, and note commit are separate steps. Prepared but unadopted imports create no note references. If adopted but the receipt was lost, retry with the original request. Ignore stale callbacks on cancellation or departure. Keep interruption logs and published bytes. Do not automatically replay image selection or reclaim committed bytes. Providing the image anew is an independent action.
- The body NodeView reads only fixed library, asset, and version through `lingo-asset://notes/…`, without writing absolute paths. Preview URLs are used only for this decode. Images load according to visibility, and departing destroys decoders and observers. Keep original nodes and captions for missing files and digest mismatches. Replacement changes only the selected block's reference and retains old images. Display width changes do not re-encode. Copying media and links uses newly created block or reference IDs and retains asset and target identity.
- A complete set is `lingo-full-<时间>-<请求前缀>/`, containing the database snapshot, digest objects, manifest, and completion marker. The manifest includes **all registered images** in the snapshot, a conservative superset of current, historical, deleted, and conflict references. It can include images adopted without committing them to a note body. Copy a digest only once. Original course materials, dictionaries, recordings, speech cache, keys, and local device settings are excluded. The original automatic SQLite-only backup retains its original meaning when there are no images.
- Check for a daily complete backup after the first pass and every 30 seconds. Manual output shows destination, expected size, and available space first. Keep the newest 7 complete sets only among fully verified sets matching both library and device. Do not clean up other devices, unknown directories, or earlier SQLite backups. Do not show complete before successful publication. Missing images or failed copies retain the previous complete set.
- The recovery adapter verifies the complete set first, copies only into a blank profile, and rechecks while preserving library, note, and asset IDs. Acceptance used isolated recovery, and **there is no in-app recovery wizard**. It does not establish acceptance of overwriting an old store, moving to a real computer, or cloud-drive sync.

## Trash and permanent deletion (0115, 2026-11-16)

- **Context menu** (`features/notes/NotesPage.tsx`, `ui/context-menu.tsx`): Right-click in all notes for “Move to Trash” (save entered content first for an open note). In Trash, right-click for “Restore” or “Delete forever” (confirm first). The editor's top right no longer has a delete button.
- **Permanent deletion** (`notes.purge`, use case `use-cases/note-catalog.ts`, removal logic `database/note-purge.ts`): Clear title and body and remove historical versions, references and their history, and conflicts. The note row becomes a sync marker `deleted = 1, purged = 1` in format version 2. Lists, Trash, and details treat it as absent.
- **Folder passes**: `database/folder-store.ts` applies permanent deletion markers. See [the folder rules](one-folder.md) for concurrent edits and conflict copies.
- **Growth**: Each permanently deleted note leaves a small marker row. The count does not exceed the number of notes that have existed.
- **Request records**: Permanent deletion also removes `operation_receipts` that name the note (its ID appears in input or reply), except the permanent-delete operation's own record.
