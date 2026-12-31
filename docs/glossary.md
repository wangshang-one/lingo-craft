# Glossary

Status synchronized on 2026-11-12 (decisions through 0067). The standard names are Lingo Craft / lingo-craft. This glossary explains terminology. Explanations of past choices are for reference alongside the current architecture and decisions. See the [roadmap](roadmap.md) for what is not built yet and the [decision log](decisions/README.md) for what was built.

## Databases

| Term                             | Full name                  | Explanation                                                                                                                                                                                              |
| -------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB                               | Database                   | A database is where data is stored                                                                                                                                                                       |
| DBMS                             | Database Management System | Software for managing databases, such as MySQL and PostgreSQL                                                                                                                                            |
| RDBMS                            | Relational DBMS            | A relational database management system stores data in tables of rows and columns                                                                                                                        |
| SQL                              | Structured Query Language  | A query language for operating on relational databases. It specifies what to retrieve or change and leaves the procedure to the system. Python, by comparison, is a general-purpose programming language |
| NoSQL                            | Not only SQL               | Non-relational databases such as MongoDB, Redis, and IndexedDB in browsers                                                                                                                               |
| PostgreSQL                       |                            | An open-source relational database often called Postgres                                                                                                                                                 |
| MySQL                            |                            | An open-source relational database now owned by Oracle, so signing in to its official website uses an Oracle account                                                                                     |
| MariaDB                          |                            | A fork made by the founder of MySQL after Oracle's acquisition. It is largely compatible with MySQL                                                                                                      |
| SQLite                           |                            | A lightweight database whose entire contents are stored in one file                                                                                                                                      |
| RLS                              | Row Level Security         | Row-level permissions governing who can read and write each row                                                                                                                                          |
| Create, read, update, and delete | CRUD                       | The four most common SQL operations are INSERT, DELETE, UPDATE, and SELECT                                                                                                                               |

## Storage

| Term           | Explanation                                                                                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Object storage | A cloud service for storing files. Each file has a unique path and applications can upload and download it over the network. Amazon S3 is one example |
| Cloudflare R2  | Cloudflare's S3-compatible object storage. Verify quotas and charges at integration time                                                              |
| Egress charges | Charges incurred when data is downloaded from the cloud                                                                                               |
| IndexedDB      | A local database built into browsers                                                                                                                  |

## Development and Deployment

| Term                 | Explanation                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Git                  | Version control software that records a file's change history                                                                                                                              |
| GitHub               | A website that hosts Git repositories                                                                                                                                                      |
| Repository (repo)    | All of a project's files and their change history                                                                                                                                          |
| Commit               | Save a change to the history                                                                                                                                                               |
| Push                 | Upload local commits to GitHub                                                                                                                                                             |
| Vercel               | A website hosting platform that deploys automatically after connecting to GitHub                                                                                                           |
| Deployment / release | Delivering a program to its runtime environment. Websites can be deployed to a server, while desktop applications are usually built or packaged as native programs. These processes differ |
| CDN                  | A content delivery network that caches content on servers around the world for faster access                                                                                               |

## Desktop and UI

| Term                         | Meaning in This Project                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron                     | Builds desktop applications using web UI technologies. This project uses it                                                                                         |
| React / TypeScript           | Organize UI components and check code types, respectively                                                                                                           |
| renderer / main / preload    | The UI process, main desktop process, and restricted bridge layer, respectively                                                                                     |
| IPC                          | Inter-process communication. The UI requests desktop capabilities through controlled interfaces                                                                     |
| shadcn/ui                    | A UI approach that adds editable component code to the project. The app uses the sidebar-07 shell with sidebar-11 Files                                             |
| Tailwind CSS                 | Organizes UI styling through utility classes. Version 4.3.5 is integrated through its Vite plugin                                                                   |
| sidebar-07                   | The current shell, with a standard sidebar, grouped navigation, icon-only collapse, and a layout with content at the top                                            |
| sidebar-11 Files             | The source of the current left sidebar file tree, which is connected to the actual library. File reading, writing, and management need to be implemented separately |
| sidebar-08                   | The inset rounded layout previously used. Decision 0041 corrected the choice to 07 + 11 Files                                                                       |
| Theme variables              | Manage visual parameters such as color, font size, and spacing in one place                                                                                         |
| Component library / template | A component library supplies parts such as buttons and menus. A template assembles a page layout. Business behavior must be implemented separately                  |
| worker                       | A worker thread or process runs time-consuming computations so the UI or main process stays responsive                                                              |

The choices in this table reflect the status as of 2026-11-08. See the handoff for current progress. Vercel hosted the earlier web approach. The current desktop app can run independently of it.

## Development Preview

| Term                               | Meaning in This Project                                                                                                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Development preview                | Opens the real Electron main UI from the current source and updates it automatically on save. It is controlled by an external launcher                                                                                                       |
| Vite / electron-vite               | Handle frontend development builds and Electron main/preload/renderer builds and startup, respectively                                                                                                                                       |
| HMR / hot update                   | Pushes changes to modules into the running page, usually without reopening it manually                                                                                                                                                       |
| React Fast Refresh                 | Preserves state where possible when components are edited. Boundary or hook changes can still trigger a full refresh or remount                                                                                                              |
| Full reload / main-process restart | Reloading the page and restarting Electron, respectively. Either can discard unsaved in-memory state                                                                                                                                         |
| localhost:5173                     | The current fixed local development address. With strictPort, startup exits if the port is occupied                                                                                                                                          |
| CSP nonce                          | A randomly generated authorization value for a specific script. Currently only development HTML uses it for refresh initialization. The production script policy stays as it was                                                             |
| WSH / WSF / wscript                | Windows Script Host, a script file, and the console-free script host. They were used to launch development commands without a visible window. Security programs can wrongly take them for malware, so the repository forbids them as of 0078 |
| Hidden background process          | A running process with no visible command window. In this project it exits when the main UI closes and does not persist as a system service at startup                                                                                       |
| localStorage                       | Local preference storage for a page origin. It currently holds language and theme. Preferences can differ between origins                                                                                                                    |
| userData                           | Electron's local application data directory. It currently includes the last-used library folder setting. The portable learning database has its own location                                                                                 |
| Development logs                   | Per-run output under .test-output/preview-logs for diagnosing startup and compilation errors. These logs are separate from learning materials and cloud sync data                                                                            |

For daily use, double-click Lingo Craft Live Preview on the desktop to use the hidden entry point. Running npm.cmd run dev in a terminal keeps its output visible. The app settings offer no developer mode switch.

## AI-Assisted Development

| Term        | Explanation                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | Anthropic's AI coding assistant. It reads the rules in `CLAUDE.md`                                                             |
| Codex       | OpenAI's AI coding assistant. It reads the rules in `AGENTS.md`                                                                |
| AGENTS.md   | The repository's rules file for AI coding assistants, recognized by most tools                                                 |
| Handoff     | `docs/handoff.md` records current progress and the next step so work can resume after switching models or opening a new window |

## Learning

| Term                     | Explanation                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| SRS                      | Spaced Repetition System, which schedules reviews according to the forgetting curve                                                                  |
| FSRS                     | A spaced repetition scheduling algorithm that estimates memory state from review records and schedules reviews. This project has yet to implement it |
| JMdict                   | Free and open-source Japanese–English dictionary data                                                                                                |
| On-reading / kun-reading | A kanji reading derived from Chinese / a native Japanese reading                                                                                     |
