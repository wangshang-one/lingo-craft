# Current Handoff

Updated 2027-01-01. Written anew at each breakpoint; earlier ones are in Git (`git log -- docs/handoff.md`). What remains to be done is in the [roadmap](roadmap.md).

## Position

- **Current item:** [`change-the-folder`](roadmap.md#change-the-folder), package 2a, the files of the user in the library. Critical (the copy in the library can be the only one). What the user decided stands on the item; when the design stands it is built without asking again.
- **Counts already:** the design `architecture/library-folder-files.md` (in the working tree, not committed), confirmed by Codex Astra and Codex Sol (`confirm-design-9-*`); the critical tests by Codex Sol, reviewed and re-reviewed by Claude Fable, nothing that blocks (`tests-3.md`, `tests-3.diff`). After that confirmation one small change of the design: all temporary files of a row are looked at and `keep` takes the largest; `mayWrite` looks at the marker itself (step 5). Both discussants see it with the work.
- **The code is written and not accepted** (Codex Astra medium, task `lf2-code`, report `code.md`; the candidate is `candidate-code-1.diff`). Unit tests in the normal environment: 2,974 passed, 90 failed, 1 skipped (`unit-1.tap`, by file and reason `unit-1-failures.txt`). 39 fail with "reading 'status'": by the report of Astra `library-files-support.ts` asks `part()` before the database is open, still to be verified. 33 call `scanLibrary`, which the design takes away (`tests/folder-app-dictionaries.ts`); with an overload in `library-service.test.ts` this also stops the type check of the tests. The other 18 are not judged: `library-files-stop` (kept paths), `folder-absence`, `folder-app-material`, format 20 in `folder-app-recording-rebuild` and single ones.
- **The working tree** holds all of 2a, uncommitted: `src/` by Codex Astra, `tests/` by Codex Sol, `docs/architecture/library-folder*.md` by Claude Opus 5.6 (lead).
- **Next steps:** judge the 18 by the design; Codex Sol (task `lf2-tests`) corrects what is wrong in the tests, Codex Astra what is wrong in the code; the tests again, then the fault check, the confirmations by Astra and Sol with the review of the work by Claude Fable side by side, 2b (the pages), the final checks (static, unit, the desktop groups), commit and push. Then packages 3 (the move) and 4 (the settings).
- **Records:** `%LOCALAPPDATA%\agent-records\lingo-craft\change-folder\package-2\`.

## Open

- **The plan files** of this repository are brought into the form of agent-craft's `docs/plan-files.md` (item `plan-files` in its roadmap): this page is, the roadmap is not yet. At a breakpoint of this item.
- **Waits for the user:** the trial with Dropbox on the other computer; its test folder `D:\Dropbox\Lingo Craft 测试` stays until then and is removed afterwards. In the installed program, when they sit at the computer: a recording that is kept, a restart of Windows with Dropbox paused; whether 0.1.1 starts after a restart.
- **Before the next release** (it changes the main process): the trial in Windows Sandbox also installs the release before and updates it. A dry run of the conversion on a copy of the user's library is asked for then.

## State

- **Released:** v0.1.1 (2027-01-01, Windows, not signed). Package 1 of the item is done and not released ([results](development/verification.md)).
- **Limits of work here:** never start a packed copy on this computer, because it takes the profile of the preview; it is tried in Windows Sandbox alone. Tests start only with `--user-data-dir`. The preview and the installed program use one profile and cannot run together. Real data, real services and costs need the user's consent (AGENTS).
- **Without the user** can also proceed: [`restart-to-update`](roadmap.md#restart-to-update), not begun, then [`desktop-check-gaps`](roadmap.md#desktop-check-gaps).
- `Families (2027-01-01 18:36): Claude usable (session 21 %, week 33 %, Fable 26 %, reset 2027-01-05 17:00; paid usage off); Codex usable (7d 5 %, reset 2027-01-08 10:55)`