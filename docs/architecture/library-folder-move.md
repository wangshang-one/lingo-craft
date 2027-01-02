# The library folder, package 3: the move, interface and rules

For decisions 15 to 20 of [the design](library-folder.md), which prevails where this page does not name a change of it. What the interfaces of [package 1](library-folder-interface.md) and [package 2](library-folder-files.md) say of former places, passes, the drive and imports goes on to hold. Critical: a source that goes can be the only copy (C1, C2).

## One place where a move happens

The page only notes the move: it saves, ends every writer as at a change of the folder today, writes `folder.json` and starts the program anew. Has a writer not ended in its time, no move is noted: the program starts anew at `from`, and `move` answers "failed". **The move itself runs at the start, before the database is opened,** and the same code goes on after a stop. As long as nothing has its new name at `to`, each start asks first, as the offer did, whether `to` lies in the program or in an older library. Then the move is given up without a look into `to`: the program opens at `from`, and a partial copy that is noted becomes a former place, which is not read or emptied while it lies there. When this cannot be asked because `to` cannot be read, the move waits as for any place that cannot be read ("neither" below); a `to` that is not there any more is no such place, and the move goes on and ends as below. So there is no second way for "interrupted", nobody in the program writes meanwhile, and the other computer alone can still change a source.

While it runs the program shows a page with the progress and, as long as nothing has its new name, "Cancel". The program opens when the move has ended or was given up.

**Changes of the design, for the discussants:**

- Decision 19 let the program go on without the folder until Dropbox has been answered. Now it waits on the page of the move, because the question of Dropbox stands beside it and is a matter of seconds. "Open the program without the folder" is there when it takes longer: the database of this library opens and nothing is written into any folder in this run of the program; the next start goes on with the move.
- Decision 19, files that come back: decided for each file, by what this computer has removed (below), not for the place as a whole.
- Decisions 16 to 18: the record holds more (below); the folder is renamed once for each order, so at `from` alone after a rename the move is given up; and what stays of a partial copy that is not published becomes a former place (18).

Claude Opus 5.6 wrote this page; Codex Astra and Codex Sol confirmed it, these changes included, on 2027-01-02.

## The record

```ts
// folder.json, format 2, beside root, library and former
interface Move {
  readonly id: string // drawn for this move
  readonly from: string // the roots, as in `root`: the library is <root>/Lingo Craft
  readonly to: string
  readonly way: 'rename' | 'copy'
  readonly step: 'begun' | 'tried' | 'publishing' | 'ended'
  readonly ended?: {
    readonly at: 'from' | 'to'
    readonly why: string
    readonly file?: string
    readonly place?: string
  } // ended without publishing: which library counts, and why; `place`: the numbers of the folder that the user picked, at `from` or `to`
  readonly source: string // the numbers of drive and folder of the library at `from`, taken when the move was noted
  readonly place?: string // copy: those of the partial copy, noted as soon as it is made
  readonly leaves: string | null // the name of the drive that the library leaves, '' without a name
  readonly release: boolean // the order of decision 18: no other program syncs the new place
}
interface FormerRoot {
  root: string
  library: string
  moved?: string // left by a move of this computer: its marker may go; after a rename the numbers of the folder that was renamed, after a copy 'copy'
  release?: true // the order of 9 stands for this place, late files included
  partial?: { folder: string; place: string } // not `Lingo Craft` at `root` but a partial copy that stayed: its name and its numbers
}
```

`root` is `from` until the move has ended. Each step is written whole (`publish`) before what it announces. A `move` that is not valid in every part, or whose `from` is not `root`, is no move and changes nothing: the program opens at `root`. When the root changes again, `release` goes from every former place and `moved` stays, its numbers replaced by 'copy', so that a place whose marker still lies there can be finished later under the conditions of 9. Both survive every reading and writing of the record.

**A place is the library** only when its marker has layout 2 and names this library (`inspectVault`: `ours`), looked at again directly before each step that relies on it. **It is the folder of this move** when its numbers are also those of `source` (after a rename) or `place` (after a copy). The program goes on by itself only with the folder of this move. A place that cannot be read is pending, never empty, and so is one whose marker is still on its way (`arriving`).

## Before it

```ts
// src/shared/contracts/folder.ts
type MoveOffer =
  | {
      readonly kind: 'move'
      readonly path: string // the root that was picked
      readonly way: 'rename' | 'copy'
      readonly files: number
      readonly bytes: number
      readonly leaves: string | null // the name of the drive that the library leaves, '' without a name
      readonly enters: string | null
      readonly online: number // files that the drive has to fetch first
    }
  | { readonly kind: 'refused'; readonly path: string; readonly state: 'same' | 'taken' | 'inside' | 'program' | 'older' | 'no-room' | 'read-only' | 'unreadable' | 'not-here' }
FolderApi.lookMove(): Promise<MoveOffer | null>
FolderApi.move(offer: MoveOffer, synced: boolean): Promise<'done' | 'not-saved' | 'refused' | 'failed'>
```

- Only for the open library in the state `ours` (else `not-here`). The pick is a folder; `Lingo Craft` is added to it. `older` and `program` are asked first, before anything is made there, as at a choice. `taken`: something is called `Lingo Craft` there, whatever it is. `inside`: the target lies in the library, judged by where both really are. `read-only`: a folder of its own, made and removed there, fails. `no-room`: for a copy the free space is less than the bytes.
- There is no way to go on with an edit that could not be saved: a move can wait.
- `rename` when the target lies on the same volume as the library (`dev` of both), else `copy`. A rename that the system refuses as another volume does not become a copy by itself; the move ends with its reason.
- `move` looks again first and refuses what does not hold any more.
- **It leaves a drive** when Windows names one for the library and for the target none or one with another root (`System.drive` gives the number of the root beside the name, because two accounts of one drive have the same name).
- **Sentences before it:** where the library will lie, how many files and how much, that the program starts anew. With `leaves`: other computers get nothing more, and the copy in the drive goes and cannot be got back after some time; for a rename also that the drive will ask and what to answer. For a copy to a place without a drive: "这个位置会被别的软件同步吗？" with no answer chosen beforehand; `synced` is the answer. "No" is the order of 9 for this former place.

## On the same disk

**It is renamed once for each order of the user.** With `begun` and the folder of this move at `from` alone: `tried` is noted, then it is renamed without replacing. After that no start renames again, because a drive may have put it back.

With `tried`, at once and at each later start:

| The library lies                                                                                                         | What happens                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| at `to` alone, the folder of this move                                                                                   | without `leaves`: the end; with `leaves`: the answer                                                                                                                                                                                       |
| at `from` alone, the folder of this move (one of another library at `to` is not touched)                                 | the move is given up: the program opens there and says so, with "Try again", which is a new order                                                                                                                                          |
| at both                                                                                                                  | nothing is written or removed; the page names both with the time of their last change, and the user picks one. Picked `to`: the end, without `moved`. Picked `from`: the move is given up, and `to` becomes a former place without `moved` |
| anything else: at neither, a place that cannot be read, another folder at `from` or `to` with the marker of this library | nothing; "Look again", and "Open the program without the folder"; such a folder can be picked as with "both", because a drive can have made it anew                                                                                        |

**A rename that is refused** (`moveNew` gives the number of the error) because files are online only, which is asked of the files and not guessed from the error: each file of the library whose content is not here is read once, with progress, and it is tried once more in the same run; `tried` stays, so no later start tries by itself. Any other refusal ends the move with its reason.

**The answer.** "Dropbox 会问是否移出。在那里选好以后，点“移出了”或“取消了”。" with the name of the drive. The places are looked at every second. "移出了" holds when the library lies at `to` alone, "取消了" when it lies at `from` alone; until then the page says that it waits for the drive. At `from` alone before any answer: the move is given up as by "取消了", and the program says "资料库还在 Dropbox 里。" Everything else as in the table.

## To another disk

The copy is made in `<to>/Lingo Craft.<id>.partial`, a folder that the move makes itself; one of this name that is not noted in `place` is taken only when it is empty. The source is read only while it is the folder of this move.

1. **Copied.** The marker first, then every file of the library, by listing, without following links, but temporary files of the program (names that begin with `.~`): read, written under a name beginning with `.~`, flushed, read back, compared, then named. So each file under its own name in the partial copy is whole. One that lies there already counts when its bytes equal the source now.
2. **Listed again.** What has come, or has another version (`fileVersion`) than when it was read, is copied again. This is done until a listing finds nothing new, five times at most; then the move ends with "changes all the time". What has gone at the source stays in the copy, and so does a file that somebody else has put there, because after a new start the two cannot be told apart: the rules of the library take them as what they are (7), and a file that nobody knows stays where it is.

   **A file that lies in the partial copy already is replaced in one case,** in 1 and 2 and after a new start alike: it is a log (`.jsonl`), and the source begins with every byte of it. The copy is held in exactly this version from the comparison until it is replaced. With any other difference, or where it cannot be held, the copy can be all that is left of an earlier content: both stay, the move ends and names them. Files of notes, images, dictionaries, recordings and material never change under their name, so this does not happen in ordinary work.

3. **Publishing** is noted after the partial copy was looked through once more: its number, its marker, and every file of the source whole in it. Then it gets its name without replacing, then the end.

A start that finds `publishing`: the folder of this move under its name at `to` goes on to the end. Is the partial copy still there, it goes on with 2. A partial copy that is noted in `place` and not found, at `begun` or `publishing`, is pending: a drive can hide it for a while, and it can hold the only copy of something. The page says so, with "Look again", "Open the program without the folder" and "Cancel"; nothing is copied meanwhile. Lies a library of this marker at `to` that is not the folder of this move as well, "both" is asked and not this, because the user can decide it. A library at `to` that is not the folder of this move: as "both" in the table above. With `begun` it goes on with 1.

**Given up** ("Cancel", no room, a file that cannot be read or has other content than before, which is named): the program opens at `from`. `ended` is noted first, so a start after a stop goes on with giving up and never copies or publishes again. When the user picked a place, its numbers and its marker are looked at again directly before the record of the end: another folder there, and the user is asked again; one that cannot be read, and the program waits. From the partial copy only those files are removed whose equal lies at `from` at this moment, held while it is done, then the folders that are empty; the marker goes last, and only when nothing else is left. That is done at once where nothing else syncs the partial copy: Windows names no drive at `to`, and the user said so. Otherwise the copy in the drive can be the only one outside this computer, because the file at `from` may not have been sent yet: then the move removes nothing, and all of it stays as below. The same is done when the user picked another library ("both"). A partial copy that is not found then is noted as a former place like one that stays.

**What stays of a partial copy is a former place.** It can hold the only copy of a file, because the drive can have taken the source away meanwhile. So the one write that takes `move` away adds it to `former`, with `partial` and `moved: 'copy'`. The next complete passes do the rest, as with every former place (6 to 9): what the library has not is carried over, a file goes when the library holds the same and the drive has confirmed it or the user has given the order, and what nobody knows stays and is counted. It gets no `release`: the user's answer was about another place.

A former place is the folder it names, `Lingo Craft` or the partial copy, in everything: in reading and writing the record, as one of several under the same `root` (the library itself can lie beside it), in listing, in the look at its marker, in what was removed there, in emptying. A partial copy whose numbers are not those of `place` is never read or emptied; only where they are, decision 7 says what its own marker, a missing or a different one means. Both are looked at before each reading and each removal. It is never offered, opened or looked for as a library. A new move draws a new name.

## The end

One write of `folder.json`: `root` is `to`, `move` is gone, and `from` is a former place with `moved`, for a copy with `release` when the user said that no other program syncs. Then the program opens as always, asks the drive anew and says where the library is and how many old files are still to be removed.

**Dropbox can put the library back after "移出了".** So each start looks first, before the database opens: lies no library at `root`, can both places be read, and is the folder at the former place whose numbers stand in `moved` the library, then it is the library again: `root` is this place, in one write, and the program says "资料库又在 Dropbox 里了。" If one cannot be read it waits as always when the library is away. While the program runs, "选择" (21) leads there. After a copy nothing of this kind is needed: the library at `root` is another folder.

**Emptying the place that was left** is the work of package 1 (9): as often as [the next section](#how-often-the-old-places-are-worked-through) says, so nobody has to ask for it. Its listings are made only when something of their stage can go. Added for a place with `moved`:

- In this order, each beginning with a whole listing of the place that failed nowhere: first the read-aloud audio, then the marker, then the rest. The marker goes when this listing shows no read-aloud audio of ours (one that is damaged does not hold it up), the marker of the library is whole and equal in library and layout, and confirmed by the drive or released. A place where only the marker is left is not finished, and at the end the empty folders go, `Lingo Craft` itself included, each only when it is empty. Read-aloud audio that comes after the marker has gone stays and is named (7).
- `release` is the order for this place alone, whenever it is worked through; the button goes on to order one pass for all.
- **Nothing is removed twice without a word.** Before a file goes, the database notes its place (`former_removed`: folder and path; local, emptied for a root that becomes the library again). If a file lies there again under a noted path, neither the drive's word nor `release` lets it go; it counts as waiting, and the page says "旧的位置有 {n} 个文件要你确认才删，可能是 Dropbox 放回来的。" with "再删一次" (an order as that of the button: where Windows names a drive, its word is needed as well) and "先留着". A stop between the note and the removal leads to the same question. It is read and carried over like anything else, so a line that the other computer has added to an old log comes in.

### How often the old places are worked through

(2027-01-02. The rehearsal with 8,160 files, 2 GB: as long as one file waited at the old place, every pass settled all records anew and looked at every old file again, 55 to 72 seconds every 30 seconds and after each save, where a pass takes 2 seconds without an old place. That can last for months where the user has to give an order.)

**Dissection.** Core, as before: nothing goes but a file whose content the library holds, on the drive's word or an order for exactly this version, looked at again at the moment it goes; an order covers what was counted and shown, and nothing else. To wait longer loses nothing. Support: what comes late to the old place is noticed soon. Edge: whatever cannot be read or has changed stays and is looked at the next time.

To work an old place through is everything that `carry.finish` does: bringing files over, emptying, folders, rows of imports that are done.

1. **When.** At the first complete pass after the library was opened; at an order; otherwise after a pause that begins when the last pass that worked through has ended: ten times as long as this whole pass took, for a file that has come since as well (its lines are read in every pass; the file itself comes over, or is named, when it is due). Time is the one that runs evenly (`performance.now`), not that of the calendar. An attempt that failed or broke off paces the next one in the same way.
2. **A pass between** lists the old places and reads and settles their lines as always. It takes the short way when nothing else has changed, and otherwise the ordinary one without the working through.
3. **What an order covers** is what the last working through found waiting, less each file that a listing since then did not show, or showed in another version (`fileVersion`): such a file is forgotten until the next working through, also when it comes back. When a pass could not list an old place whole, all of it is forgotten. `waiting` and `returned` are always counted from what is left of it, `left` from the listing. So the page never shows a smaller number than an order would remove.
4. **For each file** everything is looked at as in 9 and F1, no less than before. The pause alone makes the load small: about a tenth of the time, besides the start, an order and the ordinary passes. New: directly before the drive is told of a log (`files.appended`) the library and the old place are looked at once more, with it that the program is active and the log is still the one compared.
5. **Accepted:** the first working through after each start reads the old files and their copies whole (2 GB: one to two minutes in the background). What the drive has confirmed is asked about again at the first complete pass after the pause, so it goes later than today. Both end with the old place.

`Options` of `createFolder`, and the `seams` of `startDatabase`, get `elapsed?: () => number`, milliseconds that only rise, `performance.now` when it is left out. An entry of `FolderFiles.list` gets `version: string`, the `fileVersion` of a file from the question that the listing asks anyway, empty for a folder and for what cannot be read.

**Cases.** Files wait and nothing is new: the next passes compare nothing, ask the drive nothing and settle nothing, and the numbers stay. A save between: written, nothing worked through. The pause over: what the drive has confirmed meanwhile goes. A cheap working through in a pass whose settling is expensive: the pause follows the whole pass. A new file, and one with another content, at the old place: brought over, or named, when the pause is over. An order in the pause removes what was counted; not a file that came, changed, or went and came back since; an order as the first act after a start removes nothing that was not counted before. A file put back (`returned`) in the pause. An old place that could not be listed between: nothing is covered, then counted again. The library or the old place exchanged for another one, or the program stopped, between the comparison and what is done for a file: nothing is brought over, told to the drive or removed. The copy in the library changed in a pass between: the order leaves its source, which is counted anew. Failures one after another keep the pause. Two old places. The calendar set back or forward changes nothing.
Faults: no pause after a failed attempt; the pause from `carry.finish` alone; the tokens kept for a file that went and came back; the tokens kept after a listing that failed; the numbers shown from the last time; the look before `files.appended` or before the removal left out; an order waits for the pause; the short way never taken while files wait.

## Imports that were broken off at a former place

`createImports` gets `former: () => Promise<readonly string[]>`, the places that are ours by their marker or have none. `resume` and `unfinished` look for the files of a row, temporary and finished, in the library first and then there. This holds after any move and after a choice of the place (21), on each computer for its own rows.

- A finished or whole temporary file there with the noted digest is the **source** of a new copy into the library (steps 2 to 5 of the import, with the same ids).
- One without a digest, or only a beginning, waits for the user: `unfinished` names it, and `keep` takes it in from there.
- The import removes nothing at a former place. Where a file of the row lies at one, or one could not be looked at, the row stays after the record, with `done`: the asset that came of it, also of a `keep`. A `done` row is never taken up again; it goes when none of its files is left at a former place, and only after a pass that could list every former place: one that is not found proves nothing.
- **These files go as sources go** (F1, 9), by the emptying: a temporary file only when a `done` row of this computer names it and its bytes are those of the recorded file of that asset, or the beginning of them. That another entry has the same content proves nothing. Any other, those of the other computer's rows included, stays and is counted as left; the other computer does the same with its own.

## Interface

```ts
// src/main/folder/move.ts: no Electron, no database
type MoveEnd =
  | { readonly kind: 'moved'; readonly rest?: string } // rest: the name of the partial copy that stays
  | { readonly kind: 'kept'; readonly why: 'cancelled' | 'back' | 'no-room' | 'unreadable' | 'busy' | 'changing' | 'failed'; readonly file?: string; readonly rest?: string } // the library is at `from`
  | { readonly kind: 'ask'; readonly what: 'both' | 'neither' | 'answer'; readonly places: readonly { root: string; changed: string | null }[] }
// the system, beside what it gives today
System.drive(root: string): { readonly name: string; readonly place: string } | null // place: the number of the drive's root
System.online(file: string): boolean // its content is not on this computer
moveNew(source: string, target: string): number // 0, or the number of the error of Windows; without replacing

type MoveStep = 'tried' | 'renamed' | 'made' | 'copied' | 'listed' | 'publishing' | 'named' // after each; `copied` after each file. The write that ends the move is the program's
advanceMove(move: Move, library: string, deps: {
  files: FolderFiles
  note(move: Move): Promise<void> // folder.json, whole
  progress(done: number, of: number): void
  cancelled(): boolean
  answer?: 'out' | 'back' | { root: string } // of the user to `ask`
  drive: System | null
  step?(at: MoveStep): Promise<void>
}): Promise<MoveEnd>

// FolderStatus
move?: { readonly to: string; readonly way: 'rename' | 'copy'; readonly done: number; readonly of: number; readonly ask?: { what: 'both' | 'neither' | 'answer'; places: ...; drive: string | null } }
moved?: MoveEnd // in the run of the program whose start ended it
FolderApi.moveAnswer(answer: 'out' | 'back' | 'again' | 'without' | 'cancel' | { root: string }): Promise<void>
```

While `move` stands in the status there is no database: every service answers as without a library. After `without` the database is open, `mayWrite` gives null and no pass runs until the next start.

## The page

Normal work: it gives the functions above to the user and decides nothing about files. Words in the three languages; here the Chinese ones.

**In the settings, "文件夹".** For an open library in the state `ours` the first button is "移到别处" (`lookMove`); "改用别的资料库", the choice of today, and "重新读取全部内容" stand beside it, less strong. In every other state and at the first choice all stays as it is. Who picks an empty folder with "改用别的资料库" while a library is open gets the sentence "要把现在的资料带过去，请用“移到别处”。" and no more the way of copying by hand ("使用已有数据" goes there; at the first choice it stays).

**Before it,** one dialog with what the offer says:

- "把资料库移到这里？", the path with `Lingo Craft`, "共 {files} 个文件，{size}。程序会重新启动。中途关掉也没关系，下次打开会接着移动。"
- a copy: "文件会先复制过去并逐个核对，之后才清理旧位置。" Files that are online only: "其中 {n} 个文件还不在这台电脑上，会先下载。" (not for a rename that leaves no drive: it reads none)
- `leaves`: "资料库会离开 {drive}：别的电脑不再收到新内容，{drive} 里的那一份会被删除，过一段时间就找不回来了。", for a rename also "{drive} 会问是否移出，请选移出。"
- a copy without `enters`: "这个位置会被别的软件同步吗？" with "会" (旧文件等你确认后再删) and "不会" (核对后自动删除旧文件), nothing chosen; "移动" can be pressed when it is answered. In every other case `synced` is true, which gives no order.
- A refusal says its reason in a sentence, and what could not be saved: "有内容没能保存，所以没有移动。" Nothing offers to lose an edit. When a writer does not end, the program starts anew where it was; the window is gone by then and says nothing.

**While it runs** (`status.move`) the window shows this page alone, whatever else the program has: no other service answers yet, so nothing else is mounted; the window is opened with an address that says so (`?move`), before the first status. A move can be over before this page has loaded; the next page waits for it, because Electron lets both loads of a window fail when the second breaks off the first. The place, "已复制并核对 {done} / {of} 个文件" (for a rename "已下载 {done} / {of} 个文件", without a number "正在准备…"), "取消移动", which says "正在取消…" once it was pressed. An answer that could not be given is said ("操作失败，请重试。"). It stays until the window is loaded anew with the program. **Closing the window ends the program,** and no window comes by itself; the move goes on at the next start like after any stop.

- `answer`: the sentence of decision 19 with "移出了" and "取消了". After one was pressed: "正在等 {drive} 完成。", and both stay, because an answer can have been wrong. An answer to either question below takes the question away until the next look has ended, and each answer counts for its own question alone, so that none is given for a state that is over.
- `both`: "两个位置都有这个资料库。请选要用的那一个，另一个位置里的内容会并进来。", each with its path and "最后改动 {time}" (not known: left out) and "用这个". None stands out. When the place that was picked has changed by then, one can be left: "资料库现在只在这个位置。请点“用这个”。"; with none left the next question stands there.
- `neither`: "找不到资料库，或者有一个位置读不到。请接好硬盘，或等同步软件准备好，再看一次。" with "再看一次" first, then "不打开文件夹，先进入程序" (这次不更新文件夹，新内容先存在这台电脑上), and for a copy "取消移动", which stays there, because a place that cannot be read then is asked about again.

**Afterwards** (`status.moved`) one notice, closed once: "资料库已移到 {root}。" or "没有移动，资料库还在 {root}。" with the reason (cancelled: none; `back`: none, which also covers a library that the drive has put back; no room; a file that cannot be read; one in use; changes all the time; failed) and, with a reason, the file where one is named. Not after "cancelled": "再试一次", which is "移到别处" again. What is still at the old place stands in the settings.

**Files that came back** (`returned`, counted in `waiting`): "旧位置有 {n} 个文件又出现了，可能是同步软件放回来的。" If nothing else waits, the button says "再删一次" and the question "先留着" in place of "取消". If others wait too, both sentences stand there and in the question, over the one button, because one order holds for all.

Tests: the built program with made-up folders, the pick answered by the test. 1. Moved on one disk: the words before it, the page, the notice, the new path in the settings, a note from before is there. 2. Each kind of offer and refusal, and each question with each answer, with states that the test sends: words, buttons, what is called, by mouse and by keys; "移动" is closed until the question on syncing is answered. 3. During the move nothing but the page is mounted and no other service is called. 4. The window closed while it runs: the program ends, no window comes, the next start ends the move. 5. Returned files alone and with others. 6. The three languages, light and dark, a narrow window: nothing is cut off, a long path breaks.

## Cases

On real files and, for a copy, on two volumes where the computer has them; else with `way: 'copy'` forced on one. "Stop" is a kill at each `MoveStep`, for `copied` at the first, a middle and the last file.

1. **Rename:** each row of the table, with the folder of the move and with another one of the same marker, and with the marker of another library; stop before and after `tried`, the rename and the record of the end; put back by another hand after the rename, then a start: it is not renamed again, also after files were fetched; a file held open by another program; the target taken between the look and the rename; online only (the refusal is given by a seam, the real one is in the trial).
2. **Copy:** stop at each step, then a start, and cancelled then; a source that changes, comes or goes during each round; a file that goes at the source after it was copied, then cancelled: the next passes bring it back into the library, and the partial copy goes by the rule of 9 and not before; the same when a library of somebody else takes the target at "publishing" and the user picks it, with a start between; one that gets other bytes after it was copied: the move ends, both are there; a PDF that got more bytes at its end: the same; a log that has grown: it goes on; a log in the partial copy that another hand changes between the comparison and the replacement; each of them also found by a new start; another folder at `from` between two starts; one that changes without end; a full disk; a file that cannot be read; a partial copy of another move, a folder of that name that is not ours, a strange file in ours; a library made by somebody else at `to` during "publishing"; a partial copy that is away at a start and comes back, before and after "Cancel"; a stop at each step of giving up: the next start ends it and copies nothing; names with Japanese and long paths; temporary files of imports stay behind.
3. **Answer:** each answer with the library at `to`, `from`, both, neither, in time and late, with a start between; the library back at `from` without an answer, and after "移出了"; the program opened without the folder writes nowhere, also when the folder comes back.
4. **The end:** the record is replaced whole; the renamed folder back at the former place after the end, before the next start: it is the library again; another folder with the same marker there, one place unreadable, and the library at both: it is not; a second move before the first place is empty: its marker still goes, under the conditions of 9 and without the standing order; back to the first; to another library between.
5. **Emptying:** the order of read-aloud audio, marker and rest, with a stop after each and with a listing that fails; the marker of the library missing, unconfirmed or of another library; a late file with and without `release`; one file, and all, put back before, while and after the rest goes, with a drive that confirms and without one; an old log that comes back with a new line.
6. **Imports:** a broken-off one of each kind (finished without a record, whole with a digest, whole without, a beginning) at the former place, on this computer and the other one, its original there and gone; its file there stays until the new one is confirmed or the order is given; a `keep` that is broken off at each step, and its file at the former place afterwards; the same content taken in by the other computer as an entry of its own: the temporary file stays until its own row is done.
7. **Before it:** each refusal, `older` without a byte written there; an edit that cannot be saved: no move; what was typed last is in the database; a move while an import runs: it ends after the present step and is told; two roots of a drive with the same name.

Faults that the tests must catch: the source touched before the record of the end; a second rename without a new order; a partial copy published without the second listing; a copy compared by size alone; a folder taken by its name or marker alone; "both" or "neither" decided by the program; the answer believed without the place; a partial copy that is forgotten, or a file of it removed before the library holds it; the marker of the old place removed first or last; a file that came back removed again by the drive's word or by the standing order; the standing order used for another place or after the next change of the root; an import's file at a former place removed because another entry has the same content, or before its new copy is accounted for; a copy in the partial folder replaced by other bytes; a library taken back from a former place by its marker alone.
