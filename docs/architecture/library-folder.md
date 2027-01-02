# The library folder, layout 2

Risk **critical**: it moves and rewrites data that may exist only once, and takes the user's material into the program's care. Designed on 2027-01-01 by Claude Opus 5.6, Codex Astra and Codex Sol; both confirmed it. It carries out [`change-the-folder`](../roadmap.md#change-the-folder) and prepares [`material-items`](../roadmap.md#material-items). **Changed on 2027-01-01** for the user's word that no old data has to be carried over, but perhaps a dictionary, which can be imported again: what served only the library of 0.1.1 and the material registered by it is out. It changes [the one folder](one-folder.md) in the places named at the end; everything else there holds.

## Decided by the user

On the folder and its change, from the conversations of these dates.

- 2026-12-31: the settings have "Change folder"; the user picks a folder, for example `Dropbox/Applications`, and confirms; the program then moves the whole folder `Lingo Craft` there by itself, so that it lies in `Dropbox/Applications/Lingo Craft/`.
- 2026-12-31: the program is responsible for its own folder alone and never looks at or handles what lies above or beside it. So the user's PDFs and audio lie in `Lingo Craft` too. This replaces, for the place of the material, what [0136](../decisions/README.md#0136-one-folder-holds-all-data-the-files-are-the-data-and-the-sync-through-supabase-goes) took over from 0074.
- 2026-12-31: as Obsidian knows a vault, the program knows the one folder `Lingo Craft` as the one library, and this folder is the library itself: there is no folder named by an id between it and the data. What marks the library is a part of the library and lies with the data, in a small folder of its own if that is useful (as `.obsidian`).
- 2026-12-31: the settings lie in the library too, because many will come, for example of the display and the fonts. Keys and connections of outside services stay on each computer.
- 2027-01-01, point by point:
  1. **The picture of the folder.** The mark is `vault.json` at the first level, no folder `.lingo-craft/`. The settings have a folder of their own. `records/` and `recordings/` were too alike for the user; the names below are the lead's answer, to which the user has not objected.

     ```
     Lingo Craft/
       vault.json      the mark: id of the library, number of the layout (2)
       settings/       the settings that go along
       notes/          images/
       learning/       words, answers, reading positions (today records/)
       dictionaries/
       recordings/     the user's own voice
       read-aloud/     audio made by the program (today speech/)
       files/          pdf/  audio/  videos/: the user's material
     ```

  2. **The material is kept by the program,** as Zotero does; the user does not arrange `files/` on the disk, because the program could then no longer find it. This replaces, for the copies in `files/`, the rule of [0074](../decisions/README.md#0074-keep-materials-on-a-cloud-drive-and-the-database-local-with-app-sync-for-learning-records-only) that the program never renames, moves or deletes the user's files; originals outside are still never touched. By kind of file: `pdf/`, `audio/`, `videos/`. **Agreed as a first outline:** an item (one lesson, say) has a number and holds several files, each with a number of its own; what belongs together is kept with the item, and the file does not move for it; released in two steps, first the folder, then items and groups ([`material-items`](../roadmap.md#material-items)). The user asks to learn from how Zotero keeps files and how Obsidian keeps a vault, and leaves the details to the discussion of the models.
  3. **Moving out of a cloud drive** is allowed. The program says once before it that other computers get nothing more and that the copy in the drive goes and cannot be got back after some time. No old copy stays in the drive.
  4. **After a move** no old folder stays. The other computer says "找不到资料库。请选择现在的位置。" and its user chooses the place once. "Write notes and words back" is put away below, for a library that is really lost.
  5. **Settings that go along:** fonts and display to come (size of the text included), language and voice of the read-aloud, new words a day, kind of exercise. **On each computer:** language of the interface, theme, keys, sign-ins, AI service and model, "Let the assistant run changes that can be undone", sizes and places of windows and panels, place of the library, hints already seen. The last change of each setting wins; a font that is missing here is replaced for the display alone.
- 2027-01-01: this is an important change of the whole structure, so several models discuss it and every detail is designed well; how all data inside are classified, settings and every kind of file included, is one point of that discussion. **When the final design stands, it is built without asking again.**
- 2027-01-01: there is no old data to migrate, perhaps one dictionary. The lead's reading, told to the user: nothing of 0.1.1 is converted or carried over, a dictionary is imported again, and an old library stays as it is, not read, changed or removed (decision 11).

**Measured with the real Dropbox** (2027-01-01, with the user's consent, made-up files): a folder renamed inside Dropbox is whole at once and its files say "in sync" at once, so that state proves nothing about a move; a folder moved out makes Dropbox ask, and "Cancel" there moves it back by itself; with files that are online only, moving out is refused and Dropbox then fetches them.

## Dissection

**Core.** What exists only once: texts of notes, records of learning, images, recordings, and from now on files whose original the user has removed. It is lost

- C1. when a source goes before its copy is whole at a place the program will find again;
- C2. when a file that came late, from the other computer or after the last look, goes with a folder that was taken for empty or copied;
- C3. when what two libraries hold is mixed, so that one wins over the other without the user's wish;
- C4. when a position, an excerpt or an answer is tied to another file than the one it was made with.

**Support.** A person who opens the folder understands it. The other computer, which learns of a change later, or half. Settings that go along.

**Edges, with their simple answer.** No room, no right to write, a name that is taken, a path that is too long: refused before anything happens. A folder that is not there: the program waits and says so. An older version: it stops at the marker. A library of an older version: it is not used (11).

Absence proves nothing: a file that is not there may be on its way. This is L2 of the one folder and holds for every step below.

## Invariants

- **F1.** A source goes only after the same bytes, or for a record what stands for it under the rules of the store, were read back at their new place by this computer, and the cloud drive has confirmed them there or, where Windows names no drive, the user has ordered the removal.
- **F2.** The program removes single files that it has compared, never a folder with what is in it. A folder goes when it is empty.
- **F3.** No file is written over another one with other content. Both stay, and it is told.
- **F4.** Nothing of another library enters this one.
- **F5.** An original outside the folder is never changed, moved or removed.
- **F6.** After a stop at any moment, the next start knows from `folder.json` and from what lies on the disk where the library is, and goes on. What the user has typed is in the database all the while.

## The folder

```
Lingo Craft/
  vault.json                                  {"layout":2,"library":"<id>"}
  settings/<log>                              settings that go along
  notes/<note>/<line of edits>.json           notes/index/<log>          trash, restoring, deletion for good
  images/<digest>.<ext>                       images/index/<log>         data of images
  learning/words/<log>                        words, saves, examples, excerpts, encounters
  learning/exercises/<log>                    exercises, answers, answers taken back
  learning/reading/<log>                      reading and listening positions
  learning/speaking/<log>                     results of speaking, "Keep"
  dictionaries/<dictionary>/<digest>.<ext>    dictionaries/index/<log>   names, order, look, trash
  recordings/<attempt>[.<change>].wav         recordings/kept/<attempt>.<change>.wav
  read-aloud/<request>.<content>.mp3
  files/pdf|audio|videos/<file>/<name>        files/index/<log>          files and items, later groups
```

1. **`<log>` is `<year-month>.<computer>.jsonl`.** A person sees the months first. Each computer writes only its own. Format of a line, checksum, clock and the rules by which one line wins over another stay as they are.
2. **Each kind of record has one home,** by one table in the code, which the writer, the reader and the look at the drive share. A valid line in another log of the library counts all the same, and a line that is there twice counts once.
3. **Folders are made when something comes into them.** An absent or empty one means nothing.
4. **Each line and each note file names its library** (`library`, beside `v`). It is added when writing and checked when reading; the database does not keep it. What names another library, or none, is not taken in, stays as it is and is counted for the page of the folder ("这里还有另一个资料库的内容"). This is for a second computer that began a library of its own in the same place before the drive had brought this one: its settings or its order of dictionaries would otherwise win here. Images, recordings and files count through the records that name them. Bringing such a library in is not built.
5. **On the computer stay** the database with its copies, what waits for the folder, chats, keys, sign-ins, the base dictionary, indexes, and the settings of decision 5 of the user.

## Former places

One mechanism serves a move to another disk and the other computer after a move. A **former place** is a folder in which parts of this library can still lie. There are two: the place a move came from, and the place this computer used before its user chose the present one.

6. **It is an input.** Its notes and logs are read like those of the library and settled by the same rules. What lies there never counts as lying in the library: it is not "present", it gives no name to write to, and no proof for removing a note. So the present filling of gaps writes into the library every record and text that counts now and that the library has not, by content and not by marks, with the old ids, times and counts. It does not write what is hidden, held or superseded, and no images, recordings or files. So the database never stands in for an input that has not been read and accounted for (9).
7. **Whose it is.** A former place counts if its marker names this library. Without a marker, only files count that records of this library name, and lines and notes that name it. Anything else stays where it is, because its record can still come; it is never taken for waste. Read-aloud audio has no record, so without a marker it stays too; it can be made again. With the marker of another library the place is left alone.
8. **Files with content** (images, recordings, read-aloud audio, parts of dictionaries, material) are carried over one by one: nothing at the new place: copied under an ignored name, flushed, read back, compared, published without replacing; the same content there: nothing to do; other content: F3. What the store knows as removed by its rules (an expired recording, a dictionary deleted for good) is not carried. "Keep" counts more than an earlier removal here: when it is set now, a former recording with the right content goes only after it lies whole at its kept place. Published means whole under its name or not at all, also on a disk without hard links.
9. **A source goes** under F1, in a whole pass ([how often](library-folder-move.md#how-often-the-old-places-are-worked-through)). The program opens it for removal so that nobody else can write, replace or rename it (Windows: a handle that shares reading alone), reads it, compares, and removes it through this same handle. If somebody has it open for writing, or the system offers no such handle, it stays for a later pass. A file with content: its bytes lie at the new place. A note file: a text that covers it lies there, or a deletion that covers it. A log: each of its lines lies there, or one that wins over it, or the deletion that covers it, or the present rules of keeping have let it go (an old version of a style). What is held, newer, damaged or not understood keeps its file, and the page says so. Whether the drive has confirmed is asked for exactly the new files concerned; any other answer leaves the source where it is. The answer counts for the file that was compared: it is held open against writing, replacing and renaming (Windows) from before the first answer until the source is gone or it is decided that it stays. Where a line or text lies in several files of the library (a copy that a drive made of a conflict), one that is compared and confirmed is enough. A log without any line proves nothing and stays.
   - **Where Windows names no drive,** sources stay until the user orders it, because a program that syncs without telling Windows (or any on a Mac) can send the removal before the new file, and this computer can be lost in between. The page of the folder says "旧位置还有 N 个文件，内容都已在新位置核对过。" with "删除旧文件", and asks: "如果用别的软件同步这个文件夹，请先等它同步完成。" The order is for the files that stood in this number, in the state they had then, and for one pass: what comes or changes later is counted anew. Every other condition stands. "Not confirmed yet" by a drive that Windows names cannot be passed over in this way.
   - **Files of the other computer go too,** under the same conditions. This is an exception to rule 9 of the one folder ("a file of another database is never replaced or removed"), for former places alone: nobody writes there any more who knows of the move, and a text that the other computer still writes there comes as a file again and is read (10). What it rests on: a drive keeps an edit that it meets together with the removal of the older text (Accepted).
10. **A former place stays named** in `folder.json`, also when it is empty or gone, and every whole pass looks at it: what comes late is taken in. It costs one question to the disk. An image or a recording that still lies in a former place is not told as gone, and while a former place could not be read whole, none is. It is dropped only when the library itself comes to lie there. It is noted with the id of its library, and the place that is left is noted at every change, also at one to another library: who goes from A to B and comes back to A, perhaps at another place, finds the former places of A again.

## Libraries of older versions

11. A library of layout 1 (0.1.1 and before) is not read, not changed and not removed, and neither is the database that belongs to it. Nothing is converted. Where such a library lies, a folder is refused: "这里是旧版本 Lingo Craft 的资料库，这个版本不使用它。请选另一个文件夹，或先把里面的“Lingo Craft”文件夹移到别处。" The choice that an older version has noted (`folder.json`, format 1) counts as none, so the program asks for a folder as at its first start, and a new library begins. A folder that lies in such a library is refused in the same way. The databases of this version lie in a directory of their own (`userData/data/vaults/<id>/`, with their copies), and the program never looks into that of the older ones (`data/libraries/`), not even to ask what is in them. The files of a dictionary lie whole in the old library, and the original is the user's; either can be imported again.

(12 to 14 are out; the numbers stay free.)

## The move

15. **Before it:** the page shows the new place. Refused: the target holds a `Lingo Craft`, lies inside the library or in the program's folders, has no room, cannot be written. Everything is saved, every writer ends, the passes stop, as at today's change of the folder.
16. **`folder.json`** is the only record of a move: `{format: 2, root, library, move?: {id, from, to, way, step, place?}, former: [{root, library}, ...]}`. It is replaced whole. The program never guesses a place that is not named there.
17. **On the same disk** the folder is renamed. `move` is written before, `root` after it. A start that finds `move` looks at both places. The library lies at one of them, and that one is right. Lies it at both or at neither, nothing is written and nothing removed; at both, the page names the two places with the time of their last change, the user picks one, and the other becomes a former place. A rename inside a drive costs nothing and keeps files that are online only (measured).
18. **To another disk:** every file is read and copied to `Lingo Craft.<id>.partial` beside the target, flushed, read back and compared; the source is listed again, and what has changed or come is copied again; then `move` notes "publishing" with the number that the file system gives the copied folder, then the copy gets its name, then `root` is set. A start that finds "publishing" and at the target, under its name, the folder with this number uses it: a folder keeps its number when it is renamed, so this move has named it. A library there in any other state was made by somebody else, and it is as in 17. Otherwise the old place is right, and the copy goes on or, when the user gives up, goes: it is the program's own, and its source is whole. Then the old place is a former place (6 to 10); where Windows names no drive at the new place, the program asks before the move whether another program syncs it. "No" is the order of 9 for this former place, late files included, as long as the library stays where this move brought it; with "yes" the button of 9 stands there after the move. **Its read-aloud audio goes first, then its marker, then the rest,** so that no other computer takes a half-emptied folder for the library and fills it again.
    - **An import that was broken off** before the move, here or on the other computer: its row looks for its temporary files, and for the finished file at its place, in the library and then in the former places of this library; what it finds there and has the noted digest is taken as its source, and a temporary file without one waits for the user as in the library. It can be the only copy, and carrying over (8) knows nothing of a file without a record.
19. **Out of a cloud drive,** the program says before: other computers get nothing more; the copy in the drive goes and cannot be got back after some time; Dropbox will ask, and "Move out of Dropbox" is the right answer. If files are online only, Dropbox refuses the rename (measured): each file is read once, with progress and "Cancel", and it is tried again.
    - After the rename the page says: "Dropbox 会问是否移出。在那里选好以后，点“移出了”或“取消了”。" Until then the folder waits as if it were absent, because "Cancel" in Dropbox moves the folder back by itself (measured), and only the database and what waits on the computer hold what is new. The answer alone ends nothing: after "移出了" the library must lie at the new place alone, after "取消了" at the old one alone; until then the program waits on, because Dropbox needs seconds for it. Lies it at the old place alone before any answer, the program goes on there too and says "资料库还在 Dropbox 里。" Both places or neither: as in 17. The old place becomes a former place, so a later return is seen: if the library then lies at the old place alone, the program goes on there.
    - By copying, the old files are removed like any former place. If they come back, nothing is removed a second time without a word: "Dropbox 把旧的文件放回来了。" with "再删一次" and "先留着".
20. **What is said afterwards:** where the library is, and how many old files are still to be removed. The sign of the drive is asked anew. Nothing is said about the other computer: Windows calls a renamed file "in sync" at once (measured), which proves nothing of it.

## The other computer

21. Its place is empty or has no marker: it writes nothing and says "找不到资料库。请选择现在的位置。" with "选择". This button looks for this library: the same id is required, and another one is refused by name of that reason. To use another library instead stays possible, as today, by a button of its own below ("改用别的资料库"). The place before becomes its former place, so a recording that it had not sent is carried over. "Write notes and words back" stands apart below, for a library that is really lost, and says that it brings back no images, recordings and files.
22. A library moved out of the drive is out of its reach. It keeps its database and goes on waiting.

## Files

23. **The record of a file** is the present one (`asset`), with format 2: `relativePath` is `files/<kind>/<id>/<name>`, relative to the library; `<id>` is that of the file, or one drawn anew when something already lies there; `fingerprint` is the SHA-256 of the content; its item (`resource`) stays as it is, one for each file. Positions, excerpts and the sources in notes stay tied to the ids they have, and say the digest of the file they were made in: they open at their place only in a file with this digest. A position bears the id of the item, and means the file that was registered with this item, also when the item later gets more files. Several files in an item, groups, other names and deleting come with `material-items`, as records alone: no file moves for them.
    - `<name>` is the original name, in NFC, made safe for Windows and short enough for the path; the original name stands in the record. Two files with the same name or the same content are two files.
    - `files/videos/` is set aside; the program shows no videos yet.
24. **Import.** The user picks files, or a folder whose files are listed first. For each file the database notes the new id, the source and its size and time; the file is copied under an ignored name while its digest is taken, and once it is whole this copy is never removed, only brought to its place; the source must not have changed meanwhile; the copy is flushed; the digest is noted; the copy is read back, compared and published; then the record is saved and the note removed, in one act. After a stop the notes are gone through with the same ids: a file at its place with the noted digest gets its record, a whole copy under the ignored name is published, anything else is copied again from the source, if that is still the same file.
    - At the end: "已收进 N 个文件，都核对过。原来的文件没有动。" with the list, and those that were not taken with the reason. The program does not say that a folder can be deleted.
25. **A file that is not there** but has a record: "还没有到这台电脑". A file without a record is not touched, not shown as material and named on the page of the folder.

## Settings

26. **One record for each setting,** kind `setting`, id = key, data = `{value}`, a line in `settings/`. The latest change wins, as for other records. Keys: voice for each service and language, language of the read-aloud, kind of exercise; later fonts and display. New words a day has its record already (`review-settings`) and only gets its home there.
27. **A value that nobody has chosen** is not written; the program uses its default. What an older version had set is not taken over, the voices it kept on the computer included (`speech/store.ts`); its file stays as it is.
28. **Unknown keys and values stay** as they are. A voice or font that this computer does not have is replaced for use only; nothing is written.

### Interface of the settings (26 to 28)

Normal work: a setting that is lost is chosen again.

- **Record.** Kind `setting`, id = key (1 to 100 characters, letters, digits, `.`, `-`), data `{ value }` with any JSON value up to 4 KB, in the log of `settings/`, as `review-settings` today. A known key with a value that this version does not know, and an unknown key, are kept and written back as they are.
- **Keys.** `speech.voice.<service>.<language>` (the id of the voice), `reading.language` (`ja-JP`, `en-US`), `review.kind` (the kinds of `ReviewKind`).
- **Main process.** One module in front of the store: `read(key)`, `set(key, value)`, and a message when a value has changed, here or by the other computer. It takes the known keys alone and checks the value; to the window it gives a value only when this version knows it. `speech/store.ts` keeps the keys of the services; voices go through this module, and its `settings.json` is neither read nor changed any more. A voice that the service does not offer here is replaced by the default when it is used, and nothing is written.
- **Window.** `window.settings`: `all()`, `set(key, value)`, `onChanged`. The language of the read-aloud and the kind of exercise come from there; their keys in `localStorage` are neither read nor removed. The choice shows at once; when it cannot be saved the page says so, as the voices do today, and shows what is on record by then, a change that came meanwhile included. A change from the other computer shows without a new start, but does not change an exercise that is under way or a reading that is running.
- **No library open** (first choice, folder away at the first start): the defaults hold and nothing can be chosen, as for the words; with the library open and its folder away all goes on, as for every record.
- Nothing that nobody chose is written: opening a page, showing a default or replacing a voice writes no record.

Cases: each key chosen, read after a restart, on a second computer with the same folder, and after a move of the library; two computers that choose differently, the later one wins on both; an unknown key and an unknown value in the log, before and after a new choice beside them, in the same bytes of meaning; a value of the wrong type; a voice that this computer does not have; nothing written by opening every page; the old `settings.json` and the old keys of `localStorage` there: unread, unchanged; no library open; a save that fails; a change that comes while an exercise or a reading is under way; the log alone rebuilds the settings in an empty database.

## Packages

1. The library and former places: 1 to 11, 21, 22. 2. Files: 23 to 25 ([interface](library-folder-files.md)). 3. The move: 15 to 20. 4. Settings: 26 to 28 (normal). One release for all, after a rehearsal with two made-up computers of realistic size, and after the trial with the real Dropbox on two computers.

`restart-to-update` may go with it. Code that goes: the search of the folder above, `.lingo-craft/`, `导入的资料`, the copy of the database beside the folder.

## Critical cases

Each on real files. "Stop" means a kill at each step that the disk functions name, for each class of file it is done to (marker, log, note, file with content, source), not at its first occurrence alone.

- **Layout.** Every kind of record is written to its home and read back; a database built from the folder alone equals the old one. The look at the drive sees every file that the program writes: one unconfirmed file of each kind takes "confirmed" away. A line of another library, or of none, in each folder changes nothing, and its file stays byte for byte.
- **An older library.** A folder with a marker of layout 1, of ours and of another id: refused, and not one byte, time or name in it is changed; its database is not opened, also when its folder has no marker any more; a choice of format 1 asks for a folder. 0.1.1 writes nothing at layout 2.
- **Former places.** A file that comes after the last look, one that changes directly before its removal, one with other content at the new place, one that another program has open for writing, one that the drive wants to replace during the comparison, one that is locked, one without a record that comes later, one in a folder that seemed empty, one that the drive has not confirmed or about which it does not say. No drive named: nothing goes without the order, and everything with it that is accounted for. A record that has not come is never taken for one that was let go. The marker of another library. No marker.
- **Move.** Same disk and another one; stop at each step; full disk; a file that cannot be read; the target taken meanwhile. Moved back by another hand before and after the answer, also with a restart between, and with the wrong answer. The library at both places, and at neither. Old files that come back. Files that are online only.
- **The other computer.** Empty place, half-emptied place, a former place with one recording of its own that no one else has; another library chosen.
- **Import.** Stop at each step; the source changes; the same name twice; the same content twice; names with Japanese, in NFD, too long, ending in a dot, `CON`; a file put in the place of the copy before the record.
- **Settings.** An unknown key; a voice that is missing.
- **Nothing leaks.** No key, sign-in, chat or path of a computer in any file of the folder.

Faults the tests must catch: a former place counts as present; a folder removed with what is in it; a source removed without the comparison, or without the word of the drive or the order of the user; the line of another library taken in; the marker left until last when emptying; the folder written to before the answer and the place agree; an import that takes any file at its place for its own; an older library read, changed or removed.

## Accepted

- **Content without a record under a marker that somebody replaced by hand.** An image, a part of a dictionary or read-aloud audio names its content, not its library; the marker of a former place says whose it is (7). If somebody puts the marker of A in the place of B's, what B left there without a record is taken into A, the one exception to F4. Its bytes are not lost: they lie whole in A before their source goes, and the program never removes an image. B does not find them there by itself; a person has to put them back into its folder. The same holds where a cloud drive has joined two libraries that two computers began in one folder, and kept the marker of A. The program itself never puts one marker in the place of another.
- While the library is moved by the user's order, the drive holds no whole library for other computers for a time. Every text and file is whole at one of the two places, and a source goes only under F1. This is an exception to L6 for this act alone.
- A file with content that the other computer had not sent, and that its drive removes before the program runs there, is lost. That a drive does this to a file it never had is not known; it is tried with the real Dropbox before the release. If the trial does not show that such a file survives, no source of a file with content goes before the other computer has said, by a line of its own in the library, that a whole pass there could read every file of its former place and that each of them lies in the new one or is kept on that computer outside the folder of the drive.
- A folder of a former place that is empty here is removed (`rmdir`). What a drive does when the other computer has a file in it that it has not sent yet is tried with the real Dropbox before the release, for a file and for a line in a log. If such a file does not survive, empty folders stay.
- An edit that the other computer makes at the former place, offline, to a text whose old file this one removes meanwhile: Dropbox is said to keep the edit. It is tried with the real one before the release, as the case above, for an edited note and for a log with a new line, while the other computer's Dropbox is paused; for each that does not survive, the same answer follows. The database of the other computer has the edit in any case.
- Two changes of one setting on two computers that are offline are ordered by their clocks.
- What another library wrote into the folder stays there.

## Changes in the one folder

The id in the path, the one folder `records/`, and the material beside `Lingo Craft` go. L3 ("the user's own material is never changed") holds for originals; the copies in `files/` are the program's. L6 gets the one exception above, rule 9 of its interface the one in decision 9.
