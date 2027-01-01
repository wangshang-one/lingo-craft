# The library folder, package 2: the user's files, interface and rules

For decisions 23 to 25 of [the design](library-folder.md), which prevails. What the [interface of package 1](library-folder-interface.md) says of the layout, passes, former places and the drive goes on to hold. Critical: once the user has removed an original, the copy in the library is the only one (C1), and a position or an excerpt must stay with the file it was made with (C4).

Two parts, in this order: **2a**, the record, the import and reading (critical); **2b**, the pages (normal). Neither is released alone.

## The record

`asset` gets a format of its own, `ASSET_FORMAT = 2`; `resource` stays at 1. In format 2

- `relativePath` is `files/<kind>/<copy>/<name>`, relative to the library (`libraryRoot`), `<kind>` one of `pdf`, `audio`, `videos` and that of its item (compared when both are there, because the item can come later), `<copy>` an id, `<name>` as `fileName` makes it;
- `fingerprint` is the SHA-256 of the content, in small letters, and `size` its size; `originalName` is the name as the user had it, in NFC.

Anything else is invalid and is handled as other invalid lines are, a record of format 1 included: only a version that does not use this library writes one.

**`<copy>`** is the id of the `asset`, or one drawn anew when something already lies at this place. The record names the place, and `src/main/folder/carry.ts` finds the record of a file by its path, not by this id.

## The edition

One rule keeps a place in a file with the file it was made in. **Whatever names a place in a file also says the digest of that file,** its `edition`, in the stead of the size that stands for it today: the excerpt (format 2, `edition`), the position (format 2, `edition`), the source of a speaking attempt, and the source in a note (`carrierRevision: "sha256:<digest>"`). The page gets it from the main process with the file that it opens and hands it back with each save; it is never taken from what the record says at the moment of saving; so a page that still shows the former file saves rightly. The page has it in one object with the address of the file that it shows (`ReaderResource`, made when the file is opened and never changed), and every save takes it from there: a page that reads the newer record makes a new object with the new address. What is handed back is looked at for its form and for its entry alone, not compared with the record, for all four. A source that a note has already stays as it is when the note is saved.

- **The same digest** as the record that counts: it opens at its place, as today.
- **Another digest:** it is never opened at its place in that file. If a file with this digest is in the library under another entry, it opens there, because the bytes are the same. Else the page says "这是在另一个版本里记下的。" and the text that was kept stays readable.
- **No digest:** a record of an excerpt or a position without one is invalid, and so is an attempt at speaking that names a file without one (an attempt without a file names none); a source in a note without one answers as another digest does.

## Names

```ts
// src/main/modules/library/names.ts, pure
export function fileName(original: string, room: number): string // NFC; without \ / : * ? " < > | and control characters; no dot or blank at the end; not CON, NUL, COM1 ... with any ending; not beginning with "." or ".~"; the ending is kept and the stem cut, never within a character, to `room` UTF-16 units; never empty ("file.pdf")
```

`room` is what the path of this library leaves under 259 units on Windows, at most 120, and at least 20; with less the import is refused with `path-too-long` before anything is written. The name depends on the computer that imports alone: the record carries it, no other computer computes it again.

## Import

```ts
// src/main/folder/imports.ts
export interface ImportSource {
  readonly source: string // absolute, from the dialog of the program, never from a page
  readonly version?: string // `fileVersion` from the list of a folder that the user saw: another one is `changed`, before anything is noted
}
export type ImportProblem =
  | 'changed' // the source changed while it was copied
  | 'unreadable'
  | 'unsupported'
  | 'no-space'
  | 'path-too-long'
  | 'inside' // the source lies in the library
  | 'refused' // the library is not ours now, or must not be written
  | 'failed'
export interface ImportReport {
  readonly done: readonly { readonly source: string; readonly assetId: string }[]
  readonly problems: readonly { readonly source: string; readonly problem: ImportProblem }[]
}
start(sources: readonly ImportSource[], progress: (done: number, of: number) => void): Promise<ImportReport>
cancel(): void // ends after the present step; what is done stays done; a file that it stopped is no problem and stands nowhere in the report
resume(): Promise<ImportReport> // after a start and before a new import
keep(copy: string): Promise<ImportReport> // a temporary file whose source is gone or changed, as a new entry
```

A local table `file_imports` (`copy`, `asset_id`, `resource_id`, `staged`, `source`, `source_file`, `source_size`, `source_modified`, `name`, `kind`, `digest`, `started_at`, `original`, `kept`; `original`: the name as the user had it; `kept`: the row whose temporary file this one takes in; `staged`: where the temporary file lies, relative to the library, so that it holds after the library was moved; `source_file`: the numbers of drive and file; not synchronized, never in the folder) holds what is under way. For each file, one after the other:

1. **noted:** the row without a digest, with every id, the place of the temporary file and what tells the source from any other file. "The source is there" means: the file at this path has the numbers, the size and the times of the row. Where the system gives no number of a file, it is never "there" after a stop.
2. **copied:** to `files/<kind>/.~<copy>.<computer>.import`, of any size without holding it in memory; the digest is taken from the bytes as they are read. It lies beside the folders of the copies, so a new `<copy>` does not move it. The source is there when it is opened, and the open file is the same version after the last byte; else `changed`. What happens to the original after that does not matter: the copy is whole, and it is what the user picked.
3. **digest noted** in the row, after the copy is flushed.
4. **published:** read back, compared with the digest, and given its name without replacing anything. On Windows all of this, to the end of step 5, happens under one handle on the file that lets others read and nothing else, and the name is given through this handle (`SetFileInformationByHandle`, without replacing): so at no moment can anybody write, replace or remove what may be the only copy before its record is there. Where the handle or the name cannot be had, the import of this file fails, and the temporary file and the row stay; a hard link is no way around it. The place has an id that was just drawn, so something that lies there is never expected: it stays, and the import of this file fails.
5. **recorded:** `mayWrite` is asked once more, which looks at the marker of the library itself; the file at its place still is the one that was compared (`fileVersion`); then, in one act of the database: item and asset, the change, and the row goes.

**A whole copy only goes forward.** From the last byte on it can be the only one, because the user can remove or overwrite the original at any moment. So a temporary file that reached the size of its source is never removed before its import is recorded: a cancelled import still finishes it, if the library must not be written now (`refused`) the row stays and `resume` goes on with it, and after `changed` it stays as below. In the running program only a copy that did not reach its end is removed.
**After a stop,** `resume` goes through the rows, each with the ids it has, and removes no temporary file before the import of its row is recorded:

- The digest is noted, and a file of this content lies at the place: step 5, with the file read under the handle of step 4, which is held to the end; where it cannot be had, the row stays.
- The digest is noted, and one of the temporary files of the row has this content: step 4 with it. If something else lies at the place, it stays; the row gets a new `copy`, saved before anything else is done, and `asset_id`, `resource_id` and `staged` stay.
- Otherwise, if the source is there, it is copied again from step 2, under another temporary name: `.~<copy>.<computer>.<n>.import`, `<n>` from 2 on, `<copy>` that of the first one. Where a digest was noted, the new one has to be the same; else `changed`. When the import is recorded, each earlier temporary file of this row is read: it goes when its content is that of the file that was recorded or the beginning of it, as a stop leaves it, and when it still is the version that was read (`fileVersion`). Any other one stays and is named as below.
- Otherwise, when no digest is noted, both places could be looked at and neither a temporary file of the row nor anything at its place is there, `changed` or `unreadable` stands in this report and in no later one, as long as no file of it is there. The row stays; if a drive brings a file of it later, `keep` takes it in.
- Otherwise every temporary file of the row and the row stay, with `changed` or `unreadable`. The report names it, and so does the page of the folder as long as it lies there: "没有收完的文件", with its name, whether it has the full size, and "作为新资料收进".
- That last act (`keep(copy)`) is a plain import with the largest temporary file of the row as the source (of two of one size the later) and the name of the row, with new ids, because nobody can show that it is whole. The page says so. It is the one exception to `inside`: only the temporary files of a row of this computer: the one that it names as `staged`, and those with its `<copy>` and a number. When the import is recorded, the row goes, and the temporary file goes if it is still the version that was read (`fileVersion`); another one put there stays. Without this act both stay.

The ending `.import` is passed over by the clearing of old temporary files, on every computer, whatever its age.
A row never names a file as good that was not read back.

A file with this ending that no row of this computer names and that is older than a day (the database was put back from a copy, or the other computer never went on) is named on the page of the folder with its place, beside the files without a record. It is not removed.

**The source** is opened for reading alone (F5). A link is followed, and its target must not lie in the library. The same file twice in one import, the same name or the same content twice: each is a file of its own.

**A full pass** writes the new lines, as for every record. The import asks for one at its end, not in between.

## Reading and presence

- `libraryRoot` is where the reader looks (`createReaderBridge`). A file that is not there answers `missing_file`, as now: the page says "还没有到这台电脑". A file with another size than its record answers `other_content`. When it is opened, its digest is taken once for this version of the file (`fileVersion`) and compared with the record; another one answers `other_content` too. It is not shown then, because its record would give it a wrong edition. Listing compares sizes alone, so a file that is online only is not fetched before it is opened.
- The address that the reader gets names the asset and the `copy`. Every part that is asked for is given only while the record still names this copy and the file is the version that was compared; else 409, and the page opens the entry anew. While a part is being sent, the file is held by a handle that lets others read, rename and remove it but not write into it, and its version is looked at under this handle; where it cannot be had, 409. So the bytes never change under an open page, and a drive can still put another file in its place.
- A pass lists `files/<kind>/<copy>/` (names and sizes alone) and gives the program: which assets are there, which are not, which have another size; and the finished files without a record (`material` in its report, below). These are counted and named on the page of the folder, and never written, moved or removed. A folder `files/...` that cannot be listed makes no file "not there": it is unknown.
- The look at the drive counts these files as every other one; `isWritten` has them already.
- `register`, `relocate`, the scan of the material folder at each start and `导入的资料` go. The setting of the material folder goes. `createLibraryService` and `scanLibrary` go with them.
- The tool of the assistant that lists the material (`list_library_files`) gets `list: () => Promise<readonly { name: string; kind: string }[]>` from the records, not from a folder, and gives no path.

## The pages (2b)

Normal: the pages only call what 2a has built, and what 2a refuses stays refused. Nothing in a page names a path: files come from the dialog of the program or from a drop, the main process keeps the choice under an id, and the page answers with the id and the places in its list. The places count from 0. A choice ends when it is used or replaced by the next one. An id that is unknown or used, and a place outside the list, take nothing: the answer is an end with nothing in it.

**The material page** ("资料库") is one list from the records: name, kind, size, and its state where it is not simply here. Search by name, the kinds as a filter, sorted by name as now. What goes with the scan of a folder goes from the page and from the sidebar: the tree of folders, the column with the date, "刷新", "选择文件夹", the three cards with numbers. In the sidebar the names stand in one list, without the folders `files/pdf/<id>/`, which mean nothing to a person.

| State        | What the row says                        | Opens                              |
| ------------ | ---------------------------------------- | ---------------------------------- |
| here         | nothing                                  | yes                                |
| missing      | "还没有到这台电脑"                       | no                                 |
| another size | "文件内容与资料库的记录不同"             | no                                 |
| unknown      | nothing until the folder could be listed | yes; the reader says what it finds |

**Import.** One button "导入…" with a menu of two: "选择文件…" and "选择文件夹…". Files begin at once. A folder is listed first: name, folder inside it and size of each file that can be taken, all ticked, "全选", the number and the sum of what is ticked, "导入". A list that was cut says so. Files dropped on the page go the way of the files; a dropped folder that of the folder. While something else is imported, a new choice waits for its end and the buttons say so.

**While it runs** a line above the list: "正在收进 3 / 12", with "取消". The list and every other page stay usable. Leaving the page changes nothing; coming back shows the line again. **At the end** the sentence of decision 24, and below it, in a part that can be opened, what was taken, by name, each of which opens, and what was not taken, by name with the reason in words, one sentence for each problem of `ImportProblem`. It stays until the user closes it or imports again.

**The page of the folder** names under "没有收完的文件" each row that has a temporary file: name, whether it has its full size, "作为新资料收进"; and as a number that can be opened the files without a record in `files/` (`unrecorded`), by their path in the library. They are not touched.

**Words and keys.** Three languages. Everything by keyboard; a menu, a list with ticks and a dialog are those of `ui/`. The progress is told politely (`role="status"`), at most once a second. Narrow: the state goes below the name.

```ts
// src/shared/contracts/library.ts
LibraryFile: { assetId; name; kind; size; state: 'here' | 'missing' | 'other-size' | 'unknown' }
LibrarySnapshot: { files } // `root`, `name`, `warnings`, `truncated`, `choose` and `refresh` go

// src/shared/contracts/resources.ts
export interface Choice { readonly id: string; readonly files: readonly { readonly name: string; readonly folder: string; readonly size: number }[]; readonly truncated: boolean }
export interface ImportEnd { readonly done: readonly { assetId: string; name: string }[]; readonly problems: readonly { name: string; problem: ImportProblem | 'busy' | 'no_library' }[]; readonly cancelled: boolean }
export interface ImportState { readonly running: { readonly done: number; readonly of: number } | null; /* rows with a temporary file alone */ readonly unfinished: readonly { readonly copy: string; readonly name: string; readonly whole: boolean }[]; readonly unrecorded: readonly string[]; readonly end: ImportEnd | null }
ResourcesApi: {
  pick(what: 'files' | 'folder'): Promise<Choice | null>
  drop(files: File[]): Promise<Choice | null> // the preload asks Electron for the path of each (`webUtils.getPathForFile`); an object that the page has made has none and is left out
  begin(id: string, picked: readonly number[]): Promise<ImportEnd>
  keep(copy: string): Promise<ImportEnd>
  cancel(): Promise<void>
  state(): Promise<ImportState>
  onState(listener: (state: ImportState) => void): () => void
  closeEnd(): Promise<void>
}
```

**Tests.** Unit, over the real bridge with real files: an id that is unknown, used or replaced, and a number outside the list, take nothing; the list of a folder is taken as it was shown, a file that changed since is `changed`; a second act while one runs is `busy`; the state after a new start names what is unfinished; no answer holds a path of this computer but `folder` below the one that was picked; each state of a row from the records and the last pass. On the desktop, in the group of the library: files, a folder with one tick taken away, cancel, an unfinished file taken as a new one, each state of a row, the end with its reasons, all by keyboard once, in the three languages, light and dark, 900 and 1,400 wide; pictures looked at. The groups that opened material by the scan now import it first. A place whose edition is not in the library, through the real page and the real channel: the text that was kept and the sentence of the rule above, and the file does not open at that place.

## Names that code and tests share

```ts
// src/main/folder/imports.ts
export type ImportStep =
  | 'noted'
  | 'copying' // after each part that was written
  | 'copied' // after the last byte, before the look at the source
  | 'digest-noted'
  | 'published'
  | 'recorded'
export interface ImportDeps {
  readonly database: DatabaseClient
  readonly root: () => string | null // libraryRoot of our library; null: none is ours now
  readonly computer: string
  readonly files: FolderFiles
  readonly mayWrite: () => Promise<boolean> // asked before the steps 2, 4 and 5
  readonly changed: () => void // asks for a full pass
  readonly newId?: () => string
  readonly step?: (step: ImportStep, source: string) => void | Promise<void> // tests stop here
}
export interface Imports { start; cancel; resume; keep } // as above
export function createImports(deps: ImportDeps): Imports

// src/shared/contracts/reader.ts
ReaderSource: edition: string // in the stead of assetSize
ReaderResource: edition: string; copy: string // in the stead of sizeChanged
ReaderOpenResult: code also 'other_content'; position only when it may be applied
assetUrl(assetId, copy) // lingo-asset://asset/<assetId>/<copy>
export interface PlaceRef {
  readonly kind: 'excerpt' | 'position' | 'note' | 'speaking-attempt'
  readonly id: string // of the record; of the item for a position
  readonly assetId: string
  readonly edition: string | null
}
export type PlaceAnswer =
  | { readonly kind: 'here'; readonly assetId: string } // also another entry with this digest
  | { readonly kind: 'other-edition' }
  | { readonly kind: 'gone' } // no such entry, or its file is not in the library
ReaderApi: savePosition(resourceId, position, edition); place(ref: PlaceRef): Promise<PlaceAnswer>
```

```ts
// src/shared/contracts/folder.ts, in PassReport: the ids of assets
material: {
  readonly here: readonly string[]
  readonly missing: readonly string[] // its folder was listed and the file is not in it, or there is no such folder in a listed one
  readonly size: readonly string[] // another size than in the record
  readonly unknown: readonly string[] // a folder on the way could not be listed
  readonly unrecorded: readonly string[] // relative to the library: finished files without a record, and temporary files as in Import
} | null // null: a pass that did not look
```

`RegisteredAsset` (`resources.find`, `resources.list`) gets `fingerprint` and `copy`. The excerpt of `words-bridge.ts` gets `edition` in the stead of `sameVersion`. The columns are `excerpts.edition`, `reading_positions.edition` (text). Further calls of the database are the code's own; tests look at the tables named here, at the files and at these functions.

## Cases

Every one on real files. "Stop" is a kill after each of the five steps and within the copying.

1. **Names:** every rule of `fileName`, each with NFC and NFD, Japanese, a pair of surrogates at the cut, only forbidden characters, `con.PDF`, `a. `, 300 characters; the room at the edge.
2. **Import:** a file of 0 bytes, one larger than the memory that the test allows; the source changes in size, in time alone, and with both as before (a new file under its name) while it is copied; the source is removed after the copying, replaced after the copying; the same name, the same content, the same file twice; a link, a link into the library; no space; cancelled; the library becomes another one, or must not be written, between the steps.
3. **Stop** at each step, then a new start: with the source there, changed (also with the same size and time), and gone, each with a whole, a half and no temporary file; the temporary file older than a day, on this computer and on the other one; cancelled before and after the last byte; a stop or a failure before there is a temporary file, and one that leaves half of one, the source changed or gone by then: what was left can still be taken with `keep`; two temporary files of one size for `keep`; the original removed or overwritten at each step, also between the last byte and the look at it; what is left taken with `keep`; no temporary file of a row is left after its record, whole or half, but one that was replaced by other bytes before the clearing is; the database refuses the record while the original is gone; the place taken by something else while the temporary file is the only copy; another file put at the place before the record, also with the original gone: on Windows refused, the copy whole and recorded; the temporary file replaced. Afterwards every file has exactly one record or none, and no record names a file that is not whole.
4. **Nothing of before:** a line of format 1, with an earlier and a later time, is invalid, changes nothing and its file stays; a path in it that reads like one of the library is never opened.
5. **Two computers:** each takes in a file of its own, also the same one: two entries; each sees the other's record before its file and the file before its record; a page that is open while a pass runs saves an excerpt, a position, a source of a note and an attempt at speaking with the edition of its file; a place of an edition that is not here, and one whose edition is here under another entry.
6. **Reading:** missing, another size, the same size with other content, another record or another file while a page is open, a folder that cannot be listed; a file without a record is never shown as material and never touched.
7. **Former places:** a file of an import whose folder is not the id of its asset is carried over, and its source goes only as decision 9 says.
8. **Nothing leaks:** no path of this computer, and no name of a source folder, in any file of the library.

Faults that the tests must catch: the digest noted before the copy is flushed; a whole temporary file removed, by cancelling, by a problem or after a stop; a source replaced after a stop with the same size and time taken for the former one; another digest accepted after a stop; an excerpt or a position applied to a file with another digest; one without a digest opened at a place; the edition taken from the record at the moment of saving; the record saved without reading back; a file at the place taken by its name alone after a stop; a record of format 1 taken for a file of the library; the source opened for writing or moved; a file without a record removed; a file written into in place while a part of it is sent; an earlier temporary file removed by its name alone.
