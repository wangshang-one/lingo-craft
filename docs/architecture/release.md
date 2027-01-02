# Lingo Craft installed and updated (`p-release`, first part)

It carries out [0137](../decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp): an installed program with ordinary updates from the public repository. Risk: critical for what an update runs (U3) and for what installing, cleaning up and removing delete (U4), because neither can be undone; the rest is normal.

## Decided by the user

- 2026-12-31: [0137](../decisions/README.md#0137-an-installed-program-with-ordinary-updates-from-a-public-repository-before-mcp), an installed program with ordinary updates from the releases of the public repository. Nothing is signed or paid for without the user.
- 2027-01-01: once the new version is ready, there is a button "Restart to Update". The place as the lead reads the user's picture: Settings → About, beside "Look for updates".
- 2027-01-01: the notice at the foot of the sidebar goes; with the button it is not needed.
- 2027-01-01, proposed by the user and taken: a green dot on the entry "About" while a new version is ready. The lead's: where that entry is not seen, because Settings is closed or the sidebar is narrow, the dot is on Settings; it has words for a screen reader and as a tooltip. Updates stay in About and get no page of their own: they are one button and one line, and belong to the version that stands there.

## Dissection

**Core.**

- U1. **An update has no part in the closing.** What the closing and the end of Windows protect (typing, recordings, what the cloud drive has not confirmed) stays as it is; the restart that the user asks for (decision 5) is this very closing.
- U2. **Once the program has been installed, an update leaves a whole program to start at every moment,** also when it is ended in the middle.
- U3. **Only the package of the newest release of our repository is unpacked:** fetched from the fixed address of that release, over HTTPS and from the hosts of GitHub alone, and compared in size and SHA-512 before it is unpacked. Whoever can publish a release there is trusted; nothing else is.
- U4. **Installing, updating, cleaning up and removing touch the folder of the program alone,** and besides it only the two shortcuts and the entry in the list of installed programs: never the profile in `%APPDATA%\lingo-craft`, never the data folder. So the data folder never lies in the folder of the program: updating, cleaning up and removing delete there, and a recording can exist only once.

**Support.** Finding, fetching, telling; making a release; repair by running the setup again.

**Edges, with their simple answer.** No network, GitHub does not answer, a damaged package, a full disk, a folder that a virus scanner holds: the present version stays, the next look begins anew, and it is said only to a user who has asked. A new version that does not start although its package was tried before it became public (decision 8): nothing of the user is lost, and a newer release, whose setup is run by hand, brings the program back; never an older one, because the local database can be of the newer format already.

**Outside, and said to the user.** The setup and the removal end a running Lingo Craft without asking it (Squirrel does so before anything of ours runs). Only the user starts them, by hand, and neither takes part in an update. What is saved stays; what is not saved yet can be lost: a draft, an answer that is not written yet, a recording. The 700 ms after the last key are when a note begins to be saved, not a limit of the loss. The guide and the page of the release say: close Lingo Craft first.

## What was shown (2026-12-31, Windows 11, a small program with Electron 45 and Squirrel.Windows as in electron-winstaller 5.4.4)

- The setup installs in seven seconds for one user, without a question, into a folder with `Update.exe`, a small starter and `app-<version>`. The starter starts the `app-` folder with the highest version. A running version is not touched.
- **Squirrel's own update is not safe against an end in the middle.** It unpacks into `app-<new>` itself; when it was ended there (three of seven moments), the starter took the unfinished folder and nothing started any more. The usual installers of electron-builder replace the old version and have the same gap (its issue 7807). Tried by ending the process; that the computer loses its power was not tried, which is why the files are flushed before the renaming.
- Unpacked into another folder of the same place and then renamed to `app-<new>`: ended in the middle, the old version starts; renamed, the new one. `tar.exe` of Windows unpacks the package in about a second.
- The setup of the same version repairs a damaged one. Removing deletes the program (a few files that are in use can stay) and leaves the profile.
- Windows Sandbox starts from a script in seconds, without a network and with a folder that it can only read; Electron 45 runs in it with window, picture and PDF once it is copied to its disk, 127.0.0.1 answers, `tar.exe` unpacks.
- **The setup in the sandbox** (a small program with Electron 45, LingoCraftProgram): it installs and starts by itself after ten seconds; the shortcut starts a version that came by renaming a folder; the setup of that version repairs it; the removal after such an update calls the new version with `--squirrel-uninstall`. `Update.exe --removeShortcut` ends there with -1, because its own list still names the version that was installed; Electron's functions work, also before the program is ready. `app.relaunch` through the starter starts the version that came by renaming, with its arguments. After the removal four small files stay, `Update.exe` among them; a new installation over them works. The list of installed programs goes on naming the version of the setup.
- `https://github.com/<owner>/<repository>/releases/latest/download/<file>` leads to the newest release that is neither a draft nor a preliminary one. Its first redirection names the tag: `releases/download/<tag>/<file>`; the second leads to a host under `githubusercontent.com`. Both are answers 302 with an absolute address; the third is 200 with a `Content-Length`.

## Decisions

1. **The installer** is made by electron-winstaller (the way that Electron's own guide calls the easiest and officially supported one) from the folder that electron-builder packs. For one user, no rights of an administrator, no question; at the end the program starts. Not signed: Windows can warn at the first installation. The setup is for the first installation, and for a repair with the newest release. The program's folder is `%LOCALAPPDATA%\LingoCraftProgram`: Squirrel can empty a folder of that name before anything of ours runs, so the name is one that no version has had before, and the version that brings it refuses a data folder there (decision 6), in the preview too. The steps for the first installation look first that nothing of that name is there, and stop otherwise. Shortcuts `Lingo Craft.lnk` on the desktop and in the start menu (`Programs`), both to the starter. The program makes and removes them itself, with Electron's own functions for shortcuts, and only the installed one does. It writes one where nothing of that name is or where one to its own starter is, and removes one only when it leads to its own starter, by the real path (Windows knows a folder under a short name too): whatever else has the name stays as it is, and so does one that cannot be read. `Programs` is the usual folder under `%APPDATA%`; where an administrator has moved the start menu, that shortcut is missing in it and the program starts without it. (`Update.exe` cannot do it: it names them after the program file and its company, and after an update, of which it knows nothing, it fails and leaves both behind.) The shortcut of the development preview is called "Lingo Craft Preview" from now on.
2. **The calls of the setup** (`--squirrel-install`, `-updated`, `-uninstall`, `-obsolete`) are answered in `src/main/index.ts` before anything else: the first two make the shortcuts, `-uninstall` removes them, `-obsolete` does nothing; then the program ends. Neither the profile nor the lock of the single instance is touched (U4). `--squirrel-firstrun` is an ordinary start.
3. **The profile is that of the preview,** so nothing has to be moved; both cannot run at the same time (0075). `src/main/index.ts` sets both paths itself; it takes the folder of `--user-data-dir`, a switch that Chromium has already, in place of the usual one. A test on this computer starts only with it. Both paths are read back before a library is opened.
4. **Finding and fetching** (`src/main/update/`), only in the installed program, only one at a time: once after each start, when the window is there, and when the user asks. The first redirection of `releases/latest/download/latest.json` must be exactly `<feed>/download/<tag>/latest.json`, of our own repository, and names the tag of the newest release; this tag alone decides: `latest.json` is taken from it and must name the same version (a new release that carries the list of an older one is refused), and the package comes from the same tag (`releases/download/v<version>/Lingo-Craft-<version>.zip`). `latest.json` is `{ "version": "1.2.3", "size": <bytes>, "sha512": "<128 lower-case hexadecimal digits>" }`; further fields do not matter, and one that is missing or of another form makes it none. Every address that is asked is on `github.com` or a host under `githubusercontent.com`, over HTTPS; a redirection to any other is not followed. A version is three numbers with points between them, compared as numbers. One that is not higher than the running one and every one already unpacked is left alone. `<program>\update` is a real folder or is made as one; where something else has that name, a link for example, the look ends there and writes nothing. Each look has a folder of its own, with a random name, in it, so that an unpacking that has outlived its program writes into nothing that is used later. There the package is written, compared in size and SHA-512 (U3) and unpacked by `tar.exe` of Windows; the unpacked folder must hold the program under its name; its files are flushed to the disk, and the folder is renamed to `app-<version>` (U2). Squirrel's `Update.exe` takes no part in it. No request carries anything about the user.
5. **It is used at the next start,** or at once when the user presses "Restart to Update". Without that the program is never closed, restarted or held for an update; when it ends in the middle, the unfinished folder counts for nothing. A restart that the program makes for another reason (another data folder) is a next start too: the installed program restarts through the starter, which takes the highest version. **The button** closes the program as the user would: the pages save first, what cannot be saved is asked about, and "Keep editing" ends the restart. Only the wait for the cloud drive is left out, because the program is there again at once and goes on watching it, as after the choice of another data folder. Who closes the window meanwhile, or ends Windows, gets the end and no restart; in the last seconds of the closing the wait for the drive is not made up for then, because everything is saved in the data folder and the drive goes on by itself when Windows is there again. Settings → About: the version, the button while a version is ready, "Look for updates" with its answer, the licence, the source. A green dot on the entry About, or on Settings where that entry is not seen, says that a version is ready.
6. **Cleaning up,** after the window of a version has come up: `update\` and every `app-` folder with a lower version than the running one. One in which a folder named `Lingo Craft` lies at any depth, the place where the program keeps the data in a data folder (`part` in `src/main/folder/disk.ts`), or that cannot be read to its end, is left whole: this looks at what is there and not at which folder is chosen now, so that one that was chosen before is kept too. Only direct children of the program's own folder with exactly these names; a link that itself has such a name is left where it is, with its target; one inside a real folder goes with that folder, and its target stays untouched; what cannot be deleted stays until the next start (U4). A folder into which a `tar.exe` that has outlived its program still writes may go or stay: nothing uses it any more. Outside an installed folder (no `Update.exe` beside `app-<version>`) nothing is looked for, fetched or deleted.
   **The choice of the data folder, and saving a file where the user says** (a reply of the assistant, the only such place), refuse the folder of the program, by the real paths: that of the running program, and `%LOCALAPPDATA%\LingoCraftProgram`, also in the preview and whether it is there or not. The page, or a message, says why, and nothing is written. Every way to a choice goes through this (`look`, `choose`; the start only reads what they have written). A choice without it can come only from a source tree older than the first release: the steps for each of the two computers look, before the first installation, at where the chosen folder lies, and renew the source tree there.
7. **Two computers with different versions** meet in the folder as before: an older program keeps what a newer one has written, does not overwrite or delete it, and says so ([one folder](one-folder.md), with its tests). The first release has the formats of the preview.
8. **A release** (`scripts/release.mjs`) is made in the public repository alone, with its settings as they are by default: from the source of a commit that is pushed, exported anew, with a version that is higher than the last release. It builds, packs, makes setup, package and `latest.json` (which must name the version of the tag), and tries that very setup and that very package (decision 9): every worker, Koffi, the Japanese dictionary, PDF. Then a draft on GitHub, its files fetched again and compared, then public, last of all; the tag names the commit, and so the source and the scripts that belong to the program (AGPL).
9. **A packed program is tried in Windows Sandbox alone,** a disposable Windows of its own on the same computer, without a network and with nothing of the host but two folders made for this trial: `in` with the packages, which it can only read, and `out`, empty at its beginning, for the results (a command in the sandbox gives the host no output). There the usual profile, the shortcuts and the installed program are those of the sandbox, whoever starts the program and however its package was built; no mark in a package has to be right for that. The setup starts the program by itself at its end and gives it no switch, so a switch or a name of its own would guard only the packages in which nobody forgot it. The script on the host never starts a packed program; the one inside starts nothing unless it runs as the user of the sandbox, and shows first that a file of the host beside the shared folder cannot be read. **The feed** stands in the `package.json` that is packed; one setup more is made for the trial, with a lower version and the feed of a server on 127.0.0.1 inside the sandbox; what it updates to is the very package of the release.
10. **The licence** is AGPL-3.0-or-later for the whole, because js-mdict is AGPL-3.0; the notices go with the package.

## Interface

The tests rely on this alone.

```ts
// src/main/update/index.ts: nothing of Electron
export interface UpdateParts {
  program: string // the folder with Update.exe, the starter and app-<version>
  executable: string // name of the program's file inside app-<version>
  version: string // the running one
  feed: string // address of the releases, without a slash at the end
  name: string // of the package: <name>-<version>.zip
  ask(address: string, signal: AbortSignal): Promise<Reply> // one request; follows no redirection. In the program: ask of src/main/update/ask.ts
  unpack?(archive: string, folder: string, signal: AbortSignal): Promise<void> // unpackWithTar when left out; a test can hold it, or let something write on
  step?(step: UpdateStep): Promise<void> // for tests: awaited; a rejection is a failure there, a full disk for example
  silence?: number // milliseconds without a byte after which a request has failed; 30 000
}
export interface Reply {
  status: number
  location: string | null
  body: AsyncIterable<Uint8Array>
}
export type UpdateStep =
  | 'before-fetch' // the list is accepted, the folder of this look is there
  | 'fetched' // the package is written and not compared yet
  | 'compared' // directly before the unpacking: without it nothing was unpacked
  | 'unpacked' // whole, and nothing is flushed yet
  | 'flushing' // after the first file
  | 'flushed' // directly before the renaming
  | 'renamed'
export type LookAnswer =
  | { kind: 'current' } // nothing higher
  | { kind: 'ready'; version: string } // unpacked now or before
  | { kind: 'failed'; reason: 'not-installed' | 'no-answer' | 'not-ours' | 'damaged' | 'disk' }
// not-installed: programOf(<program>\app-<version>\<executable>) is not <program>. Nothing is asked, and cleanUp() does nothing
// no-answer: network, silence, a status that is no success (a package under another name too), no release
// not-ours: an address that may not be asked, a tag that is no version, a list that is none or of another version
// damaged: size, SHA-512, what tar.exe refuses, the program is not in the unpacked folder
// disk: writing, flushing, renaming, tar.exe cannot be started, update is no real folder
export interface Updater {
  look(): Promise<LookAnswer> // never rejects; calls that come together share one
  ready(): string | null // the highest version unpacked that is higher than the running one
  watch(listener: () => void): () => void // after ready() has changed
  cleanUp(): Promise<void> // decision 6; never rejects, and never beside a look
  stop(): void // ends requests and tar.exe; waits for nothing
}
export function createUpdater(parts: UpdateParts): Updater
export function unpackWithTar(archive: string, folder: string, signal: AbortSignal): Promise<void>
export function mayAsk(feed: string, address: string): boolean
// a feed on https://github.com: HTTPS to github.com or a host under githubusercontent.com, usual port, no name and password.
// a feed on http://127.0.0.1:<port> (trials): this origin alone. Any other feed: nothing.
export function programOf(executable: string): string | null
// the program's folder for <folder>\app-<version>\<name>.exe with Update.exe in <folder>; otherwise null

export function liesIn(folder: string, program: string): Promise<boolean> // by the real paths, the folder itself included; of a path that is not there, by the part that is

// src/main/update/ask.ts: Electron's net, with the proxy of the system
export const ask: UpdateParts['ask']

// src/main/bootstrap.ts, DesktopOptions: for tests, as fetchPack
//   update?: UpdateParts | null   left out: the installed program has its own, any other none
//   programFolders?: readonly string[]   left out: those that the choice of the data folder refuses
// src/shared/contracts/folder.ts: Offer 'refused' with the state 'program'

// src/main/update/setup-call.ts
export function setupCall(
  argv: readonly string[]
): 'install' | 'updated' | 'uninstall' | 'obsolete' | null

// src/main/update/shortcuts.ts: Electron's shell; decision 1
export interface ShortcutParts {
  starter: string // <program>\<executable>; both shortcuts lead to it
  folders: readonly string[] // in the program: the desktop and Programs of the start menu
}
export function setShortcuts(what: 'make' | 'remove', parts: ShortcutParts): void // tries every folder, then throws when one has failed; a shortcut that is not ours is no failure
export function shortcuts(what: 'make' | 'remove'): Promise<void> // of the installed program; nothing outside one

// src/main/update/restart.ts: what app.relaunch gets (decision 5)
export function restartWith(
  executable: string, // process.execPath
  argv: readonly string[],
  pid: number
): { execPath: string; args: string[] } // the starter of the installed program, otherwise the executable itself; the arguments as before the updates

// src/main/profile.ts
export function profileFolder(argv: readonly string[], appData: string): string // decision 3; --user-data-dir=<absolute path>, otherwise <appData>\lingo-craft

// src/main/start.ts: the order of a start; index.ts hands in Electron and does nothing else
export interface StartParts {
  argv: readonly string[]
  appData: string
  shortcuts(what: 'make' | 'remove'): Promise<void> // nothing outside an installed program
  useProfile(folder: string): void // makes the folder and sets both paths; throws when they do not read back as it
  claim(): boolean // the lock of the single instance
  desktop(): Promise<void>
  exit(code: number): void
}
export function start(parts: StartParts): Promise<void> // a call of the setup: shortcuts, exit, nothing else; a failure there ends the program too
```

Not built: looking for a version while the program stays open, differences between packages, going back to an older version by itself, a choice of channels.

## The pages (normal)

- `src/shared/contracts/updates.ts` holds `LookAnswer` (the updater takes it from there) and

  ```ts
  export interface UpdatesApi {
    state(): Promise<{ version: string; installed: boolean; ready: string | null }>
    look(): Promise<LookAnswer> // of the user: the answer is told, whatever it is
    restart(): Promise<void> // the closing of decision 5, then the version that is ready; refused while none is
    onReady(listener: () => void): () => void // ready has changed
    open(what: 'source' | 'notices'): Promise<void> // two fixed places, never an address or a path of the page
  }
  ```

  `ipc/updates.ts` takes a call from the main frame of the window alone, as the other bridges do. `source` is the address in `repository` of the `package.json`, for an installed program at `/tree/v<version>`, so that it is the source of the very version that runs (AGPL); `notices` is the folder with the licences of the parts, `licenses` in the resources of the packed program and `docs/licenses` in the preview.

- **Settings → About**, after Folder (`features/about`): the name and the version; "Restart to Update", only while a version is ready, and "Look for updates" with its answer below in a line `role="status"`; the licence, "Source" and "Third-party licences"; and the hint to close Lingo Craft before the setup or the removal is started by hand. While it looks, the button is out of use and the line says that it looks; this and the answer are still there when the page was left meanwhile. What each answer says: `current`, this is the newest version; `ready`, "Version x is ready. It is used at the next start.", which stands there without a question too; `no-answer`, no answer that can be used came from GitHub, try again later; `not-ours` and `damaged`, it could not be confirmed that this is the right update, and it was not used; `disk`, it could not be stored, look at the free space. Every one but `current` and `ready` says that the present version stays. In the preview the button is not there, and a sentence says that the preview gets no updates.
- **The dot** (`UpdateDot`, green, 8 px): nothing while no version is ready; then on the entry About, and while Settings is closed or the sidebar narrow on Settings, never on both. "Version x is ready. It is used at the next start." is read by a screen reader there and is the tooltip of that entry. A look that begins by itself says nothing else, also when it fails.
- **The shortcut of the preview** is `Lingo Craft Preview.lnk`, in the project folder and on the desktop. The launcher writes it where nothing of that name is or where a launcher's own shortcut is, of this source tree or of one elsewhere: its description, its program and its arguments, whole, are what a launcher writes for the folder in which it starts; anything else of that name stays, and the log says so. It takes away a `Lingo Craft.lnk` there only when it leads to this very launcher (same program and arguments), because the installed program leaves a foreign one alone and would get none of its own; anything else of that name stays. (An edge: the setup makes its link in the instant between this look and the removal, which needs two launchers and the setup at once; running the setup again brings it back.)

What tests find: `data-settings-about` on the entry, `data-about-page`, `data-about-version`, `data-update-look`, `data-update-answer` with the `kind`, or for a failure its `reason`, `data-update-restart` on the button, `data-update-dot`, `data-about-open` with `source` or `notices`.

## Packing and a release (carries out decisions 1, 8, 9, 10)

**What the package holds.** `electron-builder --dir` packs `out`, `package.json` and the packages that the program loads at run time: `@anthropic-ai/sdk`, `js-mdict`, `koffi`, `kuromoji`, `sax`, `ts-fsrs`. Everything that the build has put into the pages already stands under `devDependencies`; a check compares the packages that the built `out/main` and `out/preload` ask for with `dependencies`, both ways. (Tried on 2026-12-31: with all of them under `dependencies` the packed part is 193 MB, more than half of it never loaded, among it a drawing library for Node.) The dictionary of kuromoji goes once, from `out/main/japanese-dict`. Of Chromium's languages `en-US`, `zh-CN` and `ja` stay. The program file is `Lingo Craft.exe`, with its icon, name and version (`signExecutable: false`), not signed.

**Notices.** `licenses/` in the resources: `LICENSE` of the program, the texts of `docs/licenses`, the list that Vite makes of what it has bundled (`build.license`, for pages, main and preload), and the licence text of every package that is packed. A package without a text or a name of its licence stops the packing. The programs of Squirrel.Windows are no package that is looked at; their texts, with those of the libraries built into them, are `docs/licenses/squirrel-windows.txt`. The four Liberation fonts of pdf.js are left out (GPL-2.0 with the duty to hand on their source): pdf.js takes the fonts of the system for them.

**`scripts/release.mjs <version>`** makes everything into `release/<version>/` and changes nothing else but the folder of the exported source and the release on GitHub with its tag.

**What must hold.** R1: what is packed was built from the commit that the release names, whatever happens in the working tree meanwhile. R2: what is tried, compared and made public is one and the same release on GitHub and the same three files. R3: the public release is an ordinary one, which the installed programs find. R4: nothing is public without `--publish`; an answer that did not come is never taken for a good one. R5: who follows the notes never starts the setup where something of the name `LingoCraftProgram` is.

1. **Start.** The tree is clean, the branch is `main`, `package.json` names the version, and the commit is the one that `main` of the public repository has at this moment. This commit is held. (Whether the repository is public is not asked: only the user changes that, nothing is lost by it, and the look for updates after a release shows it.) `release/<version>/` is not there yet. GitHub has no tag `v<version>`, and its newest release is lower. (A draft that an earlier run has left is found before the own one is made, step 7: that costs a run and makes nothing public; the earlier run has said how it is removed.)
2. **The source is exported:** `git archive --output` writes the held commit into a file, and `tar.exe` unpacks it into a new folder with a short random name under `%LOCALAPPDATA%\lc-release\`, outside every repository and without a `.git`; `npm ci` there. Node looks for a missing package in every folder above; so it stops when one of these has a `node_modules` (or a `.git`), and a package that is not declared is noticed. The archive is made beside the new folder and is gone afterwards. The export runs Git with settings of its own, so that neither `core.autocrlf` nor an attributes file of this computer or of the repository's `.git` changes a file; the repository has no `.gitattributes`, which could do so too, and the export stops when the commit has one. What is made for the release still goes to `release/<version>/` of the repository. Check, desktop suite, packing and trial run there and with the scripts of there. So the working tree can change while they run, and is not looked at again. (Shown: neither `npm run check` nor the suite needs Git or an ignored file.)
3. `npm run check` and the whole desktop suite, in which the closing while a package is under way is shown (Tests, 4); then the packing twice from the same `out`: the release, and the lower version for the trial, `0.0.1`, whose feed is `http://127.0.0.1:<port>/releases`; a release has a higher version than that. Of what the program loads only `package.json` differs (`version`, `update: { feed, name }`); the version stands in the resources of the program file too. `update.feed` of the release is `<repository>/releases`, `name` is `Lingo-Craft`.
4. electron-winstaller makes each setup, one after the other: name `LingoCraftProgram`, title and program `Lingo Craft`, setup `Lingo-Craft-Setup-<version>.exe`. The package `Lingo-Craft-<version>.zip` holds the packed folder itself, with `tar.exe` of Windows; then `latest.json`.
5. The setup of the newest public release is fetched into `in\previous\`. Only the owner publishes, one release after the other, so it is still the newest one at the publishing. `scripts/trial/` runs the three ways of the trial in Windows Sandbox on these very files (Tests). It goes on only when the script of the host, in this very run and with an `out` that it has made itself, has found `passed.json` with the SHA-512 of all three files, and of the setup of the release before, as they lie there now.
6. **Before each later step, and directly before the publishing,** after everything that was fetched has been compared, GitHub is asked again: `main` still has this commit, the newest release is still lower, there is still no tag. A question without a usable answer stops; only "404 Not Found" for exactly this tag means that there is none. Between the last look and the publishing lies one call: a tag that someone with the right to push makes by hand in that moment would be taken; the files are those of the trial all the same, and the tag is corrected by hand (an edge).
7. **The draft has a number,** which GitHub gives when it is made (`POST /releases` with `draft: true, prerelease: false`, tag, `target_commitish`). The list of the releases is read to its last page before, with the login that sees drafts. Files are uploaded to the `upload_url` of this answer, fetched by the number that the release gives for each file, both as bytes and never as text; looking at the draft and making it public go by its number alone, never by its tag. If a release or draft of this tag is in the list of the releases already, or if the making of the draft has no usable answer, it stops and says that a draft can be there and how it is found and removed; it is never tried a second time by itself. So a draft that turns up late is never compared nor published.
8. **It is made public** when the three files, fetched again, have the SHA-512 of the trial, `latest.json` is right, and the release of this number is a draft, not preliminary, has this tag and commit and exactly these three files; by `PATCH /releases/<number>` with `draft: false, prerelease: false, make_latest: "true"`. Without a usable answer it says that the release can be public already and where to look.
9. **The notes** hold exactly one block of PowerShell, for the folder in which the downloaded setup lies, in Windows PowerShell 5.1 and in PowerShell 7. It lists `%LOCALAPPDATA%` and starts the setup only when that worked and nothing is called `LingoCraftProgram` there, whatever it is (folder, file, link that leads nowhere). It is one statement: a console runs what is pasted line by line, and a line that has failed does not hold up the next one.

**Interface** (`scripts/release/flow.mjs`; the tests rely on it):

```js
release(parts, { version, publish }) // → Promise<{ folder, public: boolean }>
parts = {
  here(): Promise<{ branch, head, clean: boolean, packageVersion }>,      // once, first
  github(): Promise<{ main, newest: string | null, tag: string | null }>, // each time anew
  source(commit): Promise<string>,                    // the exported folder with its packages
  check(source): Promise<void>,
  pack(source, version): Promise<{ folder, files: { setup, package, list } }>,
  trial(source, folder): Promise<unknown>,            // passed.json or null
  read(path): Promise<Buffer>,
  draft({ tag, commit, files, notes }): Promise<number>, // makes it, with its files
  view(number): Promise<unknown>,                     // as the API gives the release
  fetch(number, name): Promise<Buffer>,
  open(number): Promise<void>,
}
```

```js
github({ repository, run }) // scripts/release/github.mjs; repository "owner/name"
// → { state(version): Promise<{ main, newest, tag }>, draft, view, fetch, open }
run(args, ({ input } = {})) // → Promise<{ code, stdout: Buffer, stderr }>; args begin with `api` or `release`, input: path of a file
notes(version) // scripts/release/notes.mjs → string
exportSource({ repository, commit, under })
// scripts/release/source.mjs → Promise<string>: a new folder in `under`
```

`newest` is the version without `v`. `exportSource` takes the path of the repository and the whole hash of the commit, and does step 2 but for `npm ci`; when it stops it leaves no folder. All modules of the script are loaded at its start, so that an edit cannot change them while it runs; check, packing and trial are those of the exported folder.

`scripts/release/github.mjs` holds the parts that speak with GitHub, over one function that runs `gh` (`gh api`, and `gh release download` for the setup of the release before) and gives exit code, output and error text; its tests take recorded real answers (tag there, none, no network are recorded; making a draft, the list with it, upload, looking and fetching too, from a draft that the user had allowed and that was deleted at once, never made public). The answer to the publishing cannot be made without publishing: its cases follow GitHub's documentation, the test says so, and the real answer is recorded at the first release.

**Tests of the script,** before the code, over a small world in memory in which several drafts can have one tag: every look and answer that is wrong, missing or late, a file that changes after the trial, a `latest.json` that names another package; the slowest `fetch` ends last and `main` or the tag changes at that moment: no `open`; the last two calls are `github` and `open`; a draft whose number differs from the one asked, `prerelease` true or missing; two drafts with one tag in the small world, of which only the one with the number of this run is touched; a change of the working tree after the start plays no part, and every later part gets the exported folder; `exportSource` with the real `git` and `tar.exe` in a repository of the test: the bytes of the named commit while HEAD, index and working tree differ, no `.git`, a stop with a `node_modules` or a repository above; the block of the notes is run for real with a test folder as `LOCALAPPDATA` and a harmless program in place of the setup (nothing there: started; folder, file, broken link, a `LOCALAPPDATA` that cannot be listed: not started).

**The notes of each release** say how it is installed for the first time, because Squirrel can empty a folder before anything of ours runs (decision 1): a command to copy, which starts the downloaded setup only when nothing is at `%LOCALAPPDATA%\LingoCraftProgram` and otherwise stops and says so. Who has the program already needs no setup; for a repair, and for an installation after a removal, which leaves files of Squirrel in that folder, the notes lead to the README: the folder is renamed, whatever it is, and the same block is used again. So R5 holds there too, and nobody has to tell the folder of the program from another one. Before the first installation, a repair and the removal, Lingo Craft is closed in the ordinary way, its preview too: an open one keeps the program from starting at the end of the setup. Windows can warn, because the setup is not signed. For the two computers of the user there is one step before: the source tree is renewed and it is looked where the data folder lies.

**What the trial is given:** `<folder>\in\` with `release\` (setup, package, `latest.json`), `lower\` (setup), `previous\` (setup) and the scripts, read only in the sandbox; `<folder>\out\` for `result.txt`, `passed.json` (`{ version, setup, package, list, previous }` with the SHA-512 of what it tried) and pictures, which only help to find a cause. The PDF of the trial names a font that it does not hold, so that it shows a font of the system in place of the ones that are left out.

## Tests

Critical, before the code, through the public functions with real files, the real `tar.exe` and a server on 127.0.0.1:

1. U3: wrong SHA-512, wrong size, cut off, a package for another name, a version that is no version (`..\x`), a lower or the same version, a `latest.json` that is none, a new tag with the list of an older release, HTTP in place of HTTPS, a first answer that is no redirection or leads to another repository on the same host, a redirection to HTTP or to another host (`mayAsk` for the real feed; the server of the test is a feed on 127.0.0.1): nothing is unpacked, no `app-` folder appears. Answers as GitHub gave them (a recording in `tests/`, its signature masked; 302, 302, 200): the new version is published, and the last address is asked for exactly as it was given. A package with the right size and SHA-512 that is damaged after its first file, and a whole one without the program: the real `tar.exe`, nothing published, the next look succeeds. `ask` in the real Electron: a redirection is given back and not followed, nothing of a cookie, the signal ends the body.
2. U2: ended at each step (fetching, with a part of the package written, unpacking, flushing, before and after the renaming), a renaming that fails, a full disk (through `step` and `unpack`), an unpacking that goes on after its program has ended: at each moment the highest `app-` folder is a whole one, and the next look succeeds. Every file of the new version has been flushed by the real call before the renaming, and when one flush fails nothing is published. A restart by the installed program goes through the starter with its arguments, by any other through itself. The updater as its interface says: looks that come together are one, cleaning up waits for a look and a look for it, `watch` tells of a change of `ready()` alone and no longer after its end, `stop` ends a request and `tar.exe`, and after a silence the next look works.
3. U4: cleaning up with neighbours that look alike (`app-x`, `app-1.0.0-copy`, files, a junction to a folder with data in place of `update`, of an `app-` folder and inside of one, the profile beside it), a folder in use, not installed: only what decision 6 names is gone. A data folder in an old `app-` folder or in `update`, the chosen one or one of before, with and without its `vault.json`: that folder is whole, the others go. `look()` with a link in place of `update`: its target is unchanged. The choice refuses the folder of the program, one in it, and one that leads there by a link; saving a reply of the assistant does too, writes nothing there, says why, and writes beside it as before.
4. U1: the desktop groups of the closing and of the end of Windows pass; the button saves what was typed before it restarts, "Keep editing" ends the restart for good, and who wants the end while it saves or in its last steps gets the end; without its starter the program comes back as it was; in the real Electron, with a package under way that never ends, the closing saves what was typed, ends the program and does not wait for it.
5. Each of the four calls of the setup ends the program and touches neither profile nor lock, also when the shortcuts fail; `--squirrel-firstrun` starts it; the profile stands before the lock and before the desktop (`start`). With the real Electron and the built `index.ts`, always with `--user-data-dir`: after each call nothing of the program is in that folder; an ordinary start has both paths there. The usual profile is never touched by a test: that it is taken without the switch is shown by `profileFolder` alone.
6. The shortcuts, with the shell of the real Electron before it is ready, in folders of the test: both are made and lead to the starter; made again they are the same, and one that is missing is back; removed, both are gone, also when the `app-` folder that made them is. A file of that name with another target, one that is no shortcut and a folder of that name stay byte for byte through making and removing, and the shortcut in the other folder is made and removed all the same; so it is when the first one is ours and cannot be written or deleted, which is thrown at the end. Only `Lingo Craft.lnk` is touched, neighbours stay. Outside an installed program `shortcuts` does nothing.

With the packed program in the sandbox (decision 9; a script, before each release), after the first start always through the shortcut that the setup has made. After each installation, repair and update the script reads both shortcuts at the places that Windows itself names (desktop, `Programs`): each is there and leads to the starter; before the repair it takes the one of the start menu away:

- **The setup of the release:** installed, started by the setup itself, a library with a note and a recording made, started again; the same setup once more; removed; both shortcuts and the entry in the list gone, profile and data folder still there.
- **The package of the release:** the setup of the lower version is installed, a library made, and it updates to that package while it runs; ended by force before and after the renaming, started again, the new version there and the library whole; then removed as above. Installed again, the lower version, with the update ready, is told to restart by the button: the new version comes up with the library whole. Once it is given another data folder instead: that restart brings up the new version with that folder. Its feed is that of GitHub, so its next look ends without an answer and changes nothing.
- **The release before,** as it is public (since 2027-01-02): its setup is installed, a library made and the program closed. Now the library is copied, before any update is offered. Then the release before updates to the package of the release. It asks GitHub over https, where the server of the trial answers in the sandbox; the switches that lead it there are given to the program of the trial alone. The package has to come over the https address; this shows the way of the release before, not that of the release itself. After the download and at the end every file of the library is as in the copy, but a log of the program may have grown behind its former content by whole entries. For 0.1.1, whose library has the older layout, every byte of that library and of its database is the same from the first start of the release on: after that start, after the choice of its folder, which is refused, and at the end; the release asks for a folder, refuses that one and makes a library in a new one. A later release is followed in its own library: note and recording are read.
