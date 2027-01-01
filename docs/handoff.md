# Current Handoff

Updated 2027-01-02. Written anew at each breakpoint; earlier ones are in Git (`git log -- docs/handoff.md`). What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`change-the-folder`](roadmap.md#change-the-folder), package 3, the move to another place: its core is done, its page is not. The page is normal work; a change of `src/main/folder/` is critical, because it removes a source that may exist only once.
- **The design** is [the move](architecture/library-folder-move.md), for decisions 15 to 20 of [the library folder](architecture/library-folder.md). Codex Astra and Codex Sol have confirmed it.
- **Done:** the move, the emptying of the old place, and the questions at the start, with the critical tests, the fault check, the confirmation, the review and the re-review (`findings-work.md`). Nothing calls it from the window yet.
- **Next step:** the page of the move and its part of the settings, with the words in three languages: what is asked at the start ("Look again", "Cancel", "Open the program without the folder", the two folders to pick from), the progress, and what waits at a former place. To be settled there: the words for a disk that gives folders no lasting numbers (M12), and the window of the progress, which opens again after it was closed (M15).
- **After it:** package 4 (the settings that go along, the voices), the rehearsal with two made-up computers of realistic size, then the release, which waits for the user's trial.
- **Records:** `%LOCALAPPDATA%\agent-records\lingo-craft\change-folder\`, `package-3\` for this one.

## Open

- **Waits for the user:** the trial with Dropbox on the other computer (on the item); its test folder is `D:\Dropbox\Lingo Craft 测试`. In the installed program, when they sit at the computer: a recording that is kept, a restart of Windows with Dropbox paused; whether 0.1.1 starts after a restart.
- **Before the next release** (it changes the main process): the trial in Windows Sandbox also installs the release before and updates it.

## State

- **Released:** v0.1.1 (2027-01-01, Windows, not signed).
- **Limits of work here:** never start a packed copy on this computer, because it takes the profile of the preview; it is tried in Windows Sandbox alone. Tests start only with `--user-data-dir`. The preview and the installed program use one profile and cannot run together. Real data, real services and costs need the user's consent (AGENTS).
- **Without the user** can also proceed: [`restart-to-update`](roadmap.md#restart-to-update), not begun, then [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- `Families: Claude usable (2027-01-01 23:20: session 22 %, week 38 %, Fable 31 %, reset 2027-01-05 17:00; paid usage off); Codex usable (2027-01-02 00:05: 7d 12 %, reset 2027-01-08 10:55)`
