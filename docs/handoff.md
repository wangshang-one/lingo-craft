# Current Handoff

Updated 2027-01-02. Written anew at each breakpoint; earlier ones are in Git (`git log -- docs/handoff.md`). What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`change-the-folder`](roadmap.md#change-the-folder), package 4, the settings that go along. Normal. A change of `src/main/folder/` is critical, because the move removes a source that may exist only once.
- **The design** is [the library folder](architecture/library-folder.md), decisions 26 to 28; the draft of their interface is `package-4\interface-draft.md` of the records and goes into the design with the work.
- **Done:** packages 1 to 3: the library, the files, the move with its page ([design](architecture/library-folder-move.md)).
- **Next step:** put the draft into the design and send `package-4\brief-tests.md` to Codex Sol, who checks the section and writes the tests; another model writes the code, and Sol checks it.
- **After it:** the rehearsal with two made-up computers of realistic size, then the release, which waits for the user's trial.
- **Records:** `%LOCALAPPDATA%\agent-records\lingo-craft\change-folder\`, `package-4\` for this one.

## Open

- **Waits for the user:** the trial with Dropbox on the other computer (on the item); its test folder is `D:\Dropbox\Lingo Craft 测试`. In the installed program, when they sit at the computer: a recording that is kept, a restart of Windows with Dropbox paused; whether 0.1.1 starts after a restart.
- **Before the next release** (it changes the main process): the trial in Windows Sandbox also installs the release before and updates it.

## State

- **Released:** v0.1.1 (2027-01-01, Windows, not signed).
- **Limits of work here:** never start a packed copy on this computer, because it takes the profile of the preview; it is tried in Windows Sandbox alone. Tests start only with `--user-data-dir`. The preview and the installed program use one profile and cannot run together. Real data, real services and costs need the user's consent (AGENTS).
- **Without the user** can also proceed: [`restart-to-update`](roadmap.md#restart-to-update), not begun, then [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- `Families: Claude usable (2027-01-02 04:08: session 16 %, week 42 %, Fable 37 %, reset 2027-01-05 17:00; paid usage off); Codex usable (2027-01-02 04:20: 7d 17 %, reset 2027-01-08 10:55)`
