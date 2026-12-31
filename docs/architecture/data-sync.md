# Data and sync

The selected folder carries notes with their images, answers and other learning records. An image waits on the computer where it was added until it lies whole in the folder; from then on it lies there alone ([images in the folder](one-folder-images.md)). Recordings and read-aloud audio go the same way ([recordings and read-aloud](one-folder-audio.md)). Each computer keeps its own SQLite database. The app needs no sync account.

## How changes travel

A save commits locally. A folder pass reads and publishes changes for the open library. Passes run at startup, on focus, every 30 seconds, after a pause in note editing and when leaving a note. Pending work survives a restart. If the folder is unavailable or belongs to another library, the app keeps local changes and reports the problem. See [the folder in the program](one-folder-app.md).

Format 18 keeps track of outstanding changes, conflicts and records that need a newer program. Pages receive a change notice and read the affected data again. See the [file rules](one-folder.md) and [store interface](one-folder-interface.md).

Practice results travel as records, and so does "Keep" of a recording. Conversations, assistant uploads, keys and editing state stay local.

[Package 4](../roadmap.md#one-folder) checks whether the drive has delivered everything, including attachments and materials. Wait until after package 4 to use the library on two computers.

## Assistant saves

A confirmed note or append carries its provenance with the body. Reading it on another computer never repeats the model call.

A saved example carries its entry ID, Japanese text, optional reading and translation, source, model, user-edit flag and creation time.

Save cards, conversations, disclosure notice read state, and local receipts remain outside sync. Sync only example sentences the user confirmed saving. Candidates, recordings, and model calls do not automatically become cross-device tasks.

## Early prototype notes (historical, extended after M1–M5)

The library service scans the user-selected local directory and keeps a file snapshot in memory. It saves the recently selected local directory to Electron userData/library.json. This is not the learning database and provides no permanent book identity, cross-device file associations, or backup recovery.

UI language lingo-craft.ui-language and theme lingo-craft.theme are stored in renderer localStorage. Split widths, navigation, and library filters are session-only. These are outside learning records and cloud sync. The normal file build and localhost:5173 development page are different origins. Preferences do not necessarily carry over, and migration is unimplemented. The development port is fixed to avoid creating new origins by switching ports automatically.

Logs, shutdown markers, and test evidence for the hidden development entry are in .test-output. They are outside the library and syncable user data. Do not upload the entire directory or bundle it in the installer. See [File storage](storage.md) for exact locations.

Review events are append-only, including undo events. Recompute FSRS schedules from events. See the review contract and 0087/0101 for current identity, ordering, and version rules. Early options are historical and do not imply missing implementation.

## Data ownership

| Category                                                          | Target location and sync rules                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Saved words, notes, reading progress, review and practice results | Local database and library folder                                                                       |
| Bibliography, material anchors, and associations                  | Use cross-device identity rather than local absolute paths                                              |
| User preferences                                                  | Separate syncable preferences from device-specific settings. Do not upload an entire settings file      |
| Local paths, window state, and caches                             | Device-specific. Determine whether preferences such as UI widths can sync on integration                |
| Keys and sign-in credentials                                      | Controlled device secure storage, not yet implemented. Exclude from shared/contracts and sync records   |
| Dictionary, grammar, and course content packs                     | Manage separately by source, version, license, and download policy. Do not bundle everything by default |
| Practice recordings and TTS files                                 | See speech design for retention and reuse. Manage storage separately from ordinary learning data        |

## Permissions and recovery

See [the current design](one-folder-app.md) for the library marker, the choice of folder and recovery from a copy.

Backups preserve local history and receipts that the shared folder does not carry. A restored library keeps its library identity and receives a fresh computer identity.

## Persistence and sync goals in the 0054 implementation plan

Written for the implementation plan of 2026-11-09, before implementation. (Correction on 2026-11-13: Under 0074, the authoritative database stays on each computer, outside the cloud-drive materials folder. Read “database in the library root” and “copy the library” below accordingly.) Learning records, vocabulary, cards, references, review events, and unsynced operations all reside in the authoritative database under the library root. Manage device IDs and credentials separately. Moving the whole library restores its original identities. Do not keep critical records only in renderer localStorage.

Copying to another computer, database schema upgrades, multi-device sync, and restoring old backups are distinct workflows. Sync uses an independent replica per device and incremental changes per record. Save changes and pending sync operations in one transaction. Deduplicate review events idempotently and retain algorithm versions. Verify event merge and recomputation, note conflicts, tombstones, and catch-up from old backups. Control original attachment transfer separately and do not upload by default just because files are managed. Learning remains available offline. Sync is separate from backup. The roadmap maintains the order of the work and what is open.

## Shared feature entry points (0055)

UI, AI, and MCP use the same service for current reads. Query snapshots are not a second authoritative store. Future external writes must follow the same version checks, idempotent commands, transactions, and pending sync records used by the UI. MCP and models do not edit the database directly. MCP client authorizations and credentials are device settings. Authorize again after moving computers. Feature IDs and provenance remain with the library. See [Architecture overview](overview.md#shared-business-interfaces-ai-and-mcp-0055-2026-11-09-target-design) for the detailed contract.

## Dictionary sync addendum (0059)

Imported dictionaries already sit in the materials folder under the library and dictionary IDs. A missing file does not erase learning excerpts. See [Dictionary management design](storage.md#dictionary-management-revisions-and-styling-0059-consolidated-design) and [the current folder layout](one-folder-app.md).

## Phase 1 sync contract inputs (2026-11-10, draft)

> The [folder design](one-folder.md) supersedes earlier transfer proposals.

Use with [Entity relationships](storage.md#stage-1-entity-relationship-contract-2026-11-10-design-draft) and the [Operation catalog](overview.md#stage-1-services-and-operation-catalog-2026-11-10-design-draft). Future record envelopes include at least libraryId, entityType, entityId, operation ID, base version, result version, change type, format version, and source device. Device time serves display and diagnostics only and cannot determine overwrite order by itself. Whole-library cloning does not reuse the device ID. Historical events retain their original device information.

Write authoritative changes and pending sync operations in the local feature transaction. The receiver deduplicates by operation ID and detects concurrency against the entity base. Retain the common base and both versions on a body conflict. Dictionary revisions and CSS, relation corrections, and folder moves use their own rules rather than uniformly overwriting with the last write. Merges and splits preserve operation dependencies and redirect old IDs. Folder merges prevent cycles. Deduplicate and append answers, and recompute schedules from known events and algorithm version. Exact sorting and algorithm require verification.

Pending sync operations carry committed values and versions with necessary causal information. Do not let the remote reinterpret original intent such as “generate using the default language.” Validate incoming format version separately from current command version. Apply supported protocols or retain an explicit unsupported state. Do not rerun generation because remote settings differ or confuse field omission or an empty collection with clearing or deletion. See the [Call contract](overview.md#parameter-semantics-and-contract-versions-for-review) for parameter rules. This does not introduce background model calls.

Deleted records carry a tombstone and deletion version. Restore is an explicit new operation. Missing attachments, uninstalled packs, and absent records in old backups are distinct from delete commands.

Transfer original packs and media separately, with records referencing content versions and integrity information. Receiving metadata without an attachment can retain associations and saved excerpts. Do not treat temporary caches as sole resources or call cloud assessment again on a sync retry. Snapshot recovery verifies library identity and format before making up differences from remote. Do not upload a database file directly to overwrite remote authoritative records.

References preserve their original meaning under the [Resolution and commit contract](storage.md#cross-module-reference-resolution-and-commit-validation-draft-for-review). Transfer current-object links or fixed historical/Anchor references rather than treating page projections expanded by the sender as new feature content. If the receiver lacks a version or target, wait for the group dependencies or show it as explicitly missing. Handle redirection of ordinary current links separately from fixed historical evidence. Do not rewrite old questions or AI provenance with the receiver's current latest value. Valid bidirectional note links are not engineering dependency cycles. Do not drop one side because of the order of transfer or recovery traversal.

The protocol must distinguish causal prerequisites for real create/edit operations, membership in one atomic operation group, and navigable feature references. A note link does not automatically make the target group a queue prerequisite. Apply incremental changes according to actual causality and domain contracts. If declared causal operations wait on one another, detect and report a protocol or dependency problem and retain the pending data. Do not wait indefinitely, drop operations, or invent endpoints. Ordinary bidirectional A/B links are not such causal errors.

For bootstrap snapshots and whole-library recovery, use the complete manifest in isolated staging to check actual records, identities, and versions, then verify relationships and required assets. Publish the verified result according to the recovery contract. Do not replay files or records one by one in arbitrary order as new create commands. Staged endpoints must come from real manifests or payloads. Do not create fictitious placeholder feature objects. Report missing manifest entries separately from valid bidirectional references. Full recovery must not drop a valid link because its other endpoint has not yet been reached in a sequential read. Actual snapshot integration, causal encoding, and the publication protocol remain verification gates before production use.

## Data transfer boundaries in the overall architecture (2026-11-11, draft)

[Application layers and data flow](overview.md#application-wide-layering-and-data-flows-2026-11-11-design-draft-for-review) establishes that pages, AI conversations, module query projections, and notifications are not separate feature authorities. Each domain owns its objects and versions. Cross-module use cases coordinate same-database commits through public interfaces. Authorized changes from ordinary UI, AI, and external MCP use the same commit rules, with pending sync operations recorded in the same transaction. Background generation output must be registered by the domain before publication as a note or exercise.

Sync transfer runs in the app background independently of pages, AI turns, and model availability. Apply remote records through the sync use case, checking source and format, operation deduplication, reference dependencies, domain constraints, and conflicts. Handle valid old events and concurrent branches using domain merge rules without impersonating a UI edit or always demanding the latest local version. Apply a remote operation and record its received identity in the same commit to avoid repeatedly sending it back unchanged. Do not trigger new AI generation, practice answers, or charged external actions.

Post-commit local notices carry only bounded object, version, and change information. Each page and the assistant reread within their permissions. Offline, notification gaps, and index lag have separate states. Temporary UI cache cannot supply missing feature records. Attachment transfers, index rebuilds, and record sync are separate tasks. Successful record sync does not establish offline media availability. Review session and work record sync independently. This section does not make them all sync by default.

### Align with the commit and recovery contract (2026-11-12, draft)

Record local feature changes, the original request receipt, pending sync operations, and the local change watermark together under the [Same-database commit contract](storage.md#same-library-commit-and-recovery-contract-2026-11-12-draft-for-review). External transport and UI subscriptions use separate cursors and acknowledgments. Do not show a missing remote acknowledgment as though local saving failed. Receiver deduplication uses remote feature operation identity and source scope. Local request checking and model call IDs do not replace sync identity.

When remote dependencies are missing, retain a pending resolution or conflict state. Do not fabricate objects or replay user commands based on arrival order. Commit application and received identity consistently. On sync failure retry only transport or domain merge, without redoing original generation or assessment. Remote changes and local commits share the same database owner and domain constraints. UI drafts remain uncommitted edits. Conflict preservation and recomputation cannot silently overwrite drafts.

Jointly verify sync tombstones, asset retention declarations, backup snapshots, offline device rejoining, and cleanup of each log type. Retain receipts and deduplication records while feature or sync logic relies on them. This round does not decide indefinite retention or claim distributed exactly-once behavior or precise cross-device cost caps.

The first [Composite save of excerpt, new note, and exercise](storage.md#first-composite-save-use-case-2026-11-12-candidate-contract) records all three results and sync operations in one local transaction. Sending and receiving must preserve the change group, reference dependencies, and atomic application. Transport may use separate packets. Do not publish a partial group missing references as a complete feature result on receiving its first part. Wait for dependencies within a group, and retain the entire pending group on conflict for domain-specific resolution. Reconciliation does not rerun the original save command.

Candidate c4, AI discussions, and preparation records do not go to the cloud by default just because final results sync. Express local commit receipts, UI notice cursors, and remote operation IDs separately. The exact transfer, staging, and atomic reception schema for the composite group remains unverified. Keep this delivery gate. A local transaction containing the three results does not establish cross-device atomicity.

Batch tasks follow [Explicit commit grouping](loading.md#batch-outcomes-and-grouped-recovery) and produce local commits and sync operation groups separately. The receiver preserves group atomicity and reference dependencies between groups. Sharing a parent task does not elevate groups to a single cross-endpoint transaction. A conflict in one group does not resend already merged groups. Feature results carry domain-required provenance, version, and generation basis. The remote does not need private candidates or a full chat to use them. Sync scope for candidate adoption records remains open and does not put conversations in the cloud by default.

Remote acknowledgment is not required for [Read after local save](loading.md#post-commit-reads-and-derived-data-catch-up). Applying remote changes creates local changes and invalidates derived data. Keep separate local change watermarks, coverage of indexes and learning projections, and remote acknowledgment. “Synced” does not stand in for “indexed” or “recomputed.” Lagging search does not justify resubmitting received records.

## Sync and derived data in top-level data flow (2026-11-12, draft)

Under the [Top-level responsibility matrix](overview.md#module-ownership-and-ui-projections), adopted example sentences and explanation suggestions belong to language knowledge. Excerpts and encounters belong to learning context. Course structure and goal associations have a separate owner from exercises and actual events. Transfer records in the confirmed syncable feature scope by object or operation with source dependencies. Original dictionary packs, course attachments, system base packs and mappings, and device configuration each follow their own contracts. Do not combine them into a full file copy.

Applying remote knowledge, body, and event changes follows the [Same invalidation direction](overview.md#search-invalidation-and-reprocessing) as local commits. Update the relevant query, index, or scheduling projections without running the original AI generation or save again or rewriting historical exercise snapshots. With a missing pack or attachment, keep saved personal content and a clear missing state. Do not treat missing dependencies as deletion or let the model invent replacements.

Index rebuilds, schedule recomputation over valid events, and sync transfers can run as versioned derived tasks within capacity. They do not implicitly create new answers or example sentences, call paid generation, or expand disclosure. Explain the events and algorithm versions underlying course progress and mastery. Resolve concurrency and recovery under the relevant domain rules rather than one timestamp-based overwrite. Exact sync schema, group dependencies, and retention for new entities are under review. Logical ownership proposals do not establish a published remote protocol.

Lifecycle follows the [Object, source, and reference contract](storage.md#lifecycle-of-objects-sources-and-references). Disabling or missing attachments are not deletion operations. Trash recovery carries a new explicit version and operation. Missing data in old backups does not create tombstones. Apply received deletions, restores, and allowed corrections according to object causality and domain rules. Arrival time must not let an old deletion overwrite a confirmed restore or count a new assessment of the same answer as another answer. Deduplication, conflicts, and cleanup need this dependency metadata. The exact protocol remains a verification gate.

Pausing, continuing, and revising AI candidates are work controls. They do not automatically re-execute the task on other devices. Separate adopted syncable results and actual learning events from unresolved conversation and candidate sync scope. Deleting chat, taking the model offline, or task expiration does not cascade to feature results. Explicitly publish deletion and correction commands and permissions. Sync and undo must not become a way to exceed authorization.
