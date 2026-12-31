# Current Handoff

Updated 2026-12-31. This page shows the present position. What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`one-folder`](roadmap.md#one-folder), decided by the user on 2026-12-27 ([0136](decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)): one folder holds all data and may lie on a cloud drive.
- **Done:** packages 1a and 1b (the folder, the database side, the program and its pages; the old sync is out), package 2 (images and dictionaries in the folder; critical) and package 3 (recordings and read-aloud; critical). Designs: [one folder](architecture/one-folder.md), [interface and cases](architecture/one-folder-interface.md), [the folder in the program](architecture/one-folder-app.md), [images and dictionaries](architecture/one-folder-images.md), [recordings and read-aloud](architecture/one-folder-audio.md).
- **Package 4** ([design](architecture/one-folder-sent.md)): part a, the end of Windows, and part b, what the cloud drive has confirmed (both critical), are done.
- **Part c, the trial with the real Dropbox,** has begun ([results](development/verification.md)); its three findings are corrected. The rest of it waits for the installed program.
- **Under way: [`p-release`](roadmap.md#p-release), first part** (the user, 2026-12-31, [0137](decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp); [design](architecture/release.md)). Done: the core of the updates, the pages, the launcher of the preview, the packing, the release script and the trial for Windows Sandbox (critical), with tests, reviews and fault check; findings and reviews in `release\findings.md` of the records. The whole script has run once without `--publish` on `e87d5e5` and passed (2026-12-31, 127 of 127 lines of the trial). **Next step:** the user is asked for the first release; with the consent, `release/0.1.0` is moved aside and `node scripts/release.mjs 0.1.0 --publish` runs with Node 24.19.0 on a clean `main` that GitHub has. It makes and tries everything anew, about 40 minutes. **Pending checks at the first release:** the real answer to the publishing is recorded for `tests/release-github.test.ts`; in the first real installation the list of installed programs shows the icon of Lingo Craft. **Before the second release:** the trial also installs the release before and updates it, because the lower version of the trial is the same source with another number. Afterwards the first release, the rest of the trial with Dropbox, package 5, [`mcp`](roadmap.md#mcp).
- **Never start a packed copy on this computer:** it takes the profile of the preview. It is tried in Windows Sandbox alone; tests start only with `--user-data-dir`.
- **Records** (briefs, reviews, findings and their closure, fault checks): `%LOCALAPPDATA%\agent-records\lingo-craft\`.
- `Families (2026-12-31): Claude usable; Codex usable`
- **At the same time,** when the user has time: [`assistant-user-trial`](roadmap.md#assistant-user-trial), the look at the account and API key settings and the trial of the assistant.
- **Without the user,** the first other work that can proceed is [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- Real data, real services and possible costs need the user's consent (AGENTS).

## State

- **History:** begins on 2026-12-31 with the first public commit, which holds the three corrections of the trial too.
- **Database format 20:** the app upgrades the local database at its next start and keeps a backup, as at every upgrade. An older version of the app then refuses to open it.
- **Checks:** see the [verification log](development/verification.md).
- **Installer:** none for the current features. The app runs as the development preview from this workspace.
