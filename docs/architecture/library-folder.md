# The library folder, layout 2

Risk **critical**: it moves and rewrites data that may exist only once, and takes the user's material into the program's care. Designed on 2027-01-01 by Claude Opus 5.6, Codex Astra and Codex Sol; both confirmed it. It carries out [`change-the-folder`](../roadmap.md#change-the-folder) and prepares [`material-items`](../roadmap.md#material-items). The user's decisions stand there. It changes [the one folder](one-folder.md) in the places named at the end; everything else there holds.

## Dissection

**Core.** What exists only once: texts of notes, records of learning, images, recordings, and from now on files whose original the user has removed. It is lost

- C1. when a source goes before its copy is whole at a place the program will find again;
- C2. when a file that came late, from the other computer or after the last look, goes with a folder that was taken for empty or copied;
- C3. when what two libraries hold is mixed, so that one wins over the other without the user's wish;
- C4. when a position, an excerpt or an answer is tied to another file than the one it was made with.

**Support.** A person who opens the folder understands it. The other computer, which learns of a change later, or half. Settings that go along.

**Edges, with their simple answer.** No room, no right to write, a name that is taken, a path that is too long: refused before anything happens. A folder that is not there: the program waits and says so. An older version: it stops at the marker.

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

One mechanism serves the old layout, a move to another disk, and the other computer after a move. A **former place** is a folder in which parts of this library can still lie. There are three: the folder `<library>/` of layout 1 inside `Lingo Craft`, the place a move came from, and the place this computer used before its user chose the present one.

6. **It is an input.** Its notes and logs are read like those of the library and settled by the same rules. What lies there never counts as lying in the library: it is not "present", it gives no name to write to, and no proof for removing a note. So the present filling of gaps writes into the library every record and text that counts now and that the library has not, by content and not by marks, with the old ids, times and counts. It does not write what is hidden, held or superseded, and no images, recordings or files. So the database never stands in for an input that has not been read and accounted for (9).
7. **Whose it is.** The folder of layout 1 bears the id in its name; its lines need no `library`. Another former place counts if its marker names this library. Without a marker, only files count that records of this library name, and lines and notes that name it. Anything else stays where it is, because its record can still come; it is never taken for waste. Read-aloud audio has no record, so without a marker it stays too; it can be made again. With the marker of another library the place is left alone.
8. **Files with content** (images, recordings, read-aloud audio, parts of dictionaries, material) are carried over one by one: nothing at the new place: copied under an ignored name, flushed, read back, compared, published without replacing; the same content there: nothing to do; other content: F3. What the store knows as removed by its rules (an expired recording, a dictionary deleted for good) is not carried. "Keep" counts more than an earlier removal here: when it is set now, a former recording with the right content goes only after it lies whole at its kept place. Published means whole under its name or not at all, also on a disk without hard links.
9. **A source goes** under F1, in a whole pass. The program opens it for removal so that nobody else can write, replace or rename it (Windows: a handle that shares reading alone), reads it, compares, and removes it through this same handle. If somebody has it open for writing, or the system offers no such handle, it stays for a later pass. A file with content: its bytes lie at the new place. A note file: a text that covers it lies there, or a deletion that covers it. A log: each of its lines lies there, or one that wins over it, or the deletion that covers it, or the present rules of keeping have let it go (an old version of a style). What is held, newer, damaged or not understood keeps its file, and the page says so. Whether the drive has confirmed is asked for exactly the new files concerned; any other answer leaves the source where it is. The answer counts for the file that was compared: it is held open against writing, replacing and renaming (Windows) from before the first answer until the source is gone or it is decided that it stays. Where a line or text lies in several files of the library (a copy that a drive made of a conflict), one that is compared and confirmed is enough. A log without any line proves nothing and stays.
   - **Where Windows names no drive,** sources stay until the user orders it, because a program that syncs without telling Windows (or any on a Mac) can send the removal before the new file, and this computer can be lost in between. The page of the folder says "旧位置还有 N 个文件，内容都已在新位置核对过。" with "删除旧文件", and asks: "如果用别的软件同步这个文件夹，请先等它同步完成。" The order is for the files that stood in this number, in the state they had then, and for one pass: what comes or changes later is counted anew. Every other condition stands. "Not confirmed yet" by a drive that Windows names cannot be passed over in this way.
   - **Files of the other computer go too,** under the same conditions. This is an exception to rule 9 of the one folder ("a file of another database is never replaced or removed"), for former places alone: nobody writes there any more who knows layout 2, and a text that the other computer still writes there under the old name comes as a file again and is read (10). What it rests on: a drive keeps an edit that it meets together with the removal of the older text (Accepted).
10. **A former place stays named** in `folder.json`, also when it is empty or gone, and every whole pass looks at it: what comes late is taken in. It costs one question to the disk. An image or a recording that still lies in a former place is not told as gone, and while a former place could not be read whole, none is. It is dropped only when the library itself comes to lie there. It is noted with the id of its library, and the place that is left is noted at every change, also at one to another library: who goes from A to B and comes back to A, perhaps at another place, finds the former places of A again.

## From layout 1

11. A version with layout 2 does not write layout 1. It asks once: "资料库要换成新的结构。请先让另一台电脑上的 Dropbox 同步完成，并在那里关闭 Lingo Craft。" with "开始" and "以后再说". Until the user starts, the program writes nothing there and takes nothing in: it works with its database. What lies there can still be opened (images, recordings, dictionaries).
12. "开始" makes the marker one of layout 2 with the same id: the program opens it, reads and checks it through this handle, and changes the one digit of the layout through the same handle. So it is never half, and a marker that a drive puts in its place meanwhile is not hindered, is another file and stays untouched; what lies under the name is read again afterwards. A marker in which that digit does not stand exactly once is not changed. That is the whole conversion; the rest is the work of former places. So there is no state "half converted": every reader of layout 2 reads the old folder too, also one without a database, and the marker may reach the other computer before or after anything else. Both computers may start; the result is the same.
13. The other computer: the records and texts that count now are in its database and are filled in, also those it had written to the folder and its drive had not sent. Its images, recordings and logs in the old folder are inputs like every other (6 to 10).
14. Registered material: see decision 24.

## The move

15. **Before it:** the page shows the new place. Refused: the target holds a `Lingo Craft`, lies inside the library or in the program's folders, has no room, cannot be written. Everything is saved, every writer ends, the passes stop, as at today's change of the folder.
16. **`folder.json`** is the only record of a move: `{format: 2, root, library, move?: {id, from, to, way, step, place?}, former: [{root, library}, ...]}`. It is replaced whole. The program never guesses a place that is not named there.
17. **On the same disk** the folder is renamed. `move` is written before, `root` after it. A start that finds `move` looks at both places. The library lies at one of them, and that one is right. Lies it at both or at neither, nothing is written and nothing removed; at both, the page names the two places with the time of their last change, the user picks one, and the other becomes a former place. A rename inside a drive costs nothing and keeps files that are online only (measured).
18. **To another disk:** every file is read and copied to `Lingo Craft.<id>.partial` beside the target, flushed, read back and compared; the source is listed again, and what has changed or come is copied again; then `move` notes "publishing" with the number that the file system gives the copied folder, then the copy gets its name, then `root` is set. A start that finds "publishing" and at the target, under its name, the folder with this number uses it: a folder keeps its number when it is renamed, so this move has named it. A library there in any other state was made by somebody else, and it is as in 17. Otherwise the old place is right, and the copy goes on or, when the user gives up, goes: it is the program's own, and its source is whole. Then the old place is a former place (6 to 10); where Windows names no drive at the new place, the program asks before the move whether another program syncs it. "No" is the order of 9 for this former place, late files included, as long as the library stays where this move brought it; with "yes" the button of 9 stands there after the move. **Its read-aloud audio goes first, then its marker, then the rest,** so that no other computer takes a half-emptied folder for the library and fills it again.
19. **Out of a cloud drive,** the program says before: other computers get nothing more; the copy in the drive goes and cannot be got back after some time; Dropbox will ask, and "Move out of Dropbox" is the right answer. If files are online only, Dropbox refuses the rename (measured): each file is read once, with progress and "Cancel", and it is tried again.
    - After the rename the page says: "Dropbox 会问是否移出。在那里选好以后，点“移出了”或“取消了”。" Until then the folder waits as if it were absent, because "Cancel" in Dropbox moves the folder back by itself (measured), and only the database and what waits on the computer hold what is new. The answer alone ends nothing: after "移出了" the library must lie at the new place alone, after "取消了" at the old one alone; until then the program waits on, because Dropbox needs seconds for it. Lies it at the old place alone before any answer, the program goes on there too and says "资料库还在 Dropbox 里。" Both places or neither: as in 17. The old place becomes a former place, so a later return is seen: if the library then lies at the old place alone, the program goes on there.
    - By copying, the old files are removed like any former place. If they come back, nothing is removed a second time without a word: "Dropbox 把旧的文件放回来了。" with "再删一次" and "先留着".
20. **What is said afterwards:** where the library is, and how many old files are still to be removed. The sign of the drive is asked anew. Nothing is said about the other computer: Windows calls a renamed file "in sync" at once (measured), which proves nothing of it.

## The other computer

21. Its place is empty or has no marker: it writes nothing and says "找不到资料库。请选择现在的位置。" with "选择". This button looks for this library: the same id is required, and another one is refused by name of that reason. To use another library instead stays possible, as today, by a button of its own below ("改用别的资料库"). The place before becomes its former place, so a recording that it had not sent is carried over. "Write notes and words back" stands apart below, for a library that is really lost, and says that it brings back no images, recordings and files.
22. A library moved out of the drive is out of its reach. It keeps its database and goes on waiting.

## Files

23. **The record of a file** is the present one (`asset`), with format 2: `relativePath` is `files/<kind>/<id>/<name>`, relative to the library; `fingerprint` is the SHA-256 of the content; its item (`resource`) stays as it is, one for each file. Positions and excerpts stay tied to the ids they have: a position bears the id of the item, and means the file that was registered with this item, also when the item later gets more files. Several files in an item, groups, other names and deleting come with `material-items`, as records alone: no file moves for them.
    - `<name>` is the original name, in NFC, made safe for Windows and short enough for the path; the original name stands in the record. Two files with the same name or the same content are two files.
    - `files/videos/` is set aside; the program shows no videos yet.
24. **Import.** The user picks files, or a folder whose files are listed first. For each file the database notes the new id, the source and its size and time; the file is copied under an ignored name while its digest is taken; the source must not have changed meanwhile; the digest is noted; the copy is flushed, read back, compared and published; then the record is saved and the note removed, in one act. After a stop the notes are gone through with the same ids: a file at its place with the noted digest gets its record, anything else is copied again.
    - **Registered material of today** lies outside the folder, and the program looks at nothing outside. The page of the material says how many entries have no file in the library yet, with "收进资料库"; the user picks the folder in which they lie (the one of today is proposed). The file at the registered path with the registered size is the registered file, as it is today, and keeps its ids. One that lies elsewhere is proposed by equal name and size, if there is only one such, and taken with the user's yes. What else lies there can be taken as new.
    - On the other computer the same entry may have its file already: nothing is done. If its own file has another digest, the excerpts and the position made here belong to an edition that is not in the library. The entry is marked as such, with the number of excerpts, and the local file is offered as an entry of its own; nothing is tied anew by itself, and both originals stay where they are.
    - At the end: "已收进 N 个文件，都核对过。原来的文件没有动。" with the list, and those that were not taken with the reason. The program does not say that a folder can be deleted.
25. **A file that is not there** but has a record: "还没有到这台电脑". A file without a record is not touched, not shown as material and named on the page of the folder.

## Settings

26. **One record for each setting,** kind `setting`, id = key, data = `{value}`, a line in `settings/`. The latest change wins, as for other records. Keys: voice for each service and language, language of the read-aloud, kind of exercise; later fonts and display. New words a day has its record already (`review-settings`) and only gets its home there.
27. **The first values.** A computer brings its present values in once. They bear a fixed earliest time, so that every change a user makes wins over them, whenever it arrives; between two such values the present rule for equal times decides.
28. **Unknown keys and values stay** as they are. A voice or font that this computer does not have is replaced for use only; nothing is written.

## Packages

1. The library and former places: 1 to 14, 21, 22. 2. Files: 23 to 25. 3. The move: 15 to 20. 4. Settings: 26 to 28 (normal). One release for all, after a rehearsal with two made-up computers of realistic size, and after the trial with the real Dropbox on two computers.

`restart-to-update` may go with it. Code that goes: the search of the folder above, `.lingo-craft/`, `导入的资料`, the copy of the database beside the folder.

## Critical cases

Each on real files. "Stop" means a kill at each step that the disk functions name, for each class of file it is done to (marker, log, note, file with content, source), not at its first occurrence alone.

- **Layout.** Every kind of record is written to its home and read back; a database built from the folder alone equals the old one. The look at the drive sees every file that the program writes: one unconfirmed file of each kind takes "confirmed" away. A line of another library, or of none, in each folder changes nothing, and its file stays byte for byte.
- **From layout 1.** A realistic library; stop at each step; both computers at once; the marker first, last, alone; a reader without a database in the middle. The second computer with an answer that is marked as written but lies in no folder, a note edited on both, a kept recording that only it has, an image that waits. Lines that are superseded, deleted, held, newer, damaged. A log with one line that cannot be accounted for stays. An expired recording does not come back. A note deleted for good does not come back. 0.1.1 writes nothing at layout 2.
- **Former places.** A file that comes after the last look, one that changes directly before its removal, one with other content at the new place, one that another program has open for writing, one that the drive wants to replace during the comparison, one that is locked, one without a record that comes later, one in a folder that seemed empty, one that the drive has not confirmed or about which it does not say. No drive named: nothing goes without the order, and everything with it that is accounted for. A record that has not come is never taken for one that was let go. The marker of another library. No marker.
- **Move.** Same disk and another one; stop at each step; full disk; a file that cannot be read; the target taken meanwhile. Moved back by another hand before and after the answer, also with a restart between, and with the wrong answer. The library at both places, and at neither. Old files that come back. Files that are online only.
- **The other computer.** Empty place, half-emptied place, old folder with one recording of its own that no one else has; another library chosen.
- **Import.** Stop at each step; the source changes; the same name twice; the same content twice; names with Japanese, in NFD, too long, ending in a dot, `CON`; a file put in the place of the copy before the record. An old entry keeps its position and its excerpts; a file with the same name and another size is not taken for it.
- **Settings.** The first value of the second computer comes later than a change; two first values; an unknown key; a voice that is missing.
- **Nothing leaks.** No key, sign-in, chat or path of a computer in any file of the folder.

Faults the tests must catch: a former place counts as present; a folder removed with what is in it; a source removed without the comparison, or without the word of the drive or the order of the user; the line of another library taken in; the marker left until last when emptying; the folder written to before the answer and the place agree; an import that takes any file at its place for its own; a first value with the time of today.

## Accepted

- **A program that writes into the marker itself in the moment of the conversion,** without putting a new file there, between the reading and the change of one digit: the digit can land in another text. Drives and this program put a whole new file there. The marker holds the layout and the id alone, no text of the user; one that is no longer readable stops everything that writes or removes (it counts as arriving), and once it is taken away the page restores it from the database.
- **Content without a record under a marker that somebody replaced by hand.** An image, a part of a dictionary or read-aloud audio names its content, not its library; the marker of a former place says whose it is (7). If somebody puts the marker of A in the place of B's, what B left there without a record is taken into A, the one exception to F4. Its bytes are not lost: they lie whole in A before their source goes, and the program never removes an image. B does not find them there by itself; a person has to put them back into its folder. The same holds where a cloud drive has joined two libraries that two computers began in one folder, and kept the marker of A. The program itself never puts one marker in the place of another.
- While the library is moved by the user's order, the drive holds no whole library for other computers for a time. Every text and file is whole at one of the two places, and a source goes only under F1. This is an exception to L6 for this act alone; layout 1 is left under F1 and needs none.
- What a computer that has not got the new marker yet still writes in layout 1 is taken in when it comes.
- A file with content that the other computer had not sent, and that its drive removes before the program runs there, is lost. That a drive does this to a file it never had is not known; it is tried with the real Dropbox before the release. If the trial does not show that such a file survives, no source of a file with content goes before the other computer has said, by a line of its own in the new layout, that a whole pass there could read every file of its old folder and that each of them lies in the new one or is kept on that computer outside the folder of the drive.
- A folder of a former place that is empty here is removed (`rmdir`). What a drive does when the other computer has a file in it that it has not sent yet is tried with the real Dropbox before the release, for a file and for a line in a log. If such a file does not survive, empty folders stay.
- An edit that the other computer makes in layout 1, offline, to a text whose old file this one removes meanwhile: Dropbox is said to keep the edit. It is tried with the real one before the release, as the case above, for an edited note and for a log with a new line, while the other computer's Dropbox is paused; for each that does not survive, the same answer follows. Until the other computer runs the new program its database has the edit in any case.
- Two changes of one setting on two computers that are offline are ordered by their clocks.
- What another library wrote into the folder stays there.

## Changes in the one folder

The id in the path, the one folder `records/`, and the material beside `Lingo Craft` go. L3 ("the user's own material is never changed") holds for originals; the copies in `files/` are the program's. L6 gets the one exception above, rule 9 of its interface the one in decision 9.
