# AGENTS.md

These rules apply to all AI coding assistants, including Claude and Codex. Claude reads this file through `CLAUDE.md`. This is the single source for the rules.

## Project

Lingo Craft is a personal language-learning desktop app built with Electron + React + TypeScript. It starts with Japanese, whose module is named Sakura no Niwa (桜の庭). The local library browsing prototype is complete.

- The design documents are in `docs/`. `README.md` lists them with the work that needs each.

## Handoff (Highest Priority)

The project switches between models such as Claude and Codex and starts new conversations when they get too long. Chat histories and models' own memories can be lost or inaccessible to one another. **The repository is the only shared memory.**

### At the Start of Each New Conversation

1. Check `git status` first and preserve uncommitted work. Then run `git pull` to synchronize work from other models or computers. Report conflicts first; never overwrite or clean up files automatically.
2. Read `docs/roadmap.md` and `docs/handoff.md`, then check `git status` and `git log --oneline -10`. Read any other document only when the work needs it (the table in `README.md`).
3. Use the handoff to understand the current progress before replying. When the user says "continue" or "read the documents first," resume from the next step in the handoff's Position section. Before making changes, explain in one or two sentences what you plan to do.

### Keep the Handoff Current as You Work

- **Desktop delivery.** After each application change passes focused verification, run `.\node_modules\electron\dist\electron.exe .\scripts\preview-launcher.cjs --shortcuts-only` to verify the desktop shortcuts and repair them as needed. The fixed entry point launches the live preview from the current workspace. To load all changes, quit normally and reopen the app. Never force-close the user's window to refresh it.
- Update the relevant documents and `docs/handoff.md` after each step. If work is in progress, record the progress, what remains unverified, and the next step.
- **Three places.** `docs/handoff.md` holds the current item and its next step, `docs/roadmap.md` only what remains. Finished work is in Git, the decision log and the verification log, and leaves both files at the next breakpoint, a finished part of an open item too. What is still open becomes a roadmap item or joins one, and a lasting fact goes to the document that owns it.
- **What the user decided on a part** stands in the design of that part under "Decided by the user", or in the decision log under its number, and on the open roadmap item only until there is a design. Read it before you change the part.
- **History is searched, not read through:** `git log -- <file>` for what changed a file and why, `git blame` for a line, a word or number in `docs/decisions/README.md` for a reason, a word in `docs/development/verification.md` for evidence.
- **Commits and pushes are the AI's call (user decisions 2026-11-21).** When a coherent change has passed its checks (and, for a work package, the stages the shared rules require, decision 0135), commit it without asking, and push main when that is useful. Never commit or push unverified or unrelated work, never force-push or rewrite pushed history. Branches, tags, remotes and repository visibility still need the user's explicit request. On takeover, check the workspace first and preserve uncommitted changes.
- Briefly record proposed plans awaiting user confirmation on their roadmap item and in the roadmap's With the user section so they are easy to recover.
- Allow only one model to modify the repository at a time.
- Never keep important information only in a model's own memory (such as `~/.claude` or `~/.codex`); write it into the repository.
- End each commit message with the model that wrote it, for example `Co-Authored-By: <model name>`.

## Working with the User

- Use Chinese in conversation. Explain technical concepts in plain language.
- **Repository documents are written in English (decision 0131, user request 2026-11-20).** Conversation with the user stays in Chinese. New or edited documentation text is English. Existing Chinese documents are translated in a dedicated work package. The designs of Lingo Craft need to match no other program (0134).
- Before starting work, briefly identify the current stage of the plan and the work package for this round. After making changes, describe progress in the current stage and the next stage or work package. Claim only the scope that actually passed.
- **Implement confirmed plans directly** (user request on 2026-11-13). Within the confirmed design and execution plan (the current execution order in `docs/roadmap.md` and the relevant decisions), carry out the work directly, including choosing names, creating files or folders, editing or removing code, and recording decisions that follow from the plan. There is no need to ask about each step. Continue to state the stage and progress before and after the work. First propose a plan and wait for the user's consent before going beyond the confirmed scope, changing the product direction or requirements, working with real user data, calling external services, incurring costs, deleting user data, or changing security settings. Pushing verified work follows the commit rule above.
- Follow the user's chosen order for discussion. Wait to discuss details the user has yet to reach.
- Record a new decision of the user in the design that owns its subject, under "Decided by the user", with date and scope; one that concerns the whole program or several designs, and important decisions of the models, in `docs/decisions/README.md`. Update the related documents and `docs/roadmap.md` at the same time.

## Shared rules (from agent-craft)

The user's working rules for every model are in the `agent-craft` repository beside this one: `../agent-craft`, relative to the folder of this file. Before leading work, read its `AGENTS.md` and every file on its read list, in order. If it is not there, use the location in your global instruction file. If you still cannot tell where it is, do not lead, and tell the user.

## Engineering Module Rules (Decision 0037)

- Read `docs/development/workspace.md` before adding modules, resources, or configuration. See `docs/development/environment.md` for environment recovery and `docs/architecture/loading.md` for loading rules.
- The handoff records current state only. Keep one short current handoff in `docs/handoff.md` and replace its contents as work progresses. Do not create handoff archives. When work is interrupted, write down the current error, what is still unverified, and the next step that can be taken. Uncommitted files exist only on this computer: before another computer takes over, commit and push the verified work, and agree with the user on how the rest is transferred. Use the latest explicit instruction, the rules and decisions, and the current design to resolve discrepancies. Check the applicable behavior before recording a pass and distinguish documentation review from software acceptance. Keep secrets, the user’s material, and private absolute paths out of the documents.
- The current directory and dependency rules are in `docs/architecture/overview.md`. Identify a new feature's owning module and public interface first; do not pile feature code into startup files.
- Business services in `main/modules` are independent of Electron. The host injects files, settings, and other services. Import only public interfaces across modules.
- The renderer and preload are independent of main-process implementation. `shared/contracts` contains only communication contracts, with business logic, IO, and secrets kept outside it.
- Follow [Choosing Checks](docs/development/environment.md#how-to-choose-checks) to trace changed behavior and callers. Use focused checks for ordinary commits. Run the corresponding full gate on the final candidate when the public impact cannot be bounded or for an integrated delivery. Before the work closes, the lead checks the selected scope, the reasons for reuse, and gaps in coverage.
- **Use shadcn/ui components throughout the interface (decision 0092, user request on 2026-11-14).** Pages use only the shadcn/ui components in `src/renderer/src/ui/`. When a new component is needed, adapt the official shadcn/ui source and place it in `ui/`. Pages must use components in place of native `select`, `input`, `textarea`, `table`, `label`, radio buttons, and checkboxes (enforced by `tests/architecture.test.ts`). If shadcn/ui has no corresponding component, explain why before choosing another approach.
- **Quality rules (decision 0106, user request on 2026-11-15 to prioritize quality, consistency, and stability).** Match protection to the data category (unique data, rebuildable data, or temporary data). Reads, queries, listings, and status operations must leave access times, storage usage, and protection unchanged and must never trigger writes or cleanup. Document and test the growth limit for each new table, directory, or log. Use descriptive names in new code and declare one variable per declaration. A work package is closed as the shared rules say (decision 0135, which replaces the independent package review of 0106).
- Place test startup, screenshots, and automatic exit logic in `tests/desktop`. Keep it separate from the production application entry point. Keep dependencies, build products, and test fixture output out of commits.
