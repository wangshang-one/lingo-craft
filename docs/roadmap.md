# Roadmap

What remains to be done in Lingo Craft, in order. The position is in the [handoff](handoff.md). What is done leaves this page: `git log -- docs/roadmap.md` shows what became of it, the [decision log](decisions/README.md) why, and the [verification log](development/verification.md) with which evidence. What the user decided on a part stands in the design of that part under "Decided by the user", or in the decision log under its number; an item names where.

## Goals, and limits for all remaining work

- **`scope`** (the user, with the review of the whole design; kept by the order of [0075](decisions/README.md#0075-simplify-execution-guarantees-and-reorder-implementation-for-one-person-using-multiple-computers), 2026-11-13). The full design is built in phases; phasing drops no confirmed or planned feature. A feature group is complete only when all its parts are, and a part is recorded as a part. Only the user drops or narrows a feature.
- **`one-at-a-time`** (the user, 2026-11-14). One work package at a time. The places of the items are the lead's, and any lead may change them. Tests by the user and work that needs no one may go on beside each other.
- **`one-folder-for-all`** (the user, 2026-12-27, [0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)). One folder holds all data, as in Obsidian, and can lie on a cloud drive. The sync through Supabase may go.
- **`material-priority`** (the user, 2026-11-09). Audio and video, PDF, web pages and online material, OCR, transcription, grammar analysis and dictionaries come first. Word, Excel, and PowerPoint are lower priorities. Their interfaces stay in the design and their engines come later. EPUB follows as needed.
- **`settled-choices`**. Not selected again: Electron, React and TypeScript, the current interface with shadcn/ui, versioned JSON as the note body (0062; `one-folder` looks at it again), two read-aloud services with one assessment service (0065), and four fixed MCP permission levels (0055).
- **`real-services`** ([AGENTS](../AGENTS.md)). Real services, real user material and possible costs need the user's consent each time. Tests use fake services and isolated data.
- **`separate-projects`** (the user, 2026-11-20, [0134](decisions/README.md#0134-design-lingo-craft-on-its-own)). Its designs need to match no other program.

## For every work package

1. Read the design named by the item. Where there is none, first add a short section to the architecture document concerned: what is done, where data is stored, the interface, the acceptance. Work inside the approved scope starts directly (AGENTS).
2. Build the functions as designed. What cannot be finished is named and stays here as its own item.
3. New interface uses only shadcn/ui in `ui/`. New text exists in all three interface languages. Light and dark screenshots are looked at.
4. New public interfaces go into `shared/contracts`. Modules use each other only through public entry points, and the interface never changes data past them, so that MCP later needs only an adapter (0111). New dependencies are pinned and recorded in `docs/licenses` and the architecture rules.
5. Unit tests exist, and pages have desktop scenarios. The checks follow the [environment guide](development/environment.md#how-to-choose-checks) (0128).
6. Database formats are numbered in the order they are built. A change upgrades from the previous version, an older program refuses to write a newer format, and new records have simulated sync tests.
7. The quality rules of [0106](decisions/README.md#0106-handoff-review-s3-step-2-corrections-and-work-package-quality-rules) apply: data category, reads without side effects, a tested growth limit, clear names. The package is closed as [0135](decisions/README.md#0135-close-work-packages-as-the-shared-rules-say) says.
8. At the end, the decision log, the verification log, `docs/development/workspace.md` and the affected design documents are updated, and the item leaves this page and the handoff in the same step.

<a id="remaining-work-execution-plan-2026-11-14-current"></a>

## Work, in order

The places are the lead's where an item does not say otherwise.

### `restart-to-update`

- **Purpose.** When a new version has been fetched, the user can change to it with one click.
- **Decided by the user:** [installed and updated](architecture/release.md#decided-by-the-user), the button, the line that goes and the dot.
- **Remaining.** The button in the three interface languages, there only while a version is ready; the line in the sidebar, with its sign in the narrow one, and its tests taken out; the dot with its tests. The button ends the program in the same orderly way as the restart for another data folder, so that what is typed is saved first, and starts through the starter, which takes the highest version. Without the click nothing restarts by itself. This changes decision 5, the interface and the list "Not built" of the design, in the same commit as the code.
- **Order.** The lead's: it waits for nothing, can go beside `change-the-folder` and into the same release, and helps only from the update after the release that brings it. The trial of that release also updates from the release before.
- **Ends when** it is released and the restart into a fetched version has passed in the trial in Windows Sandbox.
- **Function:** support.

### `change-the-folder`

- **Purpose.** The user changes the folder in the settings, and the data go along.
- **Decided by the user:** [the library folder, layout 2](architecture/library-folder.md#decided-by-the-user). When the design stands it is built without asking again.
- **Remaining.** Of its packages: the move (3, critical: tests, review of the tests, code, fault check, review), with the imports that were broken off at a former place ([decision 8 and after](architecture/library-folder.md)), and the settings with the voices (4, normal: tests and code by two models that check each other); the rehearsal with two made-up computers of realistic size; the release. The sentences of the program go to the user with the release.
- **Waits for the user,** who has no time for it now: the trial with the real Dropbox on two computers, a condition of the release. What the other computer sees of a move, and what becomes of a file added while its Dropbox is paused ([the cases](architecture/library-folder.md#accepted)). The test folder `Lingo Craft 测试` in Dropbox stays until then and is removed afterwards.
- **Order.** The lead's: before the export of notes, because the user needs it now and it can change where things lie.
- **Ends when** it is released after that trial.
- **Function:** core.

### `material-items`

- **Purpose.** What belongs together stands together: a lesson with its PDF and its recordings, and later videos, web pages and notes.
- **Agreed by the user as a first outline** (2027-01-01): items that hold several files, and groups (a textbook, say) that hold items; the user decides what belongs together. What was agreed with it on the files stands in [the library folder](architecture/library-folder.md#decided-by-the-user), 2.
- **Remaining.** Putting files into an item at the import and later, groups, the import of a whole folder, other names for what is shown, deleting with a way back. It takes the first part of `materials` with it, and a way to take an entry out of the list ([one folder in the program](architecture/one-folder-app.md), decision 11): today an entry stays for ever. The separation of item, file and group stands in the [storage design](architecture/storage.md#separate-identity-content-and-organization), and the database has items and files already.
- **Order.** The user, 2027-01-01: after `change-the-folder`, whose numbers of files it uses, so that no file moves again.
- **Ends when** it is released and the user has put a lesson together with it.
- **Function:** core.

### `one-folder`

- **Purpose.** One folder holds all data of the user and can lie on a cloud drive ([0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes), [design](architecture/one-folder.md)). A second computer needs only the folder.
- **Remaining.**
  - The trial with a live Dropbox across computers, in the installed program ([first results](development/verification.md)): a real restart while Dropbox is paused, images, a recording, changes just before quitting. Passed already in 0.1.0: a note deleted and restored, changes on both computers while Dropbox was paused on one. Also: that no recording keeps waiting because the drive changes the times of a file; what the first start with a full folder costs; and the question of [0108](decisions/README.md#0108-d2-implementation-plan-for-dictionary-management-and-styles): deleting a dictionary for good on one computer can make the cloud drive delete the file both use, and a change on the other computer can bring its record back without the file. Until it has passed, each computer works on its own data.
  - When the folder is in use: the old learning records are deleted, in the local databases with their backups (the user, 2026-12-27, 0136), by hand with the user, because the program never touches what 0.1.1 has left (2027-01-01), and with them the test files of the old audio store (`userData/speech/recordings`, `cache`, `space.sqlite`). The files in the materials folder stay.
  - Export of notes to Markdown.
- **Waits for** the user with the trial.
- **Ends when** two computers work from the folder, the cases above are recorded in the verification log, and the notes can be exported.
- **Function:** core.

### `assistant-user-trial`

- **Purpose.** The user has seen and tried the finished assistant and its settings.
- **Remaining.**
  - The user looks at the account settings (0121), the API key settings (0122), the related assistant dropdowns, and history management and the limit notices (0127).
  - A visual review of the assistant after 0130 and 0133, among it the Copy button, image links, header tooltips and moving the window by keyboard.
  - The user tries AP (0118) and the formal tool calls (0119) in the app: whether the account connection calls tools such as dictionary lookup and reading notes, whether generated examples appear as a list, whether the comparison of a note rewrite is understandable, and whether undo works with "Let the assistant run changes that can be undone" on.
- **Waits for** the user. It uses a plan's allowance or costs money, so the user operates it; doing it for the user needs authorization. Problems are recorded before they are fixed.
- **Order.** The lead's view: it does not hold up `one-folder`, so either may come first.
- **Ends when** the user has tried each point and every problem is fixed or has an item.
- **Function:** core.

### `real-service-checks`

What passed only with fake services or not at all. Each group ends when its result is in the verification log. Every real call, the live test of attachments included, waits for the user's authorization.

- **AI connections.** Real Gemini authorization keys; renewal and revocation of a real plan; an OpenAI API key that continues after a tool call with encrypted reasoning (request fields, continuation and public events are tested with fakes); real Claude and Gemini keys; the real error texts behind the error table, and a real 600-second turn (0133).
- **Tools and attachments.** A conversation from end to end in the app through the account connection; attachments and tools together; whether the ChatGPT account takes PDFs; Gemini with attachments near 20 MB, which are about 27 MB once encoded; very large PDFs; real screenshot pasting. A single successful search does not stand for the acceptance of the assistant.
- **Assistant paths without a desktop check.** The rejected registration row and the four cannot-send reasons, the full-conversation notice with its New chat button, a crash between sending a write and its answer, power loss after a confirmed save (verification log, 0133 and A11).
- **Speech.** Recording with a local microphone, whether real Japanese scores are plausible, the notice when Windows denies the microphone, long recordings, slow networks.
- **Material.** A live OneDrive test folder; textbook samples as PDFs with several columns and mixed readings; mouse selection; large files.
- **Dictionaries.** A real Japanese–Chinese MDX test dictionary; large dictionaries; complex styles; GBK or Big5, LZO compression, several MDD volumes.
- **Engineering.** Typing with real Chinese and Japanese input methods in the note editor, long notes, large libraries, a full disk, power loss. Whether two computers that upload at the same moment queue correctly.
- **Order.** Any group may go ahead when the user agrees. What a release needs is done before `p-release` ends.
- **Function:** support.

### `desktop-check-gaps`

- **Purpose.** The full desktop and preview checks are reliable again; `p-release` needs them.
- **Remaining.**
  - Two failures seen now and then, cause not found: a blank window at startup with a `useContext` error (the [environment guide](development/environment.md) explains the same message for builds from Git Bash), and the N2 notes scenario that timed out waiting for 3 images.
  - The programs of the group `update` (`tests/desktop/update-*.ts`) set exit code 1 only when they catch an error. One that waits for something that never comes would end with 0 and count as passed; no such wait is known. As in `scripts/smoke.ts`, 0 may come only after the last check.
  - Node 24.19.0 in place of 24.15.0 (`config/toolchain.json`, README, the environment guide): 24.15.0 sometimes ends with -1073740791 while a program asks a port on which nothing listens, which ended the preview test without output ([verification log](development/verification.md)). The change concerns both computers of the user, so it comes with the steps for the installed program.
- **Ends when** each of these is explained, done or closed with a reason.
- **Function:** support.

### `open-review-notes`

- **Purpose.** Resolve the point left by earlier reviews. Since [0135](decisions/README.md#0135-close-work-packages-as-the-shared-rules-say) only critical work needs one: work with credible harm that cannot be undone, such as the loss of the only copy of data still needed or the disclosure of secrets or private data.
- **Remaining.** 0119: earlier records disagree on whether its changes received an independent review. Decide by risk whether one is still needed, and run it or close the point with its reason.
- **Function:** support.

### `mcp`

- **Purpose.** The ChatGPT and Claude programs on this computer read the user's learning material and write to it, so that all their functions (images, long documents, research, data analysis) can be used with it. The sign-in of the built-in assistant does not offer these ([research](architecture/ai-assistant.md#web-search-feasibility-research-2026-11-15-pending-user-decision)). The assistant stays, for questions beside the page that is open.
- **Settled.** The shared interfaces and a library with one of four fixed levels for each connection, designed as a whole, data and permissions together; no custom level for now ([0055](decisions/README.md#0055-shared-feature-interfaces-and-aimcp-access)). It needs only an adapter over the use cases that the pages and the assistant use. It starts with reading.
- **To show first,** in a small trial with made-up data, which may run beside other work: that Claude Desktop and the ChatGPT or Codex program connect to a server on this computer, under supported plans and in ordinary chats; and whether an image made there can reach the app through a tool, or only by copy and paste. Read on 2026-12-29: ChatGPT on the web does not connect to this computer directly, and its help names only Business, Enterprise and Edu for servers of one's own ([help](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)); the desktop programs take local servers ([OpenAI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [Claude](https://modelcontextprotocol.io/docs/develop/connect-local-servers)).
- **To design.** How the user agrees to a write from outside, where today a confirmation card stands: a proposal for this comes first. Whether the page that is open can be asked for. Remote HTTP and running without the app are separate designs. [Design](architecture/overview.md#shared-business-interfaces-ai-and-mcp-0055-2026-11-09-target-design).
- **Follows** `p-release`, its first part at least (the user, 2026-12-31), and `one-folder`.
- **Ends when** both programs read and write as the level of their connection allows, tried by the user.
- **Function:** core.

### `p-release`

- **Purpose.** Lingo Craft can be installed, updated and removed on Windows and Mac ([design](architecture/release.md) of what is built; the newest release: [releases](https://github.com/wangshang-one/lingo-craft/releases)).
- **Remaining.**
  - The installation on both computers of the user, in the order that the design asks for (the source trees renewed first). It comes before the trial of `one-folder` goes on, which needs the installed program.
  - A full backup and a real move to another computer. The first download of JMdict in the installed app.
  - License duties, due before anything is distributed. That 0.1.0 and 0.1.1 met them all is not recorded, so they are looked at before the next release: js-mdict (AGPL-3.0), the bundled pdf.js fonts ([licenses](licenses/README.md)) and the redistribution terms of the IPADIC data (0100).
  - Dictionary integrity is an open release limitation pending security review (0085). Resolve it or record the reason for closing it.
  - The installed size, with dictionary files that may be bundled twice (0100); whether to add a tool such as ESLint (0106).
  - OpenAI's guidance on the first plan welcome and the lasting plan notice. The user removed both in 0121; the difference is looked at again as a product decision. Also the conditions for a public Sign in with ChatGPT and the advice on keeping API keys.
  - Tests on a real Mac, recorded separately; among them a file of the library whose name the drive or the disk has written in decomposed Unicode: it has to be found and opened.
- **Decided by the user** ([0137](decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp)): distributed by the releases of the public repository. Nothing is signed or paid for without the user.
- **Order.** The full backup and the move to another computer come after the trial of `one-folder`; the rest waits for nothing.
- **Ends when** the installed app passed these checks on Windows and the Mac result is recorded.
- **Function:** core.

<a id="full-design-review-and-execution-plan"></a>
<a id="revised-execution-order-0075-2026-11-13-current"></a>
<a id="actual-execution-dependencies"></a>
<a id="first-work-package-details-awaiting-review"></a>
<a id="current-implementation-plan-0054-2026-11-09"></a>

## Later, without a date

Confirmed or planned, not scheduled, in no order. An item is placed above before its work starts. Where a design named here describes something already built, the code and the decision log prevail; 0074 replaced the managed copies of material of earlier designs, and 0075 and 0076 their stricter execution and sync guarantees.

- **`gemini-web-search`** (0109). The answer has to appear with Google Search Suggestions, and history, sending again and saving to notes need their limits. [Terms](https://aistudio.google.com/docs/terms#grounding-with-google-search) · [research](architecture/ai-assistant.md#web-search-feasibility-research-2026-11-15-pending-user-decision).
- **`explanation-button`** (0029, 0096). "Generate a Chinese explanation" (生成中文解释). Saving goes through a confirmation card; saving without asking was not the user's decision.
- **`materials`** (0054, 0056, 0074). What `material-items` leaves of folders, collections, associations and trash; a new version of a file that is in the library, with the places noted in the former one; whether a file that the cloud drive has not downloaded yet is told apart on the page (today one that is there as a placeholder counts as there). The app never renames, moves, deletes or writes the user's files outside the library (0074, the user). Video, web pages and online material, material packages, EPUB, and later Office files. [Design](architecture/storage.md#cloud-drive-materials-folder-and-local-database-0074-2026-11-13).
- **`ocr-and-transcription`**. OCR, text extraction and audio transcription as background tasks that can be cancelled, with the source version, the position and the user's corrections kept.
- **`courses-and-grammar`**. Course and grammar pages; IRODORI as the provisional main course (0032, 0033; its files stay out of the cloud); grammar analysis (0026) as a background task that can be cancelled and keeps the source version. The Japanese analyser is provisional: the user asked on 2026-11-14 to use an existing library first and to improve it gradually once the framework stands (0096). Kuromoji was built (0100); Sudachi was the provisional choice before (0026, [speech](architecture/speech.md)). [Feature direction](product/features.md).
- **`english`**. The English module, with Wiktionary/Kaikki as the first base data to verify and OEWN and WikDict as possible additions (0028, 0063, 0064). It starts after the Japanese flow passes. [Design](architecture/storage.md#base-language-packs-and-initial-entries-0063).

<a id="dictionary-work-and-acceptance-0059"></a>

- **`dictionaries`** (0057, 0059, 0108). Personal revisions, own entries, groups, combined lookup, updates and version switching, rebuilding an index, extra fonts, prefix and full-text search, setting which dictionary defines first, matching MDX entries to base entries, export. The comparison of js-mdict with mdictlib (the user, 2026-11-09, provisional; it needs the Rust tools). JMdict updates that keep identities, and names and kanji data as needed. [Design](architecture/storage.md#dictionary-management-revisions-and-styling-0059-consolidated-design).
  <a id="learning-integration-work-0061"></a>

- **`words-and-exercises`** (0061, 0086, 0087). Correcting entries by merging and splitting; one page per entry with all its sources, notes and exercises; excerpts over several pages, excerpts of audio, deleting excerpts; exercises from excerpts, notes and images; spelling and other question types; tuning the review to the user's own answers. [Design](architecture/storage.md#stable-language-entries-and-learning-associations-0061).
- **`notes`** (0062). Links from notes to entries, excerpts and other modules, which saving still refuses (`reference_target_unsupported`); audio and video in notes; export and import of Markdown with a notice of what is lost. [Design](architecture/storage.md#authoritative-note-body-format-0062).
- **`backup-and-restore`** (looked at again after `one-folder`). A restore wizard in the app: today a copy of the database is put back only into an empty folder, and overwriting an existing library is not supported. The copies hold the database alone: images, dictionaries, recordings and read-aloud audio lie in the chosen folder and come back only from it or its cloud drive, although 0059 asks that user dictionaries belong to a full recovery; conversations and keys are in no copy. Images that no note uses any more are never removed from the folder.
- **`speech`** (0016 to 0018, 0025, 0065). Reading corrections; upload of recordings with 30 days of retention and marks to keep them, and reuse of read-aloud audio through the cloud (`one-folder` decides whether both lie in the folder instead); original audio of dictionaries and courses; long passages; speech recognition on its own; comparison with the previous attempt and playback of single words. Gemini voices, a browser fallback and pitch accent come after that. Budgets, alerts and pausing calls stay deferred (0104, the user). Whether the read-aloud and assessment buttons also open the assistant is an open question in the [features](product/features.md). [Design](architecture/speech.md).
- **`large-libraries`**. Paging, long lists and measured response times with large amounts of data.
- **`unused-supervision-code`** (0074, 0075). The supervision of an executor process and the library lifecycle from 0071 to 0073 (`src/main/runtime/executor-lifetime.ts`, `src/main/use-cases/library-lifecycle.ts`) are used only by tests since the database runs in one thread. 0074 asked to look at whether they are still needed; they were not removed.
- **`old-acceptance-cases`**. Three lists were never compared with the tests. Compare them with the present code and tests; a gap becomes an item, the rest is closed.
  - "Critical failure sequences for design acceptance" in the [overview](architecture/overview.md#critical-failure-sequences-for-design-acceptance).
  - The folder scan: one that is slow or is replaced by a newer one, a selection that no longer exists afterwards, a new try after an error.
  - The recovery of a long-running task ([design](architecture/loading.md#handoff-from-long-task-artifacts-to-domain-results-for-review)): contact is lost after the work has finished, the confirmation that its result was registered is lost, some of several results fail, and an old run ends late while its files are being cleaned up.
- **`map-memory`**. The user's idea (2026-11-17): photos at places on a map, with words tied to them. Not discussed yet and in no plan. When it comes, its AI tools use the same mechanism on all four connections ([0119](decisions/README.md#0119-switch-the-chatgpt-account-connection-to-formal-tool-calling)).
- **Learning formats A to D** (kanji, star map, sentence blocks, town). Candidates; the user has chosen none. [Feature direction](product/features.md#candidate-directions).

<a id="ai-integration-and-release-resumption"></a>

- **Wider assistant scenarios** (0066). Several steps across modules, and what they need. [Scenarios](product/features.md#cross-module-assistant-scenarios-and-entry-points-2026-11-11-draft-for-review), a draft for review.

## With the user

Points that wait for the user's word or hand. A point leaves the list when it is done or dropped by the user.

- The look at the settings and the trial of the assistant (`assistant-user-trial`).
- Authorization for every real call and for a live OneDrive test folder; keys for the tests of OpenAI, Claude and Gemini; the local microphone test; a real Japanese–Chinese dictionary (`real-service-checks`).
- The rest of the trial of the folder, in the installed program (`one-folder`).
