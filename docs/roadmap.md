# Roadmap

What remains to be done in Lingo Craft, in order, and the user's decisions that bind it. The position is in the [handoff](handoff.md). A finished item leaves this page: `git log -- docs/roadmap.md` shows what became of it (from 2026-12-31 on), the [decision log](decisions/README.md) why, and the [verification log](development/verification.md) with which evidence.

## Goals and standing decisions

- **`scope`** (the user, with the review of the whole design; kept by the order of [0075](decisions/README.md#0075-simplify-execution-guarantees-and-reorder-implementation-for-one-person-using-multiple-computers), 2026-11-13). The full design is built in phases; phasing drops no confirmed or planned feature. A feature group is complete only when all its parts are, and a part is recorded as a part. Only the user drops or narrows a feature.
- **`one-at-a-time`** (the user, 2026-11-14). One work package at a time. The places of the items are the lead's, and any lead may change them. Tests by the user and work that needs no one may go on beside each other.
- **`one-folder-for-all`** (the user, 2026-12-27, [0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)). One folder holds all data, as in Obsidian, and can lie on a cloud drive. The sync through Supabase may go.
- **`installed-and-public`** (the user, 2026-12-31, [0137](decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp)). An installer with ordinary updates comes once the findings of the trial are corrected, before `mcp`. The repository becomes public under its name, without its old history: the present version is the first commit. Its settings stay as they are by default.
- **`material-priority`** (the user, 2026-11-09). Audio and video, PDF, web pages and online material, OCR, transcription, grammar analysis and dictionaries come first. Word, Excel, and PowerPoint are lower priorities. Their interfaces stay in the design and their engines come later. EPUB follows as needed.
- **`settled-choices`**. Not selected again: Electron, React and TypeScript, the current interface with shadcn/ui, versioned JSON as the note body (0062; `one-folder` looks at it again), two read-aloud services with one assessment service (0065), and four fixed MCP permission levels (0055).
- **`real-services`** ([AGENTS](../AGENTS.md)). Real services, real user material and possible costs need the user's consent each time. Tests use fake services and isolated data.
- **`separate-projects`** (the user, 2026-11-20, [0134](decisions/README.md#0134-design-lingo-craft-on-its-own)). Its designs need to match no other program.

Every other decision of the user is in the [decision log](decisions/README.md) under its number.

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

Stage 1 is still open. Its scheduled packages were SB, which `one-folder` replaces, and P. The other items collect what earlier packages left open; their places are the lead's.

### `restart-to-update`

- **Purpose.** When a new version has been fetched, the user can change to it with one click.
- **Decided by the user** (2027-01-01): once the new version is ready, there is a button "Restart to Update". The place as the lead reads the user's picture: Settings → About, beside "Look for updates".
- **Decided by the user** (2027-01-01): the notice at the foot of the sidebar goes; with the button it is not needed.
- **Proposed by the user** (2027-01-01) and taken: a green dot on the entry "About" while a new version is ready. The lead's: where that entry is not seen, because Settings is closed or the sidebar is narrow, the dot is on Settings; it has words for a screen reader and as a tooltip. Updates stay in About and get no page of their own: they are one button and one line, and belong to the version that stands there.
- **Remaining.** The button in the three interface languages, there only while a version is ready; the line in the sidebar, with its sign in the narrow one, and its tests taken out; the dot with its tests. The button ends the program in the same orderly way as the restart for another data folder, so that what is typed is saved first, and starts through the starter, which takes the highest version. Without the click nothing restarts by itself. This changes decision 5, the interface and the list "Not built" of the [design](architecture/release.md), in the same commit as the code.
- **Order.** The lead's: first, because it is small, waits for nothing and helps only from the update after the release that brings it. It goes into the next release; the trial of that release also updates from the release before (handoff).
- **Ends when** it is released and the restart into a fetched version has passed in the trial in Windows Sandbox.
- **Function:** support.

### `change-the-folder`

- **Purpose.** The user changes the folder in the settings, and the data go along.
- **Decided by the user** (2026-12-31): the settings have "Change folder"; the user picks a folder, for example `Dropbox/Applications`, and confirms; the program then moves the whole folder `Lingo Craft` there by itself, so that it lies in `Dropbox/Applications/Lingo Craft/`.
- **Decided by the user** (2026-12-31): the program is responsible for its own folder alone and never looks at or handles what lies above or beside it. So the user's PDFs and audio lie in `Lingo Craft` too. This replaces, for the place of the material, what [0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes) took over from 0074.
- **Decided by the user** (2026-12-31): as Obsidian knows a vault, the program knows the one folder `Lingo Craft` as the one library, and this folder is the library itself: there is no folder named by an id between it and the data. What marks the library is a part of the library and lies with the data, in a small folder of its own if that is useful (as `.obsidian`).
- **Decided by the user** (2026-12-31): the settings lie in the library too, because many will come, for example of the display and the fonts. Keys and connections of outside services stay on each computer.
- **Decided by the user** (2027-01-01), point by point:
  1. **The picture of the folder.** The mark is `vault.json` at the first level, no folder `.lingo-craft/`. The settings have a folder of their own. `records/` and `recordings/` were too alike for the user; the names below are the lead's answer, to which the user has not objected.

     ```
     Lingo Craft/
       vault.json      the mark: id of the library, number of the layout (2)
       settings/       the settings that go along
       notes/          images/
       learning/       words, answers, reading positions (today records/)
       dictionaries/
       recordings/     the user's own voice
       read-aloud/     audio made by the program (today speech/)
       files/          pdf/  audio/  videos/: the user's material
     ```
  2. **The material is kept by the program,** as Zotero does; the user does not arrange `files/` on the disk, because the program could then no longer find it. This replaces, for the copies in `files/`, the rule of [0074](decisions/README.md#0074-keep-materials-on-a-cloud-drive-and-the-database-local-with-app-sync-for-learning-records-only) that the program never renames, moves or deletes the user's files; originals outside are still never touched. By kind of file: `pdf/`, `audio/`, `videos/`. **Agreed as a first outline:** an item (one lesson, say) has a number and holds several files, each with a number of its own; what belongs together is kept with the item, and the file does not move for it; released in two steps, first the folder, then items and groups ([`material-items`](#material-items)). The user asks to learn from how Zotero keeps files and how Obsidian keeps a vault, and leaves the details to the discussion of the models.
  3. **Moving out of a cloud drive** is allowed. The program says once before it that other computers get nothing more and that the copy in the drive goes and cannot be got back after some time. No old copy stays in the drive.
  4. **After a move** no old folder stays. The other computer says "找不到资料库。请选择现在的位置。" and its user chooses the place once. "Write notes and words back" is put away below, for a library that is really lost.
  5. **Settings that go along:** fonts and display to come (size of the text included), language and voice of the read-aloud, new words a day, kind of exercise. **On each computer:** language of the interface, theme, keys, sign-ins, AI service and model, "Let the assistant run changes that can be undone", sizes and places of windows and panels, place of the library, hints already seen. The last change of each setting wins; a font that is missing here is replaced for the display alone.
- **Decided by the user** (2027-01-01): this is an important change of the whole structure, so several models discuss it and every detail is designed well; how all data inside are classified, settings and every kind of file included, is one point of that discussion. **When the final design stands, it is built without asking again.**
- **Measured with the real Dropbox** (2027-01-01, the user's consent, made-up files in `Lingo Craft 测试`; records `change-folder\`, `whole-brief-first.md`): a folder renamed inside Dropbox is whole at once and its files say "in sync" at once, so that state proves nothing about a move; a folder moved out makes Dropbox ask, and "Cancel" there moves it back by itself; with files that are online only, moving out is refused and Dropbox then fetches them. **Waits for the user,** who has no time for it now: the other computer, what it sees of a move and what becomes of a file added while its Dropbox is paused. The test folder stays until then and is removed afterwards.
- **Remaining.** A design first (critical: it moves data that may exist only once). To settle in it:
  - The new place is whole and checked before it is used; the old one goes only after that; what holds when the program, the computer or the drive stops half-way.
  - The target already holds a `Lingo Craft`, this library or another; it lies on another disk, is full or cannot be written.
  - The other computer, whose folder is gone from the old place, and files that it had not sent.
  - The import into `files/`, and the step from today: the picked folder is searched for PDFs and audio with everything below it. Proposed by the lead: the user picks the old folder in the import, the program copies the files in and joins them to their registrations, so that reading positions and excerpts hold, and the user removes the originals. A file is found by its number; a digest of its content is a second way and shows a file that is imported twice.
- **Resume point:** the move and the layout had two rounds (lead and Codex Astra; records `change-folder\`). Agreed there: layout 2 in `vault.json`; on the same disk the folder is renamed, on another it is copied, compared and then removed; the old version stops at the layout 2; one record for each setting. Found wrong on 2027-01-01: registered files are not known by their content today; a file that is gone from its path is offered by equal name and size and confirmed by the user ([0081](decisions/README.md#0081-in-place-material-registration-folder-binding-and-in-folder-backup-m5-part-1)). Open: a move ordered by the user as a named exception to L6, what a real Dropbox does with a renamed folder, the database of a library that was begun anew by mistake, files that the other computer had not sent, and all of `files/`, which was not discussed in those rounds. **Next:** Codex Astra and Codex Sol design the whole folder independently of each other (`whole-*.md`); then the exchange, the whole design, its confirmation, and the building.
- **Order.** The lead's: next, before the export of notes, because the user needs it now and it can change where things lie.
- **Function:** core.

### `material-items`

- **Purpose.** What belongs together stands together: a lesson with its PDF and its recordings, and later videos, web pages and notes.
- **Agreed by the user as a first outline** (2027-01-01): items that hold several files, and groups (a textbook, say) that hold items; the user decides what belongs together.
- **Remaining.** Putting files into an item at the import and later, groups, the import of a whole folder, other names for what is shown, deleting with a way back. It takes the first part of `materials` and [`material-entry-removal`](#later-without-a-date) with it. The separation of item, file and group stands in the [storage design](architecture/storage.md#separate-identity-content-and-organization), and the database has items and files already.
- **Order.** The user, 2027-01-01: after `change-the-folder`, whose numbers of files it uses, so that no file moves again.
- **Ends when** it is released and the user has put a lesson together with it.
- **Function:** core.

### `one-folder`

- **Purpose.** One folder holds all data of the user and can lie on a cloud drive: notes with their images, words, review records, PDFs, audio, dictionaries ([0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)). A second computer needs only the folder.
- **State.** Packages 1a, 1b, 2 and 3 are built and tested ([one folder](architecture/one-folder.md)): the app keeps notes with their images, words, review records, recordings and read-aloud audio in the chosen folder. PDFs, audio and dictionaries already lie in the chosen materials folder (0074). The folder replaces Supabase sync.
- **Steps.**
  1. Records and notes in the folder ([interface and cases](architecture/one-folder-interface.md)). 1a, the folder and the database side, is done. 1b: connected to the app ([design](architecture/one-folder-app.md); done since 2026-12-30: the program works in the folder, the code of the sync through Supabase and its saved files are out).
  2. Images and dictionaries ([design](architecture/one-folder-images.md)): done since 2026-12-30.
  3. Recordings and read-aloud ([design](architecture/one-folder-audio.md)): done since 2026-12-30.
  4. Whether the cloud drive has confirmed everything, and first that nothing is lost when Windows ends ([design](architecture/one-folder-sent.md)): both done since 2026-12-31; then a live Dropbox trial across computers. It has begun ([first results](development/verification.md)) and goes on in the installed program ([`p-release`](#p-release)): a real restart while Dropbox is paused, deleting and restoring a note, a recording, changes on both computers while one is offline. Also: that no recording keeps waiting because the drive changes the times of a file; what the first start with a full folder costs. The test files of the old audio store (`userData/speech/recordings`, `cache`, `space.sqlite`) go with the other test data.
  5. Export of notes to Markdown.
- **Old data.** The folder starts empty, and no conversion is built, under 0136. The old learning records are deleted when the folder is in use, in the local databases with their backups (the user, 2026-12-27, 0136). The files in the materials folder stay.
- **Taken over from `sb-real-world-test`,** which this item replaces. Its cases are tried with a shared folder across computers: images, changes just before quitting, deletion and restoration, offline changes. Also the question of [0108](decisions/README.md#0108-d2-implementation-plan-for-dictionary-management-and-styles): deleting a dictionary for good on one computer can make the cloud drive delete the file both use, and a change on the other computer can bring its record back without the file.
- **Until then** each computer works on its own data, and the sync gets no new functions.
- **Ends when** two computers work from the folder, the cases above are recorded in the verification log, and the code of the sync through Supabase is removed.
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
  - The `words` desktop group passes again since 2026-12-27. Its timeout of 2026-12-02 at `[data-dictionary-navigation]` did not come back in six runs; the cause was not found.
  - The programs of the group `update` (`tests/desktop/update-*.ts`) set exit code 1 only when they catch an error. One that waits for something that never comes would end with 0 and count as passed; no such wait is known. As in `scripts/smoke.ts`, 0 may come only after the last check.
  - Node 24.19.0 in place of 24.15.0 (`config/toolchain.json`, README, the environment guide): 24.15.0 sometimes ends with -1073740791 while a program asks a port on which nothing listens, which ended the preview test without output ([verification log](development/verification.md)). The change concerns both computers of the user, so it comes with the steps for the installed program.
- **Ends when** the group passes, and each of the other failures is explained or closed with a reason.
- **Function:** support.

### `open-review-notes`

- **Purpose.** Resolve the points left by earlier reviews. Since [0135](decisions/README.md#0135-close-work-packages-as-the-shared-rules-say) only critical work needs one: work with credible harm that cannot be undone, such as the loss of the only copy of data still needed or the disclosure of secrets or private data.
- **Remaining.** Decide by risk whether a review is still needed, and run it or close the point with its reason. AP (0118), 0130, 0133 and A11 had their independent review and the findings were fixed; only the fixes had no second one, which 0106 did not ask for. Unclear is 0119, where earlier records disagree on whether the changes received an independent review.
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

- **Purpose.** Lingo Craft can be installed, updated and removed (work package P). The first public release is v0.1.0 (2026-12-31).
- **First part, before the trial of `one-folder` goes on** ([design](architecture/release.md)). Done: all documents read, the licence, the repository public, the core of the updates with its critical tests and reviews, the pages (Settings → About, the line in the sidebar, the shortcut of the preview under its own name), the packing and `scripts/release.mjs`, the trial of the packed program in Windows Sandbox, and the first release. Left: its installation on both computers, in the order that the design asks for (the source trees renewed first).
- **Remaining.**
  - A Windows installer; update, removal, and keeping the user's material; a full backup and a real move to another computer. The first download of JMdict in the installed app.
  - License duties before anything is distributed: js-mdict (AGPL-3.0), the bundled pdf.js fonts ([licenses](licenses/README.md)) and the redistribution terms of the IPADIC data (0100).
  - Dictionary integrity is an open release limitation pending security review (0085). Resolve it or record the reason for closing it.
  - The installed size, with dictionary files that may be bundled twice (0100); whether to add a tool such as ESLint (0106).
  - OpenAI's guidance on the first plan welcome and the lasting plan notice. The user removed both in 0121; the difference is looked at again as a product decision. Also the conditions for a public Sign in with ChatGPT and the advice on keeping API keys.
  - Tests on a real Mac, recorded separately.
- **Decided by the user** ([0137](decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp)): distributed by the releases of the public repository. Nothing is signed or paid for without the user.
- **Follows** package 4 of `one-folder`. The full backup and the move to another computer come after its trial.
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
- **`materials`** (0054, 0056, 0074). Folders, collections, associations and trash for registered material; renaming and moving in the app's own organisation only, because the app never renames, moves, deletes or writes the user's files (0074, the user); new versions of files changed outside; the registration list instead of the folder scan as the authority on the page (0082); whether "Not on this computer" is shown for files the cloud drive has not downloaded. Video, web pages and online material, material packages, EPUB, and later Office files. [Design](architecture/storage.md#cloud-drive-materials-folder-and-local-database-0074-2026-11-13).
- **`material-entry-removal`** ([one folder in the program](architecture/one-folder-app.md), decision 11). A way to take a registered file out of the list: today an entry stays for ever, also when the user has deleted the file, or when it was made of a file of another library that lay in the folder for a moment. Until then such an entry is shown as missing and can only be pointed to another file.
- **`decomposed-names`** ([one folder in the program](architecture/one-folder-app.md), decision 12). Files whose name lies on the disk in decomposed Unicode, as macOS writes it, can be registered and opened: the search then keeps the path of the disk beside the one that the entry holds. Until then such a file must be renamed first. Worth it once files come from a Mac.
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

- The look at the design of `one-folder`.
- The look at the settings and the trial of the assistant (`assistant-user-trial`).
- Authorization for every real call and for a live OneDrive test folder; keys for the tests of OpenAI, Claude and Gemini; the local microphone test; a real Japanese–Chinese dictionary (`real-service-checks`).
- The rest of the trial of the folder, in the installed program (`one-folder`).
