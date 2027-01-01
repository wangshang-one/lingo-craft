# Recordings and read-aloud in the folder (0136, package 3)

Risk **critical**: until a recording lies in the folder, a computer can hold the only copy of it. It carries out [the design of the one folder](one-folder.md) (item 15 and "The folder") on what packages 1 and 2 have built ([images](one-folder-images.md)).

## Dissection

**Core.** A recording cannot be made again. The losses that cannot be undone:

- R1. A result refers to a recording that was never whole and flushed on this computer, or the copy here goes although the folder does not have the whole recording.
- R2. The program removes a recording marked "Keep", or one that still waits for its assessment, or any other before 30 days of use here, unless the user has deleted this one.

- R3. A recording is written into, or removed from, the folder of another library, or one whose record a newer program made is touched.
- R4. Money is spent, or a recording sent to Azure, without a click of the user.

Once it lies in the folder, the way back is the cloud drive (the user, 2026-12-27).

**Support.** Hearing recordings and read-aloud audio on the other computer; "Keep" and the scores, each surviving a change of the other; the page of the space used; telling when kept recordings are gone.

**Edges, with their simple answer.** The folder away, locked, full or silent: the recording waits, everything else goes on. A file left over that nothing refers to: it stays. Read-aloud audio lost: made again when the user asks for it.

## Decisions

1. **Name, place and proof.** The record of the result gains the SHA-256 of the file (format 3); a file is whole when its content has it. Each recording has one **current place**, which follows from its records alone:
   - without a record of "Keep" (decision 3): `recordings/<attempt id>.wav`;
   - with one: `recordings/kept/<attempt id>.<change id>.wav` for "yes", `recordings/<attempt id>.<change id>.wav` for "no", with the id of the change that won.

   So a removal that the drive brings late can never meet a file that was placed again later. Whatever else lies under a name is replaced by the whole file, or left alone when it is no plain file or cannot be read (as for images). A path is made only from ids of the right form.

2. **The way in.** The bytes are written on the computer, `userData/data/speech/<library>/recordings/<attempt id>.wav`, flushed, renamed, read back; then the record is saved, with the digest; only then Azure is asked. A repeated request is compared by its digest, with the file that waits and with the record, before anything is written; with another digest it is refused, and the first recording stays as it is. Requests for the same attempt go one after the other, from this comparison to the saved record, so two at once cannot replace each other. **The file there is the mark that the recording waits.** The pass brings it as it brings an image (decision 3 of package 2, the same code): own marker, record there and not held, `replace`, flush, read back and compare, then this file goes. A file without a record stays, and is not counted as waiting. Saving asks for no pass of its own: one comes every 30 seconds as it is.

3. **"Keep" is a record of its own,** `recording-keep`: the id of the attempt and yes or no. Not a field of the result, because the later line wins whole: an assessment saved on one computer before the line of the other had come would take "Keep" away, and "Keep" would take a score away. A record of a newer program, of the result or of "Keep", holds both.
   - **The record says what is wanted, the pass makes it true.** The waiting file is brought to the current place. When "Keep" is set and its place holds no file, or one that this computer has found damaged, the pass writes it there from any whole copy: the waiting one, a plain one, an earlier kept one. Nothing else remembers a copy under way; an end at any step is met again by the next pass. A click asks for a pass at once. The page says "Keep" only when this computer has read the file in its place whole, also one that the drive has brought; before that "being kept". What is remembered is the file that was read: one that takes its place later is read again, also one that came between the writing and this reading. The pass reads each such file for this once; one found damaged is read again at the next pass, or written anew where a whole copy is at hand.
   - Plain files are not touched by it and go by decision 4.
   - **Taking it back** is the only way by which the program removes a file from `kept/`. The click saves the record "no" and, in the same transaction, the order of this computer to remove exactly the kept file that was there, bound to this change. The pass brings the recording to the new plain place, and directly before the removal, at every try anew, it reads that place whole, sees that this change still wins and that no record is held, asks the marker, and removes that one file. While the order stands, the plain file does not go by decision 4. The order is done only when the new plain place holds a whole copy; without any copy at hand it stands, because the kept file can still arrive. An order whose change no longer wins is dropped. A computer that only reads "no" from a line removes nothing from `kept/`.

4. **30 days.** For each file name in `recordings/` whose record is here, this computer counts the days on which a pass saw both; a date counts once and only when it is later than the last one counted. So a clock put forward adds one day and can make a file stay longer, and one put back adds none. A file placed anew has a new name and begins at nothing. Days do not count while an order of decision 3 stands. The file is due when a pass sees it on a date after the 30 counted ones, and stays due: any pass from then on may remove it, on the same date too. A file that is found again under a name that was removed here begins at nothing, also when the program ended during the removal: that it is being removed is saved before the file goes. The dates are those of UTC, so 30 dates can be a few hours more than 29 days (accepted). When it is due, the pass removes the file: only after a list and an intake that were read to their end, when the result has a score or says "no speech", when its own name is known from the records (the first name, or that of a change that this computer has read) and its content has the digest, when it lies in the current place, or the current place holds a whole copy read just now; nothing of it waiting, no record held, the marker asked and the records looked at directly before. One that waits for its assessment stays, because "Assess again" needs it. Scores stay for ever.
   The place then says "Removed after 30 days of use" on this computer, "Not in the folder" on the other; when the file is there again, it plays.

   **One rule for every removal because another place holds the recording** (the waiting copy, a kept file taken back, an older plain file): directly before it, the whole bytes are brought to that other place with `replace` once more. What lies there already is then flushed and read back too. Bytes that are only visible, for example after a flush that failed, permit no removal, also after a new start.

5. **What this computer remembers:** one table, a row for each file name: days counted, last date, removed here and why, and the order of decision 3 with its change. A database that is newly built or put back begins with an empty one, so no old order is ever carried out. It grows by one row for each name of a recording, and the pass looks at each recording that has a digest.

6. **Deleting a recording** is possible for a single one, as today, after a question: not while it waits for its assessment or for the folder, and one with "Keep" only after "Keep" was taken back and the kept file has gone. The answer holds only for what the question showed (attempt, digest, change of "Keep"). It removes the plain files with the names that the records on this computer give and with the right content, at once, or says that it could not. Directly before each single file the marker, the records, both holds and what was confirmed are looked at again; when one has changed, the rest stays. Any other name stays: a "no" and its file can be on their way. The scores stay. It says that the recording leaves this folder, not that it is gone everywhere.

7. **Gone.** The table of package 2 takes the names in `kept/` too, told once, with their own number, by the same sentence. Not counted: a name that is not the current place, so one that was given up on purpose never counts, also when "Keep" is set again later under a new name. **A wished one without a copy counts too:** when "Keep" is wanted, this computer has had the recording under any of its names (a row in the table of decision 5 or in that of package 2; the row is saved before the waiting file goes, as for images), and after a list read to its end each of its names is either not there or was read and found damaged, and none waits, then its current place counts as gone, at once and once. So the other computer can remove the plain file by decision 4 while the click has not reached it, or before the copy was written: the user is told at the first pass that can decide it (a file that cannot be read now decides nothing and is tried again), and a plain file brought back is copied to `kept/` by the next pass. When the kept file arrives only after the user was told, the notice is withdrawn; that it came too early is accepted.

8. **Playing.** The waiting file, then the current place, then any other file of this attempt: read whole into memory, digest compared, those bytes played; files of the folder within the queue and the 10 seconds of package 2, the waiting one without it. An answer that has begun is never disturbed by a removal. A part asked for after the file has gone gets "not there" like any other request: the place says so, and playing ends (an edge; nothing is kept in memory for it). No list of what is being played is needed. The place says which it is: not in the folder, damaged, cannot be read now. "Assess again" reads in the same way and, directly before sending, looks once more whether the attempt still waits for its assessment, has this digest, is not held, and the program is not closing.

9. **Read-aloud.** `read-aloud/<digest of the request>.<digest of the content>.mp3`: the name proves the file, and it stays a plain MP3. Two different ones for one request do not disturb each other; they are tried until one is whole. A new one is written on the computer, played, and brought by the pass like an image.
   - Looked up in this order, before a key is needed: waiting, folder (its list and files are read in the main process, in the queue of package 2), then the service. So the other computer needs no key for what is there.
   - The click buys it only when a list that was read to its end has no file for this request. When there is one but none is whole, or the folder is away or silent, the button says so and offers "Make it again"; nothing is bought by itself. This answer ends the request: the other service is not asked either. When a service has already been called and failed, its failure is the answer. Without a library to put the audio in, no service is called.
   - Clicks for the same request join before the look-up, and stay joined until the new audio lies on this computer.
   - No second cache on the computer and no limit: the folder is on the computer ("available offline", item 20). The page shows the size. Nothing removes read-aloud audio in this package (0018).

10. **What goes:** `speech/space.sqlite` with its index, plans, receipts, trash, limits, playback leases and its worker, and the check of the limit before a recording. They guarded the only copy on the computer against a clean-up. The page of the space keeps: how much recordings, kept ones and read-aloud audio take, what waits, the list of recordings with "Keep" and "Delete". To look at it changes nothing, starts nothing and downloads nothing.

11. **What waits** in the status counts recordings and read-aloud audio too.

12. **Old files** of `userData/speech/recordings` and `cache` were for tests (0136). They are not read, moved or removed; they go in package 4 with the other test data. Keys and voices stay where they are.

**Not in this package:** compressing recordings (30 seconds are about 1 MB); they stay uncompressed for now, and there is no limit on the computer (the user, 2026-12-30, 0017 and 0018). What the drive has sent (package 4).

## Considered and not taken

- That each computer removes a kept file whose record says "no": a line that comes before a newer "yes" would let it remove a file still wanted. What is left: a computer that still reads the old "yes" can write the kept file once more after it was removed; it stays as an extra file of about 1 MB (accepted).
- A warning about a kept file that is gone can come before the line that takes "Keep" back; it goes with that line (accepted).

- A list of 30 dates for each recording: the last date is enough when a date counts only if it is later.
- A container with its own check sum for read-aloud audio: the name does the same.

## Interface

What tests and other modules rely on. Everything else is the code's own.

- **Files on the computer:** `userData/data/speech/<library>/recordings/<attempt id>.wav` and `userData/data/speech/<library>/audio/<request digest>.<content digest>.mp3`; each file there waits.
- **Files in the folder:** decisions 1 and 9. Temporary files are `.~<name>.<computer>.tmp`, with the same care as those of images: at most one for each name, older ones after a day.
- **Database, format 20.** `speaking_attempts` gains `recording_digest`; its lines have format 3 with the digest in `recordingDigest`. A result without one has no recording that this package looks for. New is the kind `recording-keep`, format 1: `id` is the id of the attempt, the data `kept` true or false. The table of decision 5 is local and in no line.
- **Commands of the database:** `speaking.begin` takes `digest`. New: `recording.keep` with `{ id, kept, change }`, where `change` is the id of the change of "Keep" that the page showed, or null: `saved`, or refused with `record_newer`, `changed`, `not_found` or `no_recording`.
- **`folder/index.ts`,** `createFolder` gets `speech`, the path of `userData/data/speech/<library>`. `PassReport.skipped` has the same reasons as for images. `waitingImages` becomes `waitingFiles` and counts all three kinds.
- **`FolderStatus.gone`** gains `recordings`, the number of kept ones; `count` stays the images; one `upTo` for both.
- **`shared/contracts/speech.ts`:** `SpeakingAttempt` has `recording`, the address `lingo-asset://speech/recordings/<attempt id>.wav` when a file of it is here, `recordingState`: `available`, `expired` (removed after 30 days here), `deleted` (by the user here) or `missing`, `keep`: `no`, `copying` or `yes`, and `keepChange`. `SpeakRequest` gains `again?: true`, which goes to the service whatever lies there; `SpeechErrorCode` gains `audio_unreadable`: something is there for this request, or it cannot be found out, and nothing was bought, from no service. `audio_damaged`: the recording to be assessed again is damaged, and nothing was sent.
- **`SpeechSpaceApi`** keeps its name, stands at `space` of the speech service in the main process, and has only: `list(after?: string)`: the recordings, 50 at a time, newest first, each with id, text, date, status, bytes, `recordingState`, `keep`, `keepChange` and digest, with the totals (number and bytes) of recordings, kept ones and read-aloud audio in the folder and of what waits, each null when it cannot be found out; `keep(id, kept, change)`; `remove(id, { digest, change })`, refused with `pending`, `waiting`, `kept`, `changed`, `record_newer` or `failed`.
- **Serving:** `lingo-asset://speech/recordings/<attempt id>.wav` and `lingo-asset://speech/<request digest>.mp3` answer 200, 206 for a part of the same checked bytes, 404 (not there), 422 (damaged) or 503 (cannot be read now). From this answer the page learns whether a recording is damaged or cannot be read now; `recordingState` does not say it.
- **Marks of the controls** for the tests of the pages: `data-audio-*` in the page of the space, `data-speak-again` at "Make it again", as the tests under `tests/desktop/` name them.
- **The pass brings,** after notes, records and images, first recordings, then read-aloud audio.

## Tests

With real folders and databases, two computers and a drive between them that brings single files in any order; made-up sound and services; what is there at each end is looked at before the program goes on.

1. R1, R4: an end and a refusal at each step of the way in; no result without its whole file, nothing sent before the record.
2. R1: the same request again with the same and with other sound of equal length, before and after the recording went to the folder, and two with other sound at once.
3. R1: an end and a refusal at each step of the bringing, the flush refused though the bytes are visible, read back with another content, the pass given up while the drive hangs.
4. R1, R3: whole, cut, other bytes of the same size, locked, a folder under that name; one put there while ours is being written.
5. R3: a marker that is missing or damaged, one of another library, a higher layout, and a newer record of either kind, before and during bringing, keeping, taking back and deleting.
6. T6 of the whole design, on two computers: "Keep" on day 29 on one, ended before the copy; the other removes the plain file at its due date, the click comes late, the clock goes forward by years: a whole copy is left or the user is told once with the number, on each computer, looked at before anything is mended; the file brought back from the drive goes to `kept/`; a recording of yesterday still plays on both. R2: "Keep" while the recording waits, and on day 29; record and file in both orders, the file whole, cut or not readable, an end at each step. "Keep" is shown only for a file that was read whole here. The flush in `kept/` fails though the bytes are visible, then a new start and 30 days: the plain file stays until a flush succeeded.
7. R2: "Keep" taken back, an end at each step, the removal refused for more than 30 days and tried again; the order overtaken by a new "Keep"; a database put back. The flush of the new plain place fails: the kept file stays.
8. R2: "Keep", taken back, "Keep" again over both computers, with late removals and an old wish: every later copy stays, and what is left over is only what is accepted.
9. A score and a "Keep" of the two computers in both orders, also with a failed assessment: both stay.
10. R2: the days: many passes on one date, a clock put forward by a year and back, a restart, 30 days of lines of the other computer, a new place, a new database.
11. R2: removal after 30 days with several plain files of one recording, with an intake or list that was not read to its end, a damaged current copy, an assessment still to come; scores stay.
12. R2, R3: a deletion that was confirmed, and before it a new "Keep", an unknown plain file, a newer record, a file that waits; the same between the removal of the first and of the second file.
13. Kept recordings gone: told once with their number, also over a new start; an incomplete list; taken back on the other computer; "Keep" again; found again and gone again; images and recordings in one sentence.
14. Playing while the file is removed: the answer that has begun is whole, a later request says "not there"; a locked file; a drive that hangs, while recording, saving and closing go on.
15. R4: a finished score, a newer record or a closing arrives while "Assess again" reads: nothing is sent.
16. R4: read-aloud without a key from the folder; several files for one request, the first damaged; none whole; an incomplete list; two clicks at once, also when the look-up of the second answers only after the first has its audio; the other service is not asked either; "Make it again": the exact number of calls each time.
17. Read-aloud that could not be brought waits, is counted and arrives; the page of the space, opened many times, changes nothing and opens no file.
18. A database built from the folder; another library and back; the old files untouched; no key, path or error text in any file of the folder.
19. Random orders of all steps, wishes and days mixed, with ends of the program at any of them, against a list of all recordings, wishes, days and removals that were allowed.

Faults for the fault check: the waiting copy removed before the flush of the folder; "Keep" shown by the name alone; a kept file removed by a computer that only read "no"; the days counted by the difference of two times; a removal with an incomplete list; the other service asked when the file cannot be read.
