# Product Vision

## Current Architecture Direction (Reviewed 2026-12-30)

Confirmed: a desktop app built around one folder that holds all data ([0136](../decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes)), with room to extend language learning and AI tools. This supersedes the earlier focus on a browser-based website and an interface hosted on Vercel. Where the older descriptions below conflict, this section, decision 0034 and decision 0136 take precedence.

- Books, PDFs, images, and learning audio are based in the local library. The database on each computer is built from the folder and holds bibliographic information, saved words, notes, progress and history.
- The whole library can be moved and reloaded. File associations do not depend on absolute paths on the original computer. The folder may lie on a cloud drive, which carries it between computers (0136); the database stays local to each computer.
- Notes, words and review records are files in the folder. The app saves locally while the folder cannot be reached and takes in what other computers wrote; two texts of one note are both kept. Until package 4 of [`one-folder`](../roadmap.md#one-folder) is done, use one computer.
- The app uses Electron + React + TypeScript. A single database thread on each computer owns node:sqlite, notes use Tiptap, and the UI uses shadcn/ui throughout. The current app runs in development preview. The old prototype installer predates current features. Release, update, uninstall, and real-world cross-platform testing remain in work package P.
- PDF and audio reading, word lookup, dictionary management, saved words and review, notes, speech, and the AI assistant have software implementations. Course and grammar content, OCR and transcription, and the English learning module remain on the future list. MCP follows `one-folder` in the [roadmap](../roadmap.md#mcp); the unified business interfaces and four-tier permissions remain the direction.
- The app uploads no books, PDFs or recordings to sync them. A file that the user attaches in the assistant, or a recording sent for assessment, goes to the service chosen there. The rules for retaining recordings still apply.

**Current priority.** See the [handoff](../handoff.md) and the [roadmap](../roadmap.md). Software acceptance, user feedback, and outstanding checks are recorded separately.

The app already has Chinese, English, and Japanese interfaces, language navigation, and settings for system language and theme. The right sidebar contains only the AI assistant and can switch to a floating window. Reading lookup is available in the inline reader popup and on the dictionary page. Course and grammar content and English learning content are still unimplemented, even where they have navigation entries.

For daily use, open the source-based main window from the “Lingo Craft” desktop shortcut (the あ icon). The development service runs hidden, saving source updates the preview live, and closing the main window ends the session. See the [README](../../README.md#running-locally) for usage.

## Audience

The app is for individual learners and starts with Japanese for Chinese speakers. A library can be used across computers.

## Goal

Build a tool **different from the learning software already available**. Avoid making a copy of Anki or Duolingo.

Start with Japanese and add English and other languages later. Keep the overall design independent of any one language.

## Imagery

- **Lingo Craft** is the application as a whole. The name conveys language learning and carefully refining a craft. The technical name is `lingo-craft`. See historical decision 0009 for the original name and imagery, and 0067 for the rename.
- **Garden.** Each language is a garden. The Japanese module is called **Sakura no Niwa (桜の庭)** (さくらのにわ)
- ~~**Cherry blossom snow → a river of stars.** What you learn blooms in the garden. During review the wind lifts petals into cherry blossom snow, which flies into the night sky and becomes a river of stars (five cherry blossom petals = one star)~~ **Obsolete.** On 2026-11-13, the user confirmed that this is an obsolete record and no longer serves as a basis for the current design (see 0076).

## Design Principles

1. **Build on the advantage of Chinese.** Most existing software targets English speakers and does not draw on native Chinese speakers' existing knowledge of kanji.
2. **Prioritize the experience.** Use rich animation, visual effects, and advanced GUI interactions so the app is inviting to open every day.
3. **Learn from real content.** Saved words come from materials the learner reads or watches (images, PDFs, and YouTube videos), with the original sentence and source retained.
4. **Use evidence-based review.** Use FSRS. Three question types, daily quotas, undo, and seven-day statistics are already available. Keep model-generated assessments separate from actual answers.

## Out of Scope

- A custom multi-user community, social features, and leaderboards. The app has no accounts of its own
- Storing video files themselves
