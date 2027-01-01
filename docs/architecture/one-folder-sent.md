# The end of Windows, and what the cloud drive has confirmed (0136, package 4)

Risk **critical** for saving at the end of Windows, for the judgement "confirmed" and for the order at closing; normal for signs and texts. It carries out item 21 of [the one folder](one-folder.md) on [the closing of the program](one-folder-app.md) (decision 8). The need (the user, 2026-12-27): be warned when the program or the computer is closed while Dropbox has not finished.

## Dissection

**Core.**

- E1. What the user has typed, answered or recorded and what is not in the database yet is lost when Windows ends. So it is today: Windows asks the window, nothing answers, and the process ends within milliseconds, without `close` and without `before-quit` (shown on 2026-12-30 with the messages that Windows sends).
- E2. The program says that the drive has everything although it has not. The user relies on it, the computer is lost, and with it the only copy.

**Support.** Asking Windows for the state of a file; waiting at closing; the reason that Windows shows.

**Edges, with their simple answer.** The drive is paused, offline, closed, full or refuses a file: the files stay "not confirmed", the user can always leave. No cloud drive, another system, a question to Windows that fails or does not answer: no sign and no waiting. Windows forces the end: what was saved by then is saved.

From the state of the drive follows nothing about data (item 21): no mark, copy, version or recording goes because of it.

## Facts

Measured on 2026-12-30 with Dropbox on Windows 11, Electron 45.2.3.

- Each file has a mark "in sync" and a number of changed bytes that any program may read without opening its content. Windows itself takes the mark away when the file is written through a handle that may write anywhere. **Through a handle that may only append (Node's `a` and `a+`) it leaves the mark and only counts the changed bytes** (measured on 2026-12-31 on a folder of our own). With Dropbox there are also files with the mark and a lasting count of changed bytes. The count alone does not establish whether a file was sent. A new file, and one put in the place of another, has no mark at all until the drive takes it over.
- With Dropbox the mark came only after as many bytes had left the computer as the file has.
- The state of the drive as a whole said "idle" during an upload. It is not used.
- The state "available on this device" of the Explorer does not mean "sent". It is not used.
- A question costs about 0.25 ms for each file.
- A file that the drive has taken over, in a directory that it has not, is a **symbolic link** in the listing of Node and Electron (`Dirent`), but a plain file for `lstat`. The program left links out when it read the folder, so it would not have seen such a file: a record of the other computer, for example the one that protects a recording from its removal.
- Microsoft and Dropbox promise nothing about what the mark means at Dropbox. So the program says "Dropbox has confirmed", never that the other computer has it.

## Decisions

### Part a: the end of Windows

1. **It is a closing like any other.** When Windows asks (`query-session-end`) and the program has not finished, it holds the end, sets the reason and starts the closing of decision 8. A closing has one result that everybody who asks for it shares: the button of the window, the menu, Windows, also at the same time. One save, one question, one answer for all of them: with "keep editing" every request of that closing is over, and the next one saves anew. A change of the folder that has not begun to save is retired at once, because so far it has changed nothing that the program uses, and a drive that does not answer its look must hold up no closing. One that has begun to save is waited for, without a question of the closing, for at most 10 seconds: when it succeeds, it ends the program as it does today and the closing with it. When it fails or is not done in that time, the closing retires it (it can no longer choose a folder or start the program again, and its page gets "refused", so that it asks nothing). If its saving has failed, that is the failed save of this closing, which asks at once and does not save a second time: a refusal that no new try can change (decision 8, step 1) would not come again, and nobody would hear of it. Otherwise the closing saves itself. The closing alone owns the question, and a consent to discard belongs to the closing that asked for it. Until the question is answered the closing has not stopped: the pages take nothing, and no recording is sent to a service. A retired change does not begin to rename the record of the choice. Once that renaming is out, the change has already saved or was told to discard: then nothing goes back to editing, the page stays locked, the program ends on the held way (decision 8, step 4), and the next start reads what the record says. Nothing that comes late from a retired change gives the page back, stops the database or starts the program again. After a closing that succeeded the program ends by itself, so that Windows can go on.
2. **Nothing is thrown away without the user.** When something could not be saved, the question of today stands in the window, a minimised window is brought back for it, and the reason says that something is not saved. An end that Windows forces is no consent to discard.
3. **`critical`** among the reasons of Windows: it gives no time. The saving starts all the same, the end is not held, no question is asked for it and nothing waits for the drive. It never discards and consents to nothing. `critical` is a property of the request, not of the closing: when a closing is under way, it joins it without a second save, a question that stands open stays open and unanswered, and what the others get is unchanged. If the window stays after a closing that only `critical` asked for, a refusal for good that came in it is told by its page, like one that comes outside a closing. An ordinary request that joins before the closing has ended gets the question if the saving fails; one that comes later begins a new closing. The page takes input again only when the closing has stopped and the window stays.
4. **When the user calls the end of Windows off,** the closing of the program is not called off with it: one that succeeds ends the program. If saving fails, the window stays unless the user explicitly discards. The reason is taken away when the closing stops or ends.
5. **The reason** is set with `ShutdownBlockReasonCreate` from the thread of the window, in the language of the program: "Saving your edits" (正在保存你的编辑, 編集内容を保存しています), "Some work is not saved. Go back to Lingo Craft" (有内容还没有保存，请回到 Lingo Craft; 保存されていない内容があります。Lingo Craft に戻ってください), in part b also one for files that the drive has not confirmed. It is taken away when the closing stops or ends. If it cannot be set, the end is held without it.
   - **Windows asks this program before the others** (otherwise a restart of Windows ends the preview at once, with 0x40010004). The preview is a chain: the launcher starts `node.exe`, which starts the program, and a program that Node has started ends with it; the end of the launcher or of `node.exe` took the program with it. Windows goes from high levels to low ones ("The system shuts down processes from high dwLevel values to low", `SetProcessShutdownParameters`, 0x300 to 0x3FF "application reserved first", 0x280 for everyone who says nothing). So the main process takes the level 0x3FF, before it makes its window: the chain, and Dropbox that the user is waiting for, come after it, as long as they do not take that level themselves. If that cannot be set, the program starts and holds the end as before. Whether a program of a lower level goes on while a higher one holds the end is not promised by Microsoft; it is tried with a real restart in the trial. The program writes one line when Windows asks, with its reasons, to its own output, so that the log of the preview tells whether it was asked.

### Part b: what the drive has confirmed

6. **A look** goes through the files that are now in the program's part: `Lingo Craft/vault.json` and the finished files of the open library that the program recognizes by place and name. Left out are unfinished files (`.~….tmp`, the `.part` files of dictionaries) and files that are not the program's, so that a stray file gives no lasting warning. No list of written files is kept, so no writer and no crash can be missed; files of the other computer do no harm, because the drive that brought them has them.
   - A file counts as confirmed only when Windows says "in sync" and names no changed bytes. Without a mark it is not confirmed, however long: this is so when Dropbox is not running. So that the count goes back to nothing once the drive has the file, the program, at each append to a log, after the bytes are flushed and before it verifies them, tells Windows that the file is not in sync (`CfSetInSyncState`), if it is still the file that was appended to (its number in the file system, asked on the same handle) and has the mark and changed bytes, which is "not confirmed" already. This changes no byte, length or time, whatever the drive does to the file meanwhile (measured, also from a program that is not the drive: the mark goes, and the count is nothing when the drive sets the mark again). The append itself stays one of the system at the end of the file (`a+`). If telling Windows fails, the append still counts and the file stays "not confirmed". Only on Windows. A log that an earlier version appended to in a cloud folder can stay "not confirmed".
   - A file or folder that goes away during the look makes the look void, because what replaced it may stand at a place already passed. The look is begun again within its time; otherwise it is unknown. Any other failure, a list that is not complete, a folder in no cloud drive, a system without this question: the look is **unknown**.
   - It runs in a thread of its own, opens no content, changes nothing and causes no download. One that has not answered in 10 seconds is given up and counts as unknown; the program never waits for its thread to end.
7. **"Confirmed" comes only from a whole look that began after the last reported change.** A change in the program's part (told by Windows for the whole folder) takes "confirmed" away at once, in the window too: every state but "confirmed" goes to the page directly and waits for nothing, least of all for the database, which can be busy or fail. "Confirmed" goes there, by whatever message, only with a number of what waits for the folder (decision 9) that was asked for after this very confirmation; with an older number, or while the program closes and asks for none any more, the page is told "unknown"; one second of quiet later a new look begins. A look during which a change is reported is void as a whole, its number included. While files are unconfirmed only these are asked again, every 2 seconds; when none is left, a whole look decides. The watching begins before the first look, in a thread of its own, because a folder that does not answer would hold the window. The chosen folder is watched first, then the program's part in it: a change of the name of the part, from the first moment on, also before the watching has said that it has begun, loses it, because the watch may stand on another directory. The part must also be the same directory before and after it is set. A watch stays with its directory when another one takes the path, so **the watching says which directory it stands on, every look says which directory it has read, asked before it lists or asks anything and again after its last use of a path, and an answer counts only when all three are the same**: two different ones in a look make the look void, and a whole one follows; the same one twice that is not the watched one makes the watching lost at once. Both hold for the questions about unconfirmed files alone too. Nothing of a look is told before its second question for the directory has been answered; the answer of an earlier look can still stand meanwhile. So nothing is told that has not been compared, and the look, which can be given up, is the only one that asks. One that has not begun in 10 seconds is given up like a look, and no other begins while its thread has not ended. The sign tells the last finished look; Windows can report a change a little after it. If the watching fails, overflows or loses its place (a watched directory that is deleted is reported under its own whole path, more than a hundred thousand times a second until the watch ends: the first such report is the loss), the sign goes until the watching works again and a new whole look has succeeded. At rest nothing is asked.
   - **What is left at rest.** While both are watched, Windows refuses a new name for the chosen folder and for the folders above it, and a new name of the part is told (measured on 2026-12-31 on a local disk; other kinds of disk were not tried). Another directory can come to the path without any report when a drive letter or a junction is turned elsewhere, an act of the user; then the sign can stay until the next reported change. At closing the look reads what lies at the path then, and is unknown when that is not the watched directory.
   - **Accepted limit.** "Confirmed" tells what Windows said of the files that lay in the program's part at the look. If the drive itself withdraws a file of this computer, or puts an older state in its place, after the last pass has listed the folder, the look can still say "confirmed", and the gap stays until the next pass of this computer writes the text again from its database ([the whole design](one-folder.md): "A withdrawal after verification can leave a gap until repair"). Premise: only this computer writes its names, so an ordinary drive has nothing older to put there; every pass finds what is missing and refills it from the database (not an image or a recording whose only copy lay in the folder: their withdrawal is a loss at any time, and the whole design treats it); and the same fault a moment after the program has ended is beyond any look. It is reopened when the trial or later evidence shows a drive doing this without a fault or an act of the user.
8. **At closing** the order is: save (decision 8, step 1), the end of the services that can write into the folder (dictionaries), a last pass if something still waits for the folder ([decision 8 of the closing](one-folder-app.md)), then a whole look. When nothing waits, the latest pass is the last one: a pass through the whole folder at every closing would show a withdrawal of the last half minute only, a few seconds before the point from which none can be seen (decision 7, accepted limit), and where it needs more than its 5 seconds the warning would be lost. An import of a dictionary under way is waited for, not only the thread of the dictionaries: it begins no new file; when its present file was the last one it is registered, and its record goes out with the last pass; otherwise it goes on at the next start, as today. A closing that comes before the watching has begun waits for it. Only then can "confirmed" be the answer. When the last pass or a service did not end in its time (5 seconds each), or something still waits for the folder after the last pass, because a write failed for example, the answer is unknown. After that Lingo Craft on this computer writes into the folder no more, so the look reads the outcome of its last writing, also when Windows reports that writing only later. For what the drive (also with what the other computer wrote) or the user changes during or after the look, the limits of decision 7 hold.
   - Unknown or confirmed: the program ends and says nothing of the drive. So a last pass that could not read everything does not make the answer unknown: it would change nothing after "confirmed" and take the warning away after "unconfirmed".
   - Unconfirmed: the window shows how many files the drive has not confirmed, that everything is saved on this computer, and that the computer should stay on for the drive to finish; and "Close now". While the first look is running nothing of this is shown yet. It goes away and the program ends as soon as a whole look says "confirmed" or unknown. Once the closing has come to the look at the drive, "Close now", the button of the window and the menu skip the look or the waiting. Before that they join the closing, and a save that failed still needs the explicit discard. After a discard the notice does not say that everything is saved.
   - The same at the end of Windows, with the reason; not with `critical`.
   - A restart for another folder and a thread that is held (decision 8, step 4) do not wait.
9. **The sign** stands where the state of the folder stands: "Dropbox has confirmed all files" or "n files not yet confirmed by Dropbox". The name is the one the drive has given to Windows, otherwise "the cloud drive". Unknown: no sign. None either beside a folder that is not in order (its last pass failed or could not read everything, it is another one's, newer, damaged or not there, or what waits is not known), and "confirmed" only when nothing waits for the folder: the drive cannot know what is not there yet.
10. **Koffi 3.6.0** (MIT) calls these functions of Windows. Electron has none for them; a helper process cannot set the reason, because only the thread of the window may; an addon of our own would have to be built for each version. It is loaded only on Windows; if that fails, part a still holds and saves, and part b is unknown.

11. **A listing entry that is a link is asked again with `lstat`** wherever the program lists a folder that a drive can hold: the pass, the look, the recordings and their space, the user's own files. What `lstat` calls a file or a directory is one. A real link stays what it was: left out, and refused where the marker or the program's part is expected. If the entry has gone meanwhile, it counts as every other entry that goes away at that place; any other failure of `lstat` makes the listing unreadable, before anything is decided from it. The profile of the program, where images and recordings wait for the folder, is not meant to lie in a cloud folder.

**Not in this package:** progress in percent, telling a pause from an error, the Mac, a conclusion about the other computer.

**Changed in item 21 of the whole design:** the files that are now in the program's part, instead of those written since the state was last complete; "confirmed by the drive" instead of "sent to the cloud"; a file without a mark counts as not confirmed.

## Interface

- `src/main/windows-end.ts`: `createWindowsEnd({ window, close, reason, language? })`; `language` gives the language of the program for the reason. `close(forced: boolean)` starts or joins the closing. `reason` is `{ set(text): boolean; clear(): void }`; the real one is `windowsReason(window, load?)` in `src/main/windows-native.ts`, the only file that loads Koffi in the main thread; `load` stands in for Koffi in the test of a failed loading. `askedFirst(load?): boolean` in the same file sets the level of this process; false: it could not, and nothing is thrown. `startDesktop` calls it on Windows, once. `startDesktop({ endReason })` takes the place of the real one in tests. `startDesktop({ beforeFolderChoiceRename })`, for tests too, is waited for when the record of a chosen folder is written under its temporary name, before the change looks whether it was retired and renames.
- `quit(by: 'user' | 'windows' | 'forced')` in `bootstrap.ts` gives every caller the same promise. `forced` belongs to the caller: for it alone no question is asked and nothing is waited for. While the closing is at the drive, `user` and `forced` end the look or the waiting, `windows` does not.
- `FolderApp.complete()`: once `close()` has answered `closed`, whether the drive may be looked at (decision 8): everything that writes ended in its time, and nothing is known that still waits for the folder. It is no proof that every record lies there.
- Marks for tests: `data-drive-status`, `data-drive-waiting`, `data-drive-close-now`.

### Part b

`src/main/drive/look.ts`, no Electron, runs in the thread:

```ts
export type Answer = 'confirmed' | 'unconfirmed' | 'gone' | 'unknown'
export interface System {
  drive(root: string): { name: string | null } | null // null: in no cloud drive, or Windows does not say
  ask(file: string): Answer // absolute path; opens no content
}
export interface Finding {
  name: string | null
  files: string[] // unconfirmed, relative to the root, with "/"
  place: string // the directory of the program's part that was read: volume and number, the same before the first listing or question and after the last use of a path
}
// 'again': something went away or the part became another directory during the look; null: unknown
export function look(
  system: System,
  root: string,
  library: string,
  only?: readonly string[]
): Finding | 'again' | null
```

It lists the directories itself with `node:fs`, so that a test uses a real folder and a `System` of its own, whose `ask` can change the folder in the middle of the look.

`src/main/drive/windows.ts`: `windowsDrive(load?): System | null`, the only file of part b that loads Koffi; `load` stands in for Koffi in the test of a failed loading. Its `judge(inSync: boolean, modified: bigint): Answer` decides from what Windows says of a file with a mark. `markChanged(load?): (file: string, id: bigint) => Promise<void>` tells Windows after an append (decision 6); it never rejects, does nothing in no cloud drive and on other systems, and does not hold its thread. `createDiskFiles(step?, appended?)` in `folder/disk.ts` waits for `appended(file, id)` (`ino` of the handle that has appended) between the step `append-flushed` and the verification; the thread of the database gives it `markChanged()`.

`src/main/cloud-entry.ts`: `entryOf(directory, entry: Dirent): Promise<Dirent | Stats>` gives the entry itself, or what `lstat` says of a link; `entryOfSync` the same for the thread of the look.

`src/main/drive/index.ts`:

```ts
export interface Probe {
  look(
    root: string,
    library: string,
    only: readonly string[] | undefined,
    signal: AbortSignal
  ): Promise<Finding | 'again' | null>
}
// Begins to watch the program's part. began: from now on a change in the directory `place` is told as soon as Windows reports it; changed: something changed; lost: it could not begin, failed, overflowed or lost its place. Returns what ends it. May throw, which is "lost".
export type Watch = (root: string, told: Watching) => () => void
export interface Watching {
  began(place: string): void // the directory it stands on, as in Finding
  changed(): void
  lost(): void
}
export interface Drive {
  open(root: string, library: string): void
  status(): DriveStatus
  settle(): Promise<DriveStatus> // the whole look at closing; begun after the call
  stop(): void
}
export function createDrive(parts: {
  probe: Probe
  watch: Watch
  clock: Clock
  told(status: DriveStatus): void
}): Drive
export function createProbe(workerFile: string): Probe // the thread
// The real watching, called in the thread. It has begun when the call returns, on the directory `place`; it throws, or tells "lost", if it cannot begin.
export function watchFolder(
  root: string,
  told: Omit<Watching, 'began'>
): { place: string; end(): void }
export function placeOf(root: string): string // asks now; throws when the part is not there
// The thread of the watching. `ended` resolves when no thread that was ended is still there.
export function createWatch(workerFile: string): { watch: Watch; ended(): Promise<void> }
```

- `Clock` is that of `folder-app`. `told` is called when the status has changed, and only then.
- Ten seconds after a look has begun (its repetitions after 'again' or a reported change included) it is given up: `signal` is aborted, the status is unknown, what it answers later counts for nothing. `createProbe` then leaves its thread without waiting for its end and takes a new one for the next look.
- A look begins only after `began`; ten seconds without it count as `lost`. After `lost` the watching is begun again every 10 seconds; once it works again a new whole look begins at once, and until that has succeeded the status is unknown. After an unknown look at rest nothing is asked until the next change or the next `settle`.
- An answer about the unconfirmed files alone can lower their number, which is told; when none is left, only the whole look that follows at once tells something.
- A whole look at a folder in which the directory of the library is not there is unknown.
- `bootstrap.ts` opens the drive after the first pass that has read the folder, also when the program is closing by then. At the end of the program a thread of the watching that has not ended one second later is held like the others, and the program kills its own process.
- `settle` answers with the first result, and with "unknown" at once after `lost`. While the watching has not begun yet it waits for it. When that is "unconfirmed", the questions every 2 seconds go on and `told` gives what follows.

`DriveStatus` in `shared/contracts/folder.ts`: `{ state: 'unknown' } | { state: 'confirmed'; name: string | null } | { state: 'unconfirmed'; name: string | null; files: number }`. `FolderStatus.drive`. `FolderApi`: `onDrive(listener: (drive: DriveStatus) => void): () => void` (message `folder:drive`, sent at once for "unknown" and "unconfirmed"; "confirmed" comes with `folder:changed`, after the numbers of the database); `onDriveWaiting(listener: (waiting: { status: DriveStatus; saved: boolean } | null) => void): () => void` (message `folder:drive-waiting`; `saved` false after a discard) and `closeNow(): Promise<void>`.

`startDesktop({ drive: { probe, watch? } })` takes the place of the real ones in tests; `watch` left out is the real one. A folder in system temp is in no cloud drive, so all other desktop groups see "unknown".

The texts (`{drive}` is the name; without a name 网盘 / the cloud drive / クラウドドライブ):

|                          | 中文                                                                                                                          | English                                                                                                                                                                                | 日本語                                                                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| confirmed                | {drive} 已确认全部文件                                                                                                        | {drive} has confirmed all files                                                                                                                                                        | {drive} がすべてのファイルを確認しました                                                                                                                                                               |
| unconfirmed              | {drive} 还有 {n} 个文件未确认                                                                                                 | {n} files not yet confirmed by {drive} (1: "1 file")                                                                                                                                   | {drive} が未確認のファイル: {n} 件                                                                                                                                                                     |
| waiting, saved           | 所有内容都已保存在这台电脑上。请让电脑开着，好让 {drive} 继续同步。{drive} 确认全部文件后，或者无法再查看时，程序会自己关闭。 | Everything is saved on this computer. Keep it on so that {drive} can go on syncing. Lingo Craft closes by itself once {drive} has confirmed all files, or when it can no longer check. | すべてこのパソコンに保存されています。{drive} が同期を続けられるように、パソコンの電源を切らないでください。{drive} がすべてのファイルを確認するか、確認できなくなると、Lingo Craft は自動で閉じます。 |
| waiting, after a discard | 请让电脑开着，好让 {drive} 继续同步。{drive} 确认全部文件后，或者无法再查看时，程序会自己关闭。                               | Keep the computer on so that {drive} can go on syncing. Lingo Craft closes by itself once {drive} has confirmed all files, or when it can no longer check.                             | {drive} が同期を続けられるように、パソコンの電源を切らないでください。{drive} がすべてのファイルを確認するか、確認できなくなると、Lingo Craft は自動で閉じます。                                       |
| button                   | 立即关闭                                                                                                                      | Close now                                                                                                                                                                              | 今すぐ閉じる                                                                                                                                                                                           |
| reason for Windows       | {drive} 还没有确认全部文件                                                                                                    | {drive} has not confirmed all files yet                                                                                                                                                | {drive} がまだすべてのファイルを確認していません                                                                                                                                                       |

At the start of a sentence "the cloud drive" is written "The cloud drive".

## Tests

With the real window and the messages of Windows (`WM_QUERYENDSESSION`, `WM_ENDSESSION`), sent to it by the test; the drive is a fake probe except where a case says otherwise.

Part a:

1. E1: text typed directly before the question of Windows, an answer of a review and a recording: Windows is held, all three are there after a new start, the program has ended by itself.
2. E1: the question of Windows twice, during a click on the close button, during a change of the folder: one closing, one result; the same with a save that fails: one question, and "keep editing" ends all requests and leaves no second question in the page of the folder. A change of the folder whose saving meets a refusal for good (an answer of a review to a card that has changed): the closing asks, "keep editing" lets the next closing through. A recording that waits for its assessment while the question stands: nothing is sent; sent once after "keep editing", never after "discard". A change of the folder that hangs before its saving, and one that hangs while its choice is written or renamed; `critical` while a change hangs before its saving.
3. E1: a save that fails, and one that does not answer: Windows stays held, the question stands, the minimised window is back, the text is there; "keep editing" and then a new end of Windows; "discard".
4. `critical`: the saving starts, the answer to Windows is not "held", no question; an unsaved text that failed is not thrown away by the program. `critical` with a save that succeeds, during an ordinary saving, at the open question, and followed by a request to close, before and after the closing it began has ended.
5. The end is called off (`WM_ENDSESSION` with 0) while saving and at the question.
6. The reason: set before the answer to Windows, its text by phase and language, taken away at each end; a failure to set it, or to load Koffi, changes nothing else. With the real function: set and read back, gone after "keep editing" while the window lives, and set again by the next closing.

Part b:

7. E2: each answer of Windows (in sync; not in sync; no mark; gone; refused; no drive; hanging) gives the state of decision 6 ("in sync" with changed bytes is made by appending through a handle that may only append); the real function on a cloud folder of the test's own in a temporary place (registered, written, taken off again). The program's own append to a log that has the mark, through the real thread of the database too: the mark is gone, bytes, length and time are those of the append, and once the drive sets the mark again the log is confirmed. The log cut, lengthened or replaced by another file between the append and the telling: the telling changes no byte of either, and the mark of the other file stays. A file with the mark and no changed bytes keeps it. A telling that fails, or Koffi that does not load: the append counts.
8. E2: a file appears, is appended to, or is replaced before, during and directly after a look, in a directory that was already passed: once the change is reported, the look it falls into never gives "confirmed", only a later whole one can; at closing, when a whole look has read that the last writing of this computer is not confirmed and the user has not skipped it, the waiting is shown. A file that goes away during a look and comes back under a name already passed. The watching that overflows, fails and works again; the chosen folder deleted, and the part alone: one loss, and no flood of reports; one that does not begin, at the start and after a loss of one that had led to "confirmed": no look, nothing holds the window or the closing, and no second thread beside the one that hangs. The program's part exchanged for another directory while the watching is set, and exchanged and put back. The directory of a look, for a whole one and for the questions about unconfirmed files alone: another one at its end than at its beginning gives "again" and then a whole look; the same one twice that is not the watched one gives a loss, a new watching and a new whole look; never an answer about the drive, in any order of changes, exchange and answers. The part gone at the second question for the directory: "again". The sign "confirmed" goes from the window when a change or a loss is told while the database does not answer, or answers with an error. A second confirmation with the number asked for after the first one, and one that comes while the program closes and something new still waits: no "confirmed" in any message to the page. A question for the directory that hangs in the look is given up with the look. Of two unconfirmed files one is confirmed: the number goes down, and only the other one is asked again. Two looks whose answers come in the wrong order.
9. E2: a dictionary that is imported during the closing: its files and, once it is registered, its record lie in the folder before the look; a last pass that does not end in its time, and one whose write is refused at once.
10. Closing: confirmed, unknown, unconfirmed then confirmed; while the program saves, a second request to close joins the closing under way and skips nothing; during the look at the drive and the waiting, "Close now" skips them, also while a look hangs; the button of the window; the end of Windows during the waiting; a closing that comes during the first pass, and one that comes before the watching has begun, with a file that is not confirmed: the waiting is shown; what was typed is saved before the waiting is shown.
11. Every kind of finished file that the program recognizes is counted, one of each, also under an id in capital letters, which the program reads and writes on; an unfinished file, a stray file inside the library, a file of the user and one of another library are not.
12. A look changes no byte, time or attribute; nothing is asked at rest; the numbers of questions with 5,000 files.
13. Except for the [removal of former files](library-folder-interface.md), no state of the drive changes a mark, a waiting copy or a removal. Compare one run with "confirmed", one with "unknown", the same data afterwards.
14. Pages: the sign and the waiting in three languages, light and dark. No sign beside a folder that is not in order (each state of decision 9), and the sign again when it is.

15. With the real cloud folder of case 7, a file with the mark in a directory without one: the pass reads the marker, a record and a text there; a recording that a record there protects is not removed; the look asks it; the space of the recordings counts it and a protected recording is not deleted; a file of the user is listed. A real link at the same places is treated as before.

Faults for the fault check: the end of Windows not held; the closing started twice; `critical` takes the way of "discard"; "confirmed" from the look that was running when a file changed; a file without a mark counted as confirmed; the look before the last pass; the last pass before the end of an import; an answer from another directory than the watched one taken; Windows not told after an append; a link of the listing left out without `lstat`.

Only with the real system, in the trial (part c, with the user): signing out and shutting down with the reason on the screen of Windows, whether Windows goes on after the program has ended, calling it off, with a minimised and with a hidden window too; the real Dropbox paused, offline, closed, full; a replaced file on the other computer; whether Dropbox ever withdraws or replaces a file just put in the place of another one while the earlier version is still being sent; the packaged program with Koffi; how Dropbox marks a log that the program has appended to.

## Parts

a (delivered by itself), b, c: the trial across computers, with what the [roadmap](../roadmap.md#one-folder) names for package 4.
