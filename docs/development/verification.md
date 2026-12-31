# Verification

The [environment guide](environment.md#how-to-choose-checks) explains what the software checks cover, how to run them in PowerShell, and when to use focused or full checks. Automated desktop tests use isolated profiles, temporary data, and fake services.

## Recorded results

- **2026-12-31, core of the updates (0137):** `npm run check` (2364 tests, 2363 passed, 1 skipped), the desktop suite by its groups, five at a time (605 checks passed), and the preview suite passed. Interrupted updates were tried with real files, the real `tar.exe` and a local server; 23 faults put into the code were all detected. Squirrel's setup, repair and removal were tried with a small program in Windows Sandbox. The packed Lingo Craft has not been tried yet.
- **2026-12-31, one folder:** Static checks, the full unit suite, and all desktop groups passed on the candidate with the first trial corrections. The Windows shutdown level was read back from the running app.
- **2026-12-31, Windows and cloud drive automation:** The full check and desktop suites passed on the respective shutdown and drive-status candidates. Tests sent Windows session messages to an isolated window and used a test folder with the Windows Cloud Files API.
- **2026-11-20, live preview:** The preview suite passed, including rebuilding missing or broken shortcuts and preserving an already running preview.
- **2026-12-31, folder on Dropbox:** Notes are carried in both directions. While Dropbox is paused, normal app close waits and completes by itself after sync resumes. When Windows restarted with Dropbox paused, the preview closed without the Windows waiting screen; the saved edit was not lost. Three corrections followed: the program is asked before the others when Windows ends, a pick of the program's own folder is taken as the folder above it, and the start file fetches Electron when it is missing.
- **ChatGPT connection, against the live service:** Browser sign-in, authorization, model loading, and a streaming connection passed. Formal function calls, continuation with encrypted reasoning, example-card generation, and web search alongside function tools work. A search returned sources.
- **Speech, against the live services:** Google and Azure read-aloud played. The Azure assessment endpoint accepted a request and returned a result. A reply without recognized speech is shown as no speech; a unit test covers it with a reply of that shape. Scores for real speech are still unverified.
- **Dictionary, against the official source:** Downloading JMdict and looking up a Japanese word in the app passed.
- **Former Supabase sync, since removed:** Synchronization and keeping both texts of a conflicting note passed.
- **Intermittent desktop checks:** The vocabulary navigation timeout did not recur in six reruns. Its cause remains open. The preview runs that exited without a report had two causes, both found on 2026-12-31. Electron crashes in some starts that end in the same turn of the event loop in which it became ready; the launcher now ends one turn later. Node 24.15.0 itself sometimes ends with 0xC0000409 while a program asks a port again and again on which nothing listens; Node 24.19.0 and the Node inside Electron did not in 60 programs each. The test waits in a way that meets this less often (once in 30 runs, six at a time) until the project uses Node 24.19 ([`desktop-check-gaps`](../roadmap.md#desktop-check-gaps)).

## Still unverified

- A real Windows restart after the shutdown correction, sign-out and shutdown with the Windows waiting screen, and the packaged app. See the roadmap for the [remaining Dropbox cases](../roadmap.md#one-folder) and [live OneDrive testing](../roadmap.md#real-service-checks).
- The full assistant flow in the app, remaining live API key and attachment cases, local microphone scoring, and large or varied input files. See [real-service checks](../roadmap.md#real-service-checks).
- Release installation, updates and uninstall, and real-machine testing on macOS.
