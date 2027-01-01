# Current Handoff

Updated 2027-01-01. This page shows the present position. What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Released:** [v0.1.1](https://github.com/wangshang-one/lingo-craft/releases/tag/v0.1.1) on 2027-01-01, on the word of the user: the clearer question at the choice of a folder. The installed 0.1.0 has found and fetched it (the user's picture, 2027-01-01); that it starts after a restart is still to be seen. **Current item:** [`change-the-folder`](roadmap.md#change-the-folder), which **waits for the user**: they want to discuss how the files are kept, after this batch (2027-01-01). Nothing of it is built before. Until it is released, do not pick a folder with other data, and nobody moves the folder with the id by hand.
- **Its base:** [`one-folder`](roadmap.md#one-folder), decided by the user on 2026-12-27 ([0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)): one folder holds all data and may lie on a cloud drive.
- **Done:** packages 1a and 1b (the folder, the database side, the program and its pages; the old sync is out), package 2 (images and dictionaries in the folder; critical) and package 3 (recordings and read-aloud; critical). Designs: [one folder](architecture/one-folder.md), [interface and cases](architecture/one-folder-interface.md), [the folder in the program](architecture/one-folder-app.md), [images and dictionaries](architecture/one-folder-images.md), [recordings and read-aloud](architecture/one-folder-audio.md).
- **Package 4** ([design](architecture/one-folder-sent.md)): part a, the end of Windows, and part b, what the cloud drive has confirmed (both critical), are done.
- **Part c, the trial with the real Dropbox,** has begun ([results](development/verification.md)); its three findings are corrected. The rest of it waits for the installed program.
- **Under way: [`p-release`](roadmap.md#p-release), first part** (the user, 2026-12-31, [0137](decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp); [design](architecture/release.md)). Done: the core of the updates, the pages, the launcher of the preview, the packing, the release script and the trial for Windows Sandbox (critical), with tests, reviews and fault check; findings and reviews in `release\findings.md` of the records. **The first release, [v0.1.0](https://github.com/wangshang-one/lingo-craft/releases/tag/v0.1.0), is public** since 2026-12-31, made by `node scripts/release.mjs 0.1.0 --publish` from `3b5b05e` with the consent of the user. The user has installed it and found these in order (2026-12-31): the start with the notes that were there, the icon in the list of installed programs, the version and "Look for updates", the data folder on Dropbox, a note deleted and restored across the computers, and changes on both computers while Dropbox was paused on one (it stood in for no network, because the user works by remote desktop). **Next step:** the rest of the trial, when the user sits at the computer: a recording that is kept, and a restart of Windows with Dropbox paused. **Before the first release that changes the main process, the updates or the packing:** the trial also installs the release before and updates it, because the lower version of the trial is the same source with another number. For 0.1.1 this lower version stands for 0.1.0: nothing in `src/main`, `src/preload`, `src/shared`, the packing or the packages differs between them. Afterwards the rest of the trial with Dropbox in the installed program, package 5, [`mcp`](roadmap.md#mcp).
- **Never start a packed copy on this computer:** it takes the profile of the preview. It is tried in Windows Sandbox alone; tests start only with `--user-data-dir`.
- **Records** (briefs, reviews, findings and their closure, fault checks): `%LOCALAPPDATA%\agent-records\lingo-craft\`.
- `Families (2026-12-31): Claude usable; Codex usable`
- **At the same time,** when the user has time: [`assistant-user-trial`](roadmap.md#assistant-user-trial), the look at the account and API key settings and the trial of the assistant.
- **Without the user,** the first work that can proceed is [`restart-to-update`](roadmap.md#restart-to-update), not begun, then [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- Real data, real services and possible costs need the user's consent (AGENTS).

## State

- **History:** begins on 2026-12-31 with the first public commit, which holds the three corrections of the trial too.
- **Database format 20:** the app upgrades the local database at its next start and keeps a backup, as at every upgrade. An older version of the app then refuses to open it.
- **Checks:** see the [verification log](development/verification.md).
- **Installer:** the release v0.1.1 (Windows, not signed). The development preview from this workspace uses the same profile; both cannot run at the same time.
