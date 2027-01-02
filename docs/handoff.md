# Current Handoff

Updated 2027-01-02. Written anew at each breakpoint; earlier ones are in Git (`git log -- docs/handoff.md`). What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`change-the-folder`](roadmap.md#change-the-folder), the preparation of the release. A change of `src/main/folder/` is critical, because the move removes a source that may exist only once.
- **The design** is [the library folder](architecture/library-folder.md) with [the files](architecture/library-folder-files.md) and [the move](architecture/library-folder-move.md).
- **Done:** packages 1 to 4; the rehearsal with two made-up computers (8,160 files, 2 GB, seven steps, among them moves in both directions, work on both computers meanwhile and a stop in the middle): nothing was lost. Two things came out of it and are corrected: the program ended when a move was over before its page had loaded, and the work at a former place, which took 54 to 72 s in every pass of 30 s as long as a file waited there and now takes 2 to 9 s ([verification log](development/verification.md)).
- **Next step:** the preparation of the release: the licenses are looked at and need nothing ([licenses](licenses/README.md)); what is left is the trial in Windows Sandbox with the update from 0.1.1.
- **After it:** the release, which waits for the user's trial. No new function before it.
- **Records:** `%LOCALAPPDATA%\agent-records\lingo-craft\change-folder\`, one folder for each package.

## Open

- **Waits for the user:** the trial with Dropbox on the other computer (on the item); its test folder is `D:\Dropbox\Lingo Craft 测试`. In the installed program, when they sit at the computer: a recording that is kept, a restart of Windows with Dropbox paused; whether 0.1.1 starts after a restart.
- **Before the next release** (it changes the main process): the trial in Windows Sandbox also installs the release before and updates it.

## State

- **Released:** v0.1.1 (2027-01-01, Windows, not signed).
- **Limits of work here:** never start a packed copy on this computer, because it takes the profile of the preview; it is tried in Windows Sandbox alone. Tests start only with `--user-data-dir`. The preview and the installed program use one profile and cannot run together. Real data, real services and costs need the user's consent (AGENTS).
- **Without the user** can also proceed: [`restart-to-update`](roadmap.md#restart-to-update), not begun, then [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- `Families: Claude usable (2027-01-02 09:40: session 13 %, week 45 %, Fable 40 %, reset 2027-01-05 17:00; paid usage off); Codex usable (2027-01-02 09:31: 7d 19 %, reset 2027-01-08 10:55)`
