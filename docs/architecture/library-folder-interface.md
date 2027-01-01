# The library folder, package 1: interface and rules

For decisions 1 to 14, 21 and 22 of [the design](library-folder.md), which prevails. What the [interface of the one folder](one-folder-interface.md) says of records, notes, passes and tables goes on to hold, with the changes named here. Critical.

## The layout: `src/main/folder/layout.ts`

Pure, without Electron and without the disk, because the thread of the drive loads it too.

```ts
export const LAYOUT = 2
export const PART = 'Lingo Craft'
export const libraryRoot: (root: string) => string // <root>/Lingo Craft: the library itself
export function homeOf(kind: string): string | null // the folder of its logs, with "/"; null: an unknown kind
export const LOG_FOLDERS: readonly string[] // every folder that holds logs, each once
export function logFile(kind: string, time: string, computer: string): string | null // 'learning/words/2027-01.<computer>.jsonl'
export function isWritten(file: string): boolean // relative to the library, with "/": a finished file whose place and name the program writes. Case-sensitive, ids in capital letters too
```

| Home                 | Kinds                                                                  |
| -------------------- | ---------------------------------------------------------------------- |
| `settings`           | `review-settings`; later `setting`                                     |
| `notes/index`        | `note`, `note-deletion`                                                |
| `images/index`       | `managed-asset`                                                        |
| `learning/words`     | `language-entry`, `entry-save`, `word-example`, `excerpt`, `encounter` |
| `learning/exercises` | `exercise`, `review-event`, `review-retraction`                        |
| `learning/reading`   | `reading-position`                                                     |
| `learning/speaking`  | `speaking-attempt`, `recording-keep`                                   |
| `dictionaries/index` | `dictionary`, `dictionary-style`, `dictionary-style-version`           |
| `files/index`        | `resource`, `asset`                                                    |

A test enumerates the kinds that the database writes and fails for one without a home. `src/main/drive/look.ts` asks `isWritten` and the marker, nothing else; an unfinished file and a strange one give no warning, as before.

The reader takes logs (`*.jsonl`) from every folder of `LOG_FOLDERS`, directly in it, whatever they are called, and note files from `notes/<note>/*.json`. A valid line of any kind counts in any of these logs. `index` is never the id of a note.

## Lines and note files

The member `library` comes directly after `v`, in lines and in note files; `v` stays 1. The sum covers it. `signed(item, library)` writes it, `decode(raw)` gives it back beside the item; the database keeps items without it, so a change of its tables is not needed for it. Comparing with what is present uses the written form.

An input of the library whose `library` is missing or another one is **foreign**: not validated, not taken in, no clock learned from it, no name of it used, no proof for anything. A note file or a file with content that is foreign is never written, repaired or removed. A log with something foreign is never repaired or removed; its foreign bytes stay as they are, but this computer goes on appending to the log that bears its own name, because a second name for it would be a mechanism of its own. (That happens when this computer first began a library of its own in the same place.) A log with foreign lines and lines of ours: ours count. Foreign files are not named among `skipped`; they are counted.

## The marker and the states

`inspectVault` gives for a whole `vault.json`:

- layout 2 with our library: `ours`; with another: `other`; above 2: `newer`.
- layout 1 with our library: `{ kind: 'older' }`, with another `{ kind: 'other', libraryId, older: true }`.

In `older`, a pass writes, takes in and removes nothing, as in every state but `ours`.

```ts
export function convertVault(files: FolderFiles, root: string, library: string): Promise<boolean>
```

Only from `older`, looked at once more directly before: the marker is replaced whole by `{"layout":2,"library":"<id>"}`, flushed and read back. True if the state is `ours` afterwards, also when another computer was first. `startVault` and `putVaultBack` write layout 2; `putVaultBack` never where a marker of layout 1 lies.

`FolderApp` gets `convert(): Promise<'done' | 'refused' | 'failed'>`. It is called by an act of the user alone; then a full pass is asked for. `status().state` can be `older`. An offer for a folder with layout 1 is `open`, as today; after opening, the state is `older` and the page asks. `mayWrite()` is null in `older`. The page of package 1 shows the question of decision 11 with both buttons where the state of the folder stands and once at the start as the other questions of the folder; "以后再说" closes it until the next start.

## Former places

```ts
export interface Former {
  readonly base: string // the folder that holds notes/, records/ or the folders of layout 2: absolute
  readonly layout: 1 | 2
}
createFolder({ ...as before, former?: readonly string[], drive?: DriveSystem | null })
```

`former` are roots from `folder.json` (`<root>/Lingo Craft` in them): each counts for what lies directly in it (layout 2) and for its `<library>/` (layout 1). `Lingo Craft/<library>/` in the present root is always one, without being named.

- **Texts and logs.** Read as the library is, by the same reader, in the same pass and the same settlement, before anything is written. In layout 1 (`records/<any>/*.jsonl`, `notes/<note>/*.json`) a line needs no `library`; one that names another is foreign. In layout 2 it has to name ours. An input from a former place is never in `present`, `names`, `observed` or `proof`, its path is never written to, and its `.~….tmp` files are not cleaned. An unreadable former place makes the pass incomplete for everything that needs "complete", with the reason `unopened`.
- **Whose it is** (decision 7): the marker in the `Lingo Craft` of that root, read at each pass. Another library in layout 2 or 1: the whole root is left alone, but for the folder `<library>/` with our id. No marker: as the design says.
- **Files with content.** `src/main/folder/carry.ts`. From layout 1 `images/`, `recordings/`, `recordings/kept/`, `speech/` (to `read-aloud/`), `dictionaries/<id>/`; from layout 2 the same names as in the library, and `files/`. Only names that the program writes. What they are checked against: the digest in the name, or the record (a recording). One whose content does not fit stays, with the reason `damaged`. A recording whose record is not here yet, or is held, waits. It does not read a file again in each pass whose size, time and number of the file system are as at the last comparison in this run of the program.
- **What is not carried, because the store has let it go:** a recording whose name is marked as expired, one that is not kept any more by the rules of [recordings](one-folder-audio.md); the files of a dictionary that is deleted for good. Their source goes like one that was carried.

```ts
// FolderFiles
take(
  file: string,
  may: (found: Uint8Array | { readonly sha256: string; readonly size: number }) => boolean // asked once, with what lies there, while nobody else can write, replace, rename or remove it
): Promise<'removed' | 'kept' | 'busy' | 'gone'>
```

`take` opens with the right to remove and shares reading alone (Windows: `CreateFileW` with `DELETE | GENERIC_READ` and `FILE_SHARE_READ`; removing through `SetFileInformationByHandle`), reads through this handle, asks `may`, and removes through this handle or closes it. `busy`: somebody has it open so that it cannot be had alone, or the system has no such handle; nothing has happened. Never on a link or a folder. The step `taken` is called after the removal. Files of any size: the bytes are given in one piece up to 64 MiB, above that the digest and length are (`may` gets `{ sha256, size }`).

**A source goes** only in a complete pass in the state `ours`, after everything was written in this pass, and only when

1. each thing in it is accounted for in the library as it was read in this pass: a text by a present text that covers it or by the deletion that covers it; a line by the same line, by one of the same key that wins over it, by the covering deletion, or because the store keeps no such version any more; content by the same bytes, read back;
2. nothing in it is `damaged`, `newer`, foreign or waiting for a decision (`folder_inputs`, `folder_newer`);
3. `drive` says `confirmed` for each file of the library that 1 rests on, or `System.drive(root)` is null, or there is no `drive`, and this pass has the order of the user: `pass({ full: true, release: true })`. The order covers only the sources that the report before counted as `waiting`, with the bytes that were accounted for then and the files of the library that they rested on then, unchanged: what this pass itself has copied or written lets nothing go. With a drive that is named, `release` changes nothing. Null can also mean that Windows did not say; then the user decides in the same way;
4. `take` finds the bytes of 1 under the handle and `may` asks the store once more.

`FolderApp.release(): Promise<'done' | 'refused' | 'failed'>` is called by the button "删除旧文件" of decision 9 alone and asks for one such pass. This order is not kept (the standing one of decision 18 comes with package 3): not for the next pass, not over a restart; after a restart a pass has to count first.

A log that stays "in sync" with changed bytes, because the program ended or failed between an append and telling Windows of it ([sent](one-folder-sent.md), decision 6), would never be confirmed when nothing is appended to it any more. So for a log of the library, whatever computer it names, that a source waits for and that is `unconfirmed`, a full pass tells Windows once more (`appended`, which does nothing in any other state). Only a later `confirmed` of the version that was verified counts.

Then empty folders of the former place go (`rmdir`, which fails when something is there), from below, never the root the user chose. The marker of a former place in layout 2 goes only by a move (package 3).

`PassReport` gets

```ts
readonly former: readonly { readonly place: string; readonly left: number; readonly waiting: number }[] // places where something is left: files, and those of them that wait for condition 3 alone
readonly foreign: number // files of the library folder with something of another library
```

## The choice of the folder

`folder.json` has `former: { root, library }[]` (an entry of format 1 has none). `FolderApp.former()` gives the roots of the open library. Every change of root or library notes the pair that is left, each once, and drops the pair that is opened. `look(waiting?, find?)`: with `find` the pick is for the open library, which is missing, and another one gives `{ kind: 'refused', state: 'other' }`; without it another library is offered as today. The page calls it with `find` from "选择" beside "找不到资料库。" and without it from "改用别的资料库".

## Who else builds paths

The dictionaries (`dictionaries/service.ts`), the recordings that are played (`speech`), the space that read-aloud takes, and the drive use `libraryRoot` and the names above. Nobody builds a path with the id of the library but the reader of former places.

A file with content that lies in a former place and not yet in the library is there for the user: an image, a recording, read-aloud audio and a dictionary are found in the library first and then in the former places. Their readers share one function:

```ts
// src/main/folder/places.ts
export interface Place {
  readonly base: string // absolute
  readonly layout: 1 | 2
}
export function placesOf(
  root: string,
  former: readonly string[],
  library: string
): Promise<readonly Place[]>
export function contentFolder(
  place: Place,
  home: 'images' | 'recordings' | 'read-aloud' | 'dictionaries'
): string // absolute; 'speech' in layout 1
```

`placesOf` gives the places that are ours by their marker (decision 7), the library first; in the state `older` the library (something of layout 2 can lie there when an old marker has come back) and the folder `<library>/` too, so that before "开始" and after "以后再说" images, recordings and dictionaries can still be opened. Nothing is written there. A former place without a marker that names this library is not among them. The readers go on checking every file by its digest or record, and look at the marker again before they say that something is not there. `createAttachments`, `createAudio` and the dictionaries get, beside the root, `former?: () => Promise<readonly string[]>`. A dictionary is opened from the first place that has all its files. While its files are spread over two places, each is taken from the first place that has it.

## Tests

`placeOf` and `readPart` of `tests/folder-support.ts` follow the new layout; cases that hold for both layouts are not written twice. The helpers write foreign files from the text of these pages with code of their own, as before. The cases are those under "Layout", "From layout 1", "Former places" and "The other computer" of the design; the faults it names are found.
