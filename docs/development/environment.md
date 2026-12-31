# Environment and recovery on a new computer

The source is public under AGPL-3.0-or-later. This guide covers the Windows preview and development setup. See the [handoff](../handoff.md) for current progress and [verification](verification.md) for recent evidence.

Test baseline: Node 24.15.0, npm 11.12.1, Windows x64. Versions are centralized in `config/toolchain.json`. package.json restricts Node and npm to major versions 24 and 11, respectively, and records the package manager version. These declarations do not install tools automatically. doctor reports differences from the baseline. Mac and Linux have not yet been verified on real machines.

Ensure Node and npm are on PATH. Reopen existing terminals and IDEs after updating PATH. Use `npm.cmd` on Windows.

The repository uses LF line endings. If Git converts them on checkout, set `git config --local core.autocrlf input` in this repository and check against the existing formatting rules. Keep the lockfile.

On 2026-11-08, the shadcn/ui/sidebar-07 shell and sidebar-11 Files were integrated. Shared component sources are in renderer/src/ui and the file tree is in features/library. The shadcn CLI is not needed at runtime. Correcting the template did not add npm dependencies. Tailwind/@tailwindcss/vite 4.3.5 and tw-animate-css 1.4.0 are build dependencies. radix-ui 1.8.1, Lucide 1.70.0, react-resizable-panels 4.19.1, class-variance-authority 0.7.1, clsx 2.1.1, and tailwind-merge 3.7.0 are runtime dependencies. All are pinned exactly. The official npm registry confirmed that the peer ranges cover React 19 / Vite 8. The Windows build and desktop tests passed. Other platforms have not undergone acceptance.

0047 also added the build dependency @vitejs/plugin-react 6.2.1 for use with current Vite 8.3.6. The optional React Compiler/Babel toolchain was not installed. Since 0078, the hidden entry point uses the project’s existing electron.exe to run a Node script and adds no npm packages. The WSH/JScript used in 0048 has been retired. Full versions always come from package.json / package-lock.json.

A previous dependency install reported 6 moderate findings, all from the electron-builder/minimatch toolchain. No downgrade was forced. Third-party use client notices from early builds are historical output. See the [verification log](verification.md) for the most recent scope and evidence from actual checks. Old output does not count as a rerun in this round.

0043 introduced the Chinese, English, and Japanese interfaces without adding external dependencies. The desktop host supplies the system language by default, with English as the fallback for unknown languages. A manual choice is stored in local renderer localStorage (lingo-craft.ui-language) and is not restored from Git on a new computer. Fonts still fall back to system Chinese and Japanese fonts. System language simulation for desktop tests exists only in tests/desktop and affects neither the production entry point nor the actual local language settings.

The editor experiment on 2026-11-10 added six development dependencies: `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-unique-id`, `@tiptap/markdown`, and `@tiptap/extension-table`. All are pinned to 3.33.0 and MIT-licensed, and their registry peer ranges were checked. They were used only by `npm.cmd run test:editor` and were not added to the application’s production dependency allowlist. `npm ci` restores them from the lockfile. The test uses actual Electron Chromium and requires neither a separate browser nor jsdom. See [editor verification](../architecture/storage.md#first-round-isolated-editor-verification-2026-11-10) for the scope.

The JMdict experiment on 2026-11-10 declared the existing transitive dependency `sax@1.6.1 / BlueOak-1.0.0` as an exact development dependency and added no runtime dependencies. `npm ci` restores the parsing code without restoring the ignored official snapshot cache. Run `npm.cmd run test:jmdict -- --download` the first time. Afterward, `npm.cmd run test:jmdict` reuses the cache offline and verifies the digest. Downloading for the first time on different dates may yield different snapshots. The source date and digest in the new report take precedence, and an existing cache will not refresh automatically. See [JMdict verification](../architecture/storage.md#first-round-jmdict-source-mapping-verification-2026-11-10) for the data version and the scope of the 16 groups.

The MDX/MDD investigation on 2026-11-10 added the exact development dependency `js-mdict@7.0.0 / AGPL-3.0`. Install scripts were disabled. See the lockfile for the full transitive tree. After `npm ci`, `npm.cmd run test:mdict` can generate custom fixtures offline. Known limitations and successful reads are reported separately, and exit 0 does not establish product compatibility. The Rust comparison candidate mdictlib 0.2.8 / MIT requires at least Rust 1.97. The upstream release had no binary assets and Rust was not run, so only the Node parser has test results. See [parser investigation](../architecture/storage.md#first-round-mdxmdd-parser-diagnostics-2026-11-10) for details.

## New computer

1. Install Git and the Node/npm versions above.
2. Run `git clone https://github.com/wangshang-one/lingo-craft.git`, enter its directory, and read the README, AGENTS, and current handoff first. Check an existing working tree for uncommitted changes first.
3. Run the following in order:

```powershell
npm.cmd run doctor
npm.cmd ci
npm.cmd run check
npm.cmd run test:desktop
npm.cmd run dev
```

Use `npm` on macOS and Linux. Availability of the commands does not establish acceptance on those platforms. doctor does not depend on node_modules and checks Node/npm/Git. It does not install system software or read secrets. Restoring dependencies requires network access. `npm ci` does not fetch the program of Electron 45: `start-preview.cmd` fetches it at its first start, otherwise `node node_modules/electron/install.js` does. Keep errors if a command fails and check network access. Do not delete the lockfile or arbitrarily change versions. `npm ci` rebuilds node_modules, so do not keep manual changes there.

## Daily live preview (0046–0048)

Current entry point ([0078](../decisions/README.md#0078-run-the-hidden-preview-launcher-with-the-bundled-electronexe-and-discontinue-windows-script-host), 2026-11-13): Run `npm.cmd run dev` in a terminal or double-click `start-preview.cmd` in the repository root. The latter runs [scripts/preview-launcher.cjs](../../scripts/preview-launcher.cjs) using the bundled `node_modules\electron\dist\electron.exe`.

**Why `.wsf` is not used**: Security programs can wrongly take such a file for malware. Wrapping JScript in `.wsf`, creating a `WScript.Shell`, and running another program in a hidden window look like common script droppers in email attachments. Windows Script Host files (`.wsf/.wsh/.wsc/.vbs/.vbe/.jse/.hta`) are therefore prohibited in the repository and checked by `check:workspace`. Launchers are Node scripts run by the bundled Electron.

For daily use on Windows, double-click start-preview.cmd in the repository root. **Since 2026-11-16**, each run of the launcher places a “Lingo Craft Preview” shortcut (あ icon, `resources/icon.ico`) in both the repository root and on the desktop. The launcher rewrites missing or misdirected shortcuts and leaves other shortcuts alone. Double-clicking a shortcut runs `electron.exe` + `scripts\preview-launcher.cjs` directly, with no black CMD window flash. The main window takes several seconds to appear while the development preview builds in the background. The future installer version has no such step. There is no “Starting” window (user decision, 2026-11-16).

After app changes pass focused verification, run `.\node_modules\electron\dist\electron.exe .\scripts\preview-launcher.cjs --shortcuts-only` to validate and repair the local shortcut as needed. This mode exits after it finishes without starting another development preview process. The desktop shortcut reads directly from the current working tree. A running preview can continue using hot updates. Close its window normally and reopen it to load the full set of changes.

The shortcut was named “Lingo Craft” until 2026-12-31; that name belongs to the installed program now (0137). The launcher takes the old one away where it leads to this launcher, and leaves any other of that name alone. Shortcuts contain local paths and are not tracked. Run the root entry point to regenerate them after changing computers or moving the repository.

The launcher runs in the Electron main process and opens no window of its own. Electron is a graphical application, so no console appears. Its steps are:

- Determine the project directory from its own location.
- Check Node (`where.exe node.exe`) and existing dependencies.
- Clear inherited `ELECTRON_RUN_AS_NODE` and `ELECTRON_RENDERER_URL` (if launched in Node mode, restart itself once in normal Electron mode first).
- Run `node.exe node_modules\electron-vite\bin\electron-vite.js dev --watch` directly in hidden mode and wait for it to exit (0052, bypassing npm).
- On failure, display a native Electron error dialog.

The launcher’s own Electron configuration directory is `.test-output/preview-launcher`. It does not automatically install dependencies or modify the system environment, execution policy, or security settings.

The repository-root [start-preview.cmd](../../start-preview.cmd) clears the two environment variables above, starts `electron.exe`, and exits immediately. Directly double-clicking the .cmd may briefly flash a window. If dependencies are missing, that window prompts you to run `npm.cmd ci` first.

dev uses electron-vite dev --watch. On save, renderer UI code and CSS update through Vite. main changes rebuild and restart Electron, while preload changes rebuild and reload the page. A main process restart or full page reload loses unsaved session state. Persisted preferences such as language and theme are restored under the existing rules. Close and reopen the preview after changing configuration or dependencies.

Each launch creates a separate .test-output/preview-logs/preview-*.log with startup, compilation, and process-exit output. Repeated launches do not overwrite an active session’s log. Normal closure shows no pop-up. Missing dependencies or tools, occupied ports, and abnormal exits display an error with the full log path without automatically opening a log window. Logs are local and are not committed. Clean the directory as needed after closing the preview. This round did not set up log rotation or a product logging platform. Running npm.cmd run dev manually in a terminal still shows detailed output directly.

Closing the app window ends both the development process and the hidden launcher host. Avoid launching multiple previews. A port conflict exits only the new launch and leaves the existing process running. If you opened a window using the old entry point or npm start, close the old app before opening the new shortcut. The launcher does not take over or hide the old console. The root .cmd still works after the directory is moved. This documentation round did not launch the app or modify local shortcuts.

### Development preview implementation and acceptance (2026-11-08, 0047)

This section preserves the implementation and acceptance scope at the time. Later changes in 0078/0116 superseded the entry point. “This round,” “six scenarios,” and “not pushed” refer only to when this was recorded. The current entry point is above. See the verification log for recent results and the unresolved crash with no output. A passing rerun does not show that the cause was fixed.

The minimum workflow confirmed and requested by the user was implemented. After 0052, daily entry followed desktop Lingo Craft Live Preview → wscript / scripts/preview.wsf → Node runs electron-vite dev --watch directly → Vite → Electron main UI. start-preview.cmd hands off to the same hidden entry point. (From 2026-11-13, electron.exe / scripts/preview-launcher.cjs replaces the wscript/WSF step. See 0078.) User settings still offer only language and theme. Use npm start to preview an ordinary source build, with the installer to be delivered separately later.

| Action                                                                 | Current behavior                                                                                                     |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Double-click the desktop shortcut or repository-root start-preview.cmd | Starts localhost:5173 and opens the actual Electron main UI                                                          |
| Save CSS or ordinary React page or component changes                   | Updates automatically. Typical changes can preserve search, filters, and page elements                               |
| Change boundaries such as mixed component exports or hooks structure   | May cause a full reload or remount. State preservation is not guaranteed for all edits                               |
| Save main / preload                                                    | main rebuilds and restarts. preload rebuilds and reloads the page. These affect only the current development session |
| Fix a syntax error                                                     | Shows an error. Saving the fix restores the page without restarting the preview                                      |
| Close the app window manually                                          | Ends the preview and watchers. Subsequent saves do not reopen it. Double-click again to start a new session          |
| Launch again or with the port occupied                                 | The new launch reports an error and exits. It does not switch ports or terminate the existing window or port owner   |

The React refresh plugin @vitejs/plugin-react 6.2.1 was integrated as an exact build dependency and shares the renderer configuration with Tailwind. The official peer ranges cover current Vite 8.3.6 / Node 24.15. The React Compiler/Babel toolchain was not installed, and the renderer runtime dependency allowlist was not expanded. Files with mixed exports were not refactored across the repository.

config/vite/dev-preview.ts fixes the existing localhost:5173 / strictPort and retains the original localStorage origin. Each development server launch generates a random nonce for Vite html.cspNonce and authorizes it only in the development HTML script-src. The initialization script can run, while arbitrary inline scripts without the nonce are still blocked. Production HTML retains script-src 'self' without unsafe-inline/unsafe-eval, the refresh runtime, or a development nonce. sandbox, contextIsolation, and limited IPC retain their existing rules. The nonce is generated per local development session and is not a per-response nonce scheme for a production web server.

Real testing led to fixes for two existing issues:

- The blanket will-navigate block in window.ts also prevented Vite’s location.reload. Only an unpackaged development window may now reload itself at its exact current renderer URL. Ordinary builds still block reloads, and the development environment also blocks navigation to other URLs.
- When closing a window overlaps with a main process build, electron-vite may remove the old process’s exit listener and restart. config/vite/preview-session.ts injects a session-close marker only into the development main build. Window close/closed synchronously writes a random marker in an ignored directory. A new process created by the race checks it before creating a window and exits immediately. Normal exit cleans up the marker, and new sessions use a new marker. An old marker left after a forced exit does not prevent reopening. This did not modify node_modules or add product IPC, a resident watchdog, or a custom process-management framework.

Focused development preview command:

```powershell
npm.cmd run test:preview
```

Test orchestration is in tests/desktop/preview.ts and preview-client.ts. It uses the actual hidden entry point (electron.exe + preview-launcher.cjs since 0078, deliberately launched with ELECTRON_RUN_AS_NODE to verify that the launcher clears it). It touches only isolated sources, userData, library fixtures, dynamic ports, and test windows in .test-output. It does not change real materials or manipulate user windows. Most scenarios hide windows. The last one briefly displays an isolated main window to confirm background startup does not affect app visibility. Tests cover nonce, CSS/React state retention, syntax-error recovery, preload/main, strict port behavior, consecutive saves, native and renderer close, 0/40/150ms overlaps of close and rebuild, saving after closing, and manually reopening. Separate logs, error notices, and missing tools or dependencies are also tested under paths containing Chinese characters, spaces, and &. preview-windows.ps1 inspects the test process tree in read-only mode to confirm no console is visible, without hiding or closing any windows. The test copy captures error notices instead of showing blocking dialogs, while the actual script keeps the dialogs. When an automatic restart has already destroyed the old debug target, only close requests that had not reached the main process are retried.

Engineering verification also requires npm.cmd run check and npm.cmd run test:desktop. The latter checks that production output contains no development injection or refresh code and no nonce, and covers the existing six desktop scenarios. See the [verification log](verification.md) for the latest results and output locations. This round saves a local commit checkpoint at the user’s request, without pushing or packaging. See the handoff for actual Git status.

Current acceptance covers Windows x64. The production behavior on Mac of keeping the application alive after closing the window and this development plugin have not undergone real-machine acceptance. Cross-platform completion is not claimed. Restarting the main process or fully reloading the page clears unsaved session state. Migrating language or theme preferences between the ordinary build and development origin is outside this round’s scope. After configuration or dependency changes, close the old preview and double-click the entry point to load the new configuration. A full logging system, task platform, development settings page, and two-way mode switching are also outside this round’s scope.

Official references: [electron-vite dev and preview commands](https://electron-vite.org/guide/cli), [electron-vite hot reloading](https://electron-vite.org/guide/hmr-and-hot-reloading), [React plugin and export boundaries](https://github.com/vitejs/vite-plugin-react/tree/main/packages/plugin-react), [strict port](https://vite.dev/config/server-options.html#server-strictport), [Vite nonce](https://vite.dev/config/shared-options.html#html-cspnonce).

## Dependency changes

package.json declares direct dependencies and package-lock.json pins the complete dependency tree. Maintain them together. When moving to a new computer, use ci for ordinary restoration. Do not substitute an update command. Before adding a package, explain its purpose, platform, and runtime or development category. Continue pinning exact versions, update the boundary checks, and verify the build.

TypeScript 7 serves as the compiler. typescript-parser is the 5.9.3 alias reserved for checking tools rather than another runtime. After upgrading either, run the syntax-tree rule tests. Successful installation alone does not establish compatibility.

## What the repository restores

| Content                                                                                                 | How to restore                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source, documentation, configuration, and lockfile                                                      | Git. Uncommitted or unpushed work is absent from the remote                                                                                                                                                                                                                   |
| Dependencies                                                                                            | npm ci                                                                                                                                                                                                                                                                        |
| Build, installer, and test outputs                                                                      | Regenerate                                                                                                                                                                                                                                                                    |
| Local books, audio, and video                                                                           | Copy or back up separately, then choose the directory again in the app                                                                                                                                                                                                        |
| Most recent directory                                                                                   | Local userData/library.json. Absolute paths are not reused on another computer                                                                                                                                                                                                |
| UI language and theme                                                                                   | Local renderer localStorage, currently without cloud sync. Ordinary and development pages may store these separately                                                                                                                                                          |
| Split panes, navigation, search, and filters                                                            | Current session memory. Reload or restart may lose them, and Git does not restore them                                                                                                                                                                                        |
| Desktop shortcut                                                                                        | The local .lnk is not tracked. After changing computers or moving the repository, point it to `node_modules\electron\dist\electron.exe` with `scripts\preview-launcher.cjs` as the argument. You can also use the root start-preview.cmd or run npm.cmd run dev in a terminal |
| Hidden preview logs and close markers                                                                   | Local development output in .test-output. It is neither a library backup nor necessary to restore across computers                                                                                                                                                            |
| API keys and sign-in state                                                                              | Existing encrypted local configuration. Re-enter keys and sign in again on another computer. These do not go into Git, the chosen folder, or copies of the database                                                                                                           |
| Notes with their images, answers and other learning records, recordings, dictionaries                   | Choose the same folder in the app. It carries them all, and the local database is built from it. An image waits on the computer where it was added until it lies whole in the folder                                                                                          |
| Conversations and assistant attachments; recordings and read-aloud audio that still wait for the folder | Stored separately on the local computer and not synced through Git. The copies of the database also exclude them                                                                                                                                                              |

Do not copy node_modules as a way to restore an environment across platforms. Keep API keys out of the repository, documents, screenshots, and installers. Environment variable examples may show only variable names and fake values. There is currently no required .env. Cloud services are configured in app settings. An ignore rule does not imply an active sign-in or access to real services.

Development environment recovery and user data recovery are separate processes. The local database has per-version migrations, a copy before each upgrade and one a day. The copies hold the database alone; images, dictionaries and recordings come back from the folder or its cloud drive ([images and dictionaries](../architecture/one-folder-images.md)). A copy is put back only into an empty folder. There is no in-app restoration wizard yet, and overwriting an existing library is not supported.

## How to choose checks

Choose scope based on the behavior changed, its callers, and the entry points in use. Development iterations and ordinary commits default to the smallest check capable of catching the regression introduced by the change. When one feature changes over several rounds, first diagnose failures, then verify the combined work after it is finalized. Before the work closes, the lead checks whether the scope and evidence match.

| Change scope                                                     | How to verify                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text only, handoff, or links                                     | Review the current descriptions, links, and diffs. For documents read by runtime code or tests, verify the corresponding consumers.                                                                                                                                                                        |
| Localized logic or a single test                                 | Specify the file, for example `npm.cmd exec -- tsx --test tests/assistant-layout.test.ts`. Add related files based on callers.                                                                                                                                                                             |
| Appearance, labels, or interaction                               | Check the changed states, themes, or interaction entry points. Build once after production renderer code is finalized. Choose corresponding scenarios when desktop verification is needed. Changing only text color does not require running the full account, history, and dictionary flows.              |
| Cross-process behavior, IPC, or persistence                      | Trace the callers and cover affected routes such as write and read-back, failure, or restart. When boundaries are clear, use the corresponding unit tests and desktop group.                                                                                                                               |
| Unbounded impact, shared infrastructure, or integration delivery | Run `npm.cmd run check` on the final candidate. Run all of `npm.cmd run test:desktop` when changes span desktop domains and focused evidence cannot cover them, or when delivery requires full acceptance. Also run `npm.cmd run test:preview` for changes to the launcher, hot updates, or exit behavior. |

**Focused desktop entry point**: If `out/` already matches the current inputs, use `npm.cmd run test:desktop:focus -- --speech-space-only`. After changing production code, dependencies, or build configuration, first run `npm.cmd run build`. The original entry point, `npm.cmd run test:desktop -- --speech-space-only`, also builds automatically. The focused entry point requires one valid group. A missing, misspelled, or multiple group argument produces an error. `--words-only` covers several flows including reading, the assistant, and history. This is a combined regression. Use it only when the change requires those entry points, or when desktop evidence is needed and no narrower entry point is available. Prefer a targeted unit test for model-selection calculations alone. A model name that flashes during cold startup requires checking actual rendering while the catalog is delayed.

**Assistant controls**: Check actual rendering for affected icons, text, selection indicators, and disabled states. Add a focused assertion if the functional checks miss a visual regression. The web search desktop test covers the “+” menu: the attachment and search icons share a left starting point, and the checkmark is on the right.

**Reusing evidence**: Record the corresponding working tree or commit, command, behavior covered, result, and unverified scope. Reuse passing builds, checks, or scenarios when the inputs and environment match. If only a fixture changed, rerun the scenarios that depend on it. Describe a focused pass as a focused pass. Committing does not itself expand the test scope.

**Builds must run in PowerShell (2026-11-15, found during D2)**: Running `electron-vite build` (or `npm run build`, `test:desktop`) in a checkout on the `D:` drive in Git Bash passes the drive letter to the bundler as lowercase `d:`, while some dependencies resolve it as uppercase `D:`. The bundler treats the same React copy as two and puts both in the page. On launch the app reports `Cannot read properties of null (reading 'useContext')`, and all desktop scenarios fail. The code itself is sound. A PowerShell build includes one React copy and all scenarios pass. Run the build and all three categories of checks in PowerShell. Running only unit tests (`tsx --test`) is unaffected. To verify, count occurrences of `exports.useContext = function` in the page bundle. There should be 1.

**When security software blocks a project file (0078)**: Do not bypass it, restore the file from quarantine, or change its settings. First find out what triggered it. Windows Script Host files are prohibited for this reason. See “Daily live preview” above.

**PDF display library (0083, 2026-11-13)**: Added runtime dependency `pdfjs-dist@6.5.438` (pinned exactly, with install scripts disabled at installation). Its optional dependency `@napi-rs/canvas` is a precompiled native package only for Node environments. The app does not load it. At build time, `config/vite/pdfjs-data.ts` copies character maps, standard fonts, decoders, and color profiles to `out/renderer/pdfjs/` (about 3.6 MB). On a new computer, run `npm ci` as usual. No additional download is needed.

**Basic Japanese language pack (0084, 2026-11-13)**:

- `sax@1.6.1` moved from development to runtime dependencies. The main process loads it from node_modules at runtime.
- Real data check: first run `npm.cmd run test:jmdict -- --download` to download a copy from the official EDRDG address to `.test-output/jmdict-source` (about 10 MB). Then run `npm.cmd run test:language-pack` to create and measure lookup files from it. Neither command is in `check`. After moving to a new computer, run them when needed.
- After installing in the app, the language pack lives in `userData/packs/jmdict/` and comprises about 77 MB of lookup files and 10 MB of original files.

**Review (0087, 2026-11-13)**: Added runtime dependency `ts-fsrs@5.4.2` (MIT license, no other dependencies) for the database thread. It loads from node_modules at runtime.

**MDX dictionaries (0085, 2026-11-13)**: `js-mdict@7.0.0` moved from development to runtime dependencies. The main process and dictionary thread load it from node_modules at runtime. Its dependency `levenshtein-edit-distance` is available only as an ES module. It is loaded with require by the Node 24 bundled with Electron 45, as previously verified in desktop tests.

**Two test layers (0076, 2026-11-13)**: Database and business logic tests (domain rules, use cases, SQLite adapter, and sync merging) are written as `tests/*.test.ts` and run by `npm test` in regular Node, already included in `check`. The local Node 24.15 includes node:sqlite (SQLite 3.51.3). These tests use temporary directories or in-memory databases and complete within seconds. Real Electron tests (`tests/desktop`) cover startup, bridging, and pages, with a few database compatibility smoke tests because Electron 45 includes SQLite 3.53.4. Do not put business logic tests solely in the Electron integration tests again.

The three categories of software checks do not replace each other. Record log paths, actual execution times, and unverified platforms in the [verification log](verification.md). Generate an installer only at the user’s explicit request. The launcher no longer depends on WSH (0078). If double-clicking the entry point fails, run npm.cmd run dev in a terminal and address the actual environment separately.
