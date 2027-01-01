# Lingo Craft

Lingo Craft is a language-learning desktop app for Windows. It starts with Japanese in Sakura no Niwa (桜の庭). The project is in early development and runs from source in development preview.

## What you can do

- Read PDFs and listen to audio. Look up Japanese words in JMdict or an imported MDX dictionary and save words and excerpts with links back to the material.
- Review vocabulary with FSRS and keep searchable notes with links and images.
- Use Google or Azure for read-aloud and Azure for pronunciation assessment after setting up your own service credentials.
- Use the optional assistant for explanations, example sentences, and app tools through a supported ChatGPT connection or API key.
- Keep learning records and materials in a folder that can live on a cloud drive. See the [roadmap](docs/roadmap.md#one-folder) for the remaining multi-computer checks. The app offers Chinese, English, and Japanese interfaces.

## Running locally

Install Git, Node.js 24.15.0, and npm 11.12.1. In PowerShell:

```powershell
git clone https://github.com/wangshang-one/lingo-craft.git
cd lingo-craft
npm.cmd ci
.\start-preview.cmd
```

You can also double-click `start-preview.cmd` in the repository. The first launch fetches Electron if needed. See the [environment guide](docs/development/environment.md) for the preview options and development checks.

## Repairing or reinstalling the installed app

The command in the release notes does not start the setup when `%LOCALAPPDATA%\LingoCraftProgram` exists already, because the setup can empty that folder. To repair the app, or to install it again after removing it:

1. Close Lingo Craft and Lingo Craft Preview.
2. Give the folder `%LOCALAPPDATA%\LingoCraftProgram` another name.
3. Follow "First installation" in the notes of the [newest release](https://github.com/wangshang-one/lingo-craft/releases/latest).
4. When the app works, look into the renamed folder. Delete it when nothing of your own is in it.

Your data folder and your settings are kept somewhere else and stay as they are.

## Documentation

| Topic                          | Where to start                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project rules and progress     | [AGENTS](AGENTS.md), [roadmap](docs/roadmap.md), [handoff](docs/handoff.md)                                                                                                                                                                                                                                                                                                |
| Product design                 | [Vision](docs/product/vision.md), [feature direction](docs/product/features.md)                                                                                                                                                                                                                                                                                            |
| Code and data                  | [Architecture](docs/architecture/overview.md), [workspace guide](docs/development/workspace.md), [loading conventions](docs/architecture/loading.md), [storage](docs/architecture/storage.md), [one folder](docs/architecture/one-folder.md), [the library folder, layout 2](docs/architecture/library-folder.md), [installing and updating](docs/architecture/release.md) |
| Checks and reasons for choices | [Verification](docs/development/verification.md), [decision log](docs/decisions/README.md)                                                                                                                                                                                                                                                                                 |

## License

[AGPL-3.0-or-later](LICENSE). See the [third-party notices](docs/licenses/README.md).
