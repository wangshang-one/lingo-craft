# Current Handoff

Updated 2027-01-02. Written anew at each breakpoint; earlier ones are in Git (`git log -- docs/handoff.md`). What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`desktop-check-gaps`](roadmap.md#desktop-check-gaps). The exit codes are done; two points remain. It needs no one until the change of Node.
- **Ready for the release 0.1.2,** which waits for the user's trial with the real Dropbox: [`change-the-folder`](roadmap.md#change-the-folder) and [`restart-to-update`](roadmap.md#restart-to-update). Both are built, checked and pushed; the licenses need nothing ([licenses](licenses/README.md)); the packed program passed the trial in Windows Sandbox ([verification log](development/verification.md)).
- **After the user's trial:** version 0.1.2 in `package.json`, then `scripts/release.mjs`, which does the trial in the sandbox again for the real version. The sentences of the program go to the user with the release, and with them: voices, the language of the read-aloud and the kind of exercise have to be chosen once more, dictionaries are imported again, and the program asks for a new folder after the update from 0.1.1.
- **The designs** are [the library folder](architecture/library-folder.md) with [the files](architecture/library-folder-files.md) and [the move](architecture/library-folder-move.md), and [installed and updated](architecture/release.md). A change of `src/main/folder/` is critical, because the move removes a source that may exist only once.
- **Next step:** the two failures seen now and then (`desktop-check-gaps`, first point). Begin with the third picture of the N2 notes (`tests/desktop/notes-n2-entry.ts`, the paste near the end): run the group `notes-n2` several times and look at `failure.png` of a run that fails. Then Node 24.19.0, which is installed on this computer beside 24.15.0.
- **Records:** `%LOCALAPPDATA%\agent-records\lingo-craft\change-folder\`, one folder for each package, `restart-to-update\` and `desktop-check-gaps\`.

## Open

- **Waits for the user:** the trial with Dropbox on the other computer (on the item); its test folder is `D:\Dropbox\Lingo Craft 测试`. In the installed program, when they sit at the computer: a recording that is kept, a restart of Windows with Dropbox paused; whether 0.1.1 starts after a restart.

## State

- **Released:** v0.1.1 (2027-01-01, Windows, not signed).
- **Limits of work here:** never start a packed copy on this computer, because it takes the profile of the preview; it is tried in Windows Sandbox alone. Tests start only with `--user-data-dir`. The preview and the installed program use one profile and cannot run together. Real data, real services and costs need the user's consent (AGENTS).
- `Families: Claude usable (2027-01-02 09:40: session 13 %, week 45 %, Fable 40 %, reset 2027-01-05 17:00; paid usage off); Codex usable (2027-01-02 12:45: 7d 22 %, reset 2027-01-08 10:55)`
