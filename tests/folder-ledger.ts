import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { readdir, readFile, rm, rmdir, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import {
  createDiskFiles,
  type DiskStep,
  type FolderFiles,
  type PassReport
} from '../src/main/folder'
import {
  DAY,
  isOwnTemporary,
  isTemporary,
  PART,
  logFolderPattern,
  ProgramEnded,
  put,
  sumIsRight,
  type Computer,
  type Line,
  type NoteFile,
  type Tree
} from './folder-support'

// One folder (0136): the independent ledger of the generated test (folder-property.test.ts),
// the drive, and the wrapper around the files that puts the faults in and hears what the disk
// is asked.
//
// The ledger knows four things of each computer: what its user did there, which bytes its
// program was given by `read` before it went on, which bytes the disk confirmed after a flush,
// and what its folder and the drive held after each step. From these alone it says what must be there. It
// never takes the counts of a note, and no table of the program, as a reason for anything. It
// looks into the database only to see whether what must be there is there.
//
// Every text is written once, but for the ones written on purpose on both computers. So title
// and text together (the content) say which edit a file, a row or a note on the screen is.

// One act on a note: an edit, or a deletion for good. `line` holds this act and all acts it
// goes on from: an edit those of the text it changed, a deletion those of the text it saw.
export interface Step {
  readonly home: string // the note in which the user did it
  readonly by: string
  readonly content: string | null // null: deleted for good
  readonly line: ReadonlySet<Step>
  readonly floor: number // the latest time known on this computer before
}
interface Shown {
  readonly content: string
  readonly trashed: boolean
}
// One wording of a small record. Until its line is seen, the time of one's own is the one the
// clock of the design gives when the act is over (it began at `since`), and its change is not
// known.
interface Wording {
  readonly since: number
  time: number
  change: string | null
  readonly value: string
  readonly own: boolean
  readonly floor: number
}
// An input that this program does not understand yet.
interface Held {
  readonly key: string // 'note <id>' for all three lines and files of a note
  readonly raw: string
  readonly steps: readonly Step[]
  readonly apply: () => void
}
export interface View {
  readonly notes: ReadonlyMap<string, Shown>
  readonly records: ReadonlyMap<string, string>
}

// What goes wrong in one pass. Points are counted from 0: before and after each call, and each
// step on the disk.
export interface Plan {
  readonly full?: boolean
  readonly end?: number // the program ends at this point
  readonly stop?: boolean // it ends before its first write once something new was committed
  readonly locked?: (file: string) => boolean // cannot be opened, or a directory not listed
  readonly refused?: (file: string) => boolean // no write and no removal
  readonly unnamed?: (file: string) => boolean // written, but the renaming to this name is refused
  readonly flush?: { readonly step: DiskStep; readonly from: number } // fails there from the n-th on
  readonly unacknowledged?: number // after the n-th flush the database cannot be written
  readonly acts?: ReadonlyMap<number, () => void> // the user goes on meanwhile
  readonly moves?: ReadonlyMap<number, () => Promise<void>> // the drive too
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const contentOf = (title: string, text: string) => `${title}\n${text}`
const showing = (content: string) => content.replace('\n', ' / ')
const NOTE = /^Lingo Craft\/notes\/(?!index\/)([^/]+)\/[^/]+\.json$/
const LOG = new RegExp(`^${PART}/${logFolderPattern}/[^/]+[.]jsonl$`)
const MARKER = `${PART}/vault.json`
const CLOSE = 10 // milliseconds: one act may take several transactions, each with its own

// The ledger looks at every folder many times; without waiting that takes a third of the time.
function treeNow(root: string, prefix = '', result: Tree = new Map()): Tree {
  const entries = readdirSync(path.join(root, prefix), { withFileTypes: true })
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    const file = path.join(root, name)
    if (entry.isDirectory()) treeNow(root, name, result)
    else result.set(name, { bytes: readFileSync(file), modified: statSync(file).mtimeMs })
  }
  return result
}
type Whole = NoteFile & { readonly content: string }
const parsed = new Map<string, Whole | null>()
function wholeNote(raw: string, file: string): Whole | null {
  let note = parsed.get(raw)
  if (note === undefined) {
    note = null
    if (sumIsRight(raw)) {
      const found = JSON.parse(raw) as NoteFile
      const blocks = JSON.parse(found.body).document.content as { content?: { text?: string }[] }[]
      const text = blocks.flatMap((block) => block.content ?? []).map((inline) => inline.text ?? '')
      note = { ...found, content: contentOf(found.title, text.join('')) }
    }
    parsed.set(raw, note)
  }
  return note && NOTE.exec(file)?.[1] === note.id ? note : null
}
const wholeLines = (text: string) =>
  text
    .split('\n')
    .filter((raw) => raw && sumIsRight(raw))
    .map((raw) => ({ raw, line: JSON.parse(raw) as Line }))

// The records the ledger follows, by the name it gives each.
function keyOf({ kind, id, data }: Line): string {
  if (kind === 'review-settings') return kind
  return `${kind} ${kind === 'entry-save' ? data.entryId : id}`
}
function valueOf({ kind, deleted, data }: Line): string | null {
  if (kind === 'note') return String(data.trashed)
  if (
    ![
      ...['review-settings', 'word-example', 'entry-save', 'dictionary', 'language-entry'],
      ...['exercise', 'review-event', 'review-retraction']
    ].includes(kind)
  )
    return null
  if (deleted) return 'gone'
  if (kind === 'review-settings') return String(data.newLimit)
  if (kind === 'word-example') return String(data.ja)
  if (kind === 'dictionary') return JSON.stringify([data.title, data.trashedAt !== null])
  return 'there'
}
function needOf({ kind, data }: Line): string | null {
  if (kind === 'word-example' || kind === 'entry-save' || kind === 'exercise')
    return `language-entry ${data.entryId}`
  if (kind === 'review-event') return `exercise ${data.exerciseId}`
  if (kind === 'review-retraction') return `review-event ${data.eventId}`
  return null
}

// What one computer shows and holds. Only what the ledger demands is compared with it.
export function viewOf(computer: Computer): View {
  const records = new Map<string, string>()
  const all = (kind: string, sql: string) => {
    for (const { id, gone, value } of computer.sql<{ id: string; gone: number; value: unknown }>(
      sql
    ))
      records.set(id ? `${kind} ${id}` : kind, gone ? 'gone' : String(value))
  }
  all(
    'review-settings',
    `SELECT '' AS id, deleted AS gone, new_limit AS value FROM review_settings`
  )
  all('word-example', 'SELECT id, deleted AS gone, ja AS value FROM word_examples')
  all('entry-save', `SELECT entry_id AS id, deleted AS gone, 'there' AS value FROM entry_saves`)
  for (const kind of ['language-entry', 'exercise', 'review-event', 'review-retraction'])
    all(
      kind,
      `SELECT id, deleted AS gone, 'there' AS value FROM ${kind === 'language-entry' ? 'language_entries' : `${kind.replace('-', '_')}s`}`
    )
  for (const row of computer.sql<{
    id: string
    deleted: number
    title: string
    trashed_at: string | null
  }>('SELECT id, deleted, title, trashed_at FROM dictionaries'))
    records.set(
      `dictionary ${row.id}`,
      row.deleted ? 'gone' : JSON.stringify([row.title, row.trashed_at !== null])
    )
  return {
    notes: new Map(
      computer
        .notes()
        .map(({ id, title, text, trashed }) => [id, { content: contentOf(title, text), trashed }])
    ),
    records
  }
}

// Does `act` settle what `text` left in the note `shownIn`? In the note where it was written
// anything that goes on from it does, also in a note made of it. A note that was made of the
// text is a note like any other: there only what was done in it counts.
const settles = (act: Step, text: Step, shownIn: string) =>
  act !== text &&
  act.line.has(text) &&
  (text.home === shownIn ||
    [...act.line].some((one) => one !== text && one.home === shownIn && one.line.has(text)))

// --- the drive: a third folder -------------------------------------------------------

// It takes each change of a path by itself. Between it and each computer it knows what the two
// had in common last; whoever changed since gives the path to the other. A change beats a
// removal. If both changed, the drive keeps its own bytes under the name, and those of the
// computer lie beside them as a conflict copy.
export interface Carry {
  readonly on: Computer
  readonly file: string
}
export class Cloud {
  readonly files = new Map<string, { readonly bytes: Buffer; readonly modified: number }>()
  private readonly common = new Map<Computer, Map<string, string>>()
  // The drive itself lost or changed something since the ledger looked.
  harmed = false

  join(computer: Computer) {
    this.common.set(computer, new Map())
  }
  leave(computer: Computer) {
    this.common.delete(computer)
  }
  private hashOf = (file: string) => {
    const found = this.files.get(file)
    return found && sha256(found.bytes)
  }
  async pending(): Promise<Carry[]> {
    const waiting: Carry[] = []
    for (const [on, common] of this.common) {
      const local = treeNow(on.root)
      for (const file of [...new Set([...local.keys(), ...this.files.keys(), ...common.keys()])]) {
        if (isTemporary(file)) continue
        const [here, there] = [local.get(file), this.hashOf(file)]
        const hash = here && sha256(here.bytes)
        if (hash !== there) waiting.push({ on, file })
        else if (hash) common.set(file, hash)
        else common.delete(file)
      }
    }
    return waiting.sort((a, b) => (`${a.file} ${a.on.name}` < `${b.file} ${b.on.name}` ? -1 : 1))
  }
  async deliver(choose: (waiting: Carry[]) => readonly Carry[] = (waiting) => waiting) {
    const chosen = choose(await this.pending())
    for (const one of chosen) await this.carry(one)
    return chosen.length
  }
  private async carry({ on, file }: Carry) {
    const common = this.common.get(on)!
    const place = path.join(on.root, file)
    const bytes = await readFile(place).catch(() => null)
    const [here, there, last] = [
      bytes ? sha256(bytes) : undefined,
      this.hashOf(file),
      common.get(file)
    ]
    if (here === there) return
    if (bytes && here !== last && (there === last || !there)) {
      this.files.set(file, { bytes, modified: (await stat(place)).mtimeMs })
      common.set(file, here!)
      return
    }
    if (!bytes && last && there === last) {
      this.files.delete(file)
      common.delete(file)
      return
    }
    if (bytes && here !== last) {
      const { mtimeMs } = await stat(place)
      const beside = file.replace(/(\.[^./]+)$/, ` (conflicted copy ${here!.slice(0, 6)})$1`)
      await put(path.join(on.root, beside), bytes, new Date(mtimeMs))
    }
    await this.bring(on, file)
  }
  private async bring(on: Computer, file: string) {
    const [place, found] = [path.join(on.root, file), this.files.get(file)]
    if (found) {
      await put(place, found.bytes, new Date(found.modified))
      this.common.get(on)!.set(file, sha256(found.bytes))
      return
    }
    await rm(place)
    this.common.get(on)!.delete(file)
    // A folder that became empty goes too.
    for (let above = path.dirname(place); above !== on.root; above = path.dirname(above)) {
      if ((await readdir(above)).length) break
      await rmdir(above)
    }
  }
  // Something happens to one path, on the drive (it goes on to the computers as any change) or
  // only in the folder of one computer: there the drive brings its own state again some day.
  async harm(file: string, bytes: Uint8Array | null, modified: number, on?: Computer) {
    if (!on) {
      this.harmed = true
      if (bytes) this.files.set(file, { bytes: Buffer.from(bytes), modified })
      else this.files.delete(file)
      return
    }
    if (bytes) {
      await put(path.join(on.root, file), bytes, new Date(modified))
      this.common.get(on)!.set(file, sha256(Buffer.from(bytes)))
    } else {
      await rm(path.join(on.root, file))
      this.common.get(on)!.delete(file)
    }
  }
}

class Side {
  readonly knows = new Set<Step>()
  held: Held[] = []
  // Updated, and no pass has settled the saved inputs yet.
  releasing = false
  // Notes deleted for good, as far as a pass or the user has carried it out here.
  readonly final = new Set<string>()
  shown = new Map<string, Shown>()
  // What each note showed last, also one that is hidden now.
  readonly lastShown = new Map<string, string>()
  // Contents that this computer has shown in a note made of them, with the ids of these notes.
  readonly setAside = new Map<string, Set<string>>()
  // Contents of a note that were read whole, `<note id> <content>`.
  readonly read = new Set<string>()
  // The same of those whose flush was confirmed to this computer.
  readonly flushes = new Set<string>()
  // Saved here and not confirmed by a flush of this computer.
  readonly owes = new Map<string, Wording | string | null>()
  readonly wordings = new Map<string, Wording[]>()
  readonly needs = new Map<string, string>()
  last = 0
  tree: Tree = new Map()
  // Given to the program, which has not come back to the disk since.
  pending: { file: string; bytes: Uint8Array }[] = []
  readonly removable = new Set<string>()
  // What this program put under each name in this pass.
  readonly landed = new Map<string, Set<string>>()
  // Something new was committed in this pass; something was written; the way was barred.
  took = false
  wrote = false
  barred = false
  moved = false
  // Its own names with damaged bytes that a pass has met already.
  readonly damaged = new Set<string>()
  // Read since the last pass that came to its end.
  unsettled = false
  plan: Plan = {}
  points = 0
  lastPoints = 30
  flushed = 0
  steps = 0
  faults: string[] = []
  acted = false
  refusedOnce = false
  id = ''
  constructor(
    readonly computer: Computer,
    public understood: Readonly<Record<string, number>>,
    readonly between: (files: FolderFiles) => FolderFiles
  ) {}
  get name() {
    return this.computer.name
  }
  // While the first pass after an update is not through, it may have settled some of what was
  // held; from then on that counts as known wherever knowing it can excuse something.
  get known(): Step[] {
    const maybe = this.releasing ? this.held.flatMap(({ steps }) => steps) : []
    return [...new Set([...this.knows, ...maybe])]
  }
  old(kind: string, format = 1) {
    return (this.understood[kind] ?? Infinity) < format
  }
}

export class Ledger {
  readonly log: string[] = []
  readonly met = new Map<string, number>()
  view: (computer: Computer) => View = viewOf
  private readonly sides = new Map<Computer, Side>()
  // How many edits wrote this content, in the whole world.
  private readonly written = new Map<string, number>()
  // Of each note the one the user made that it goes back to.
  private readonly families = new Map<string, string>()
  // The bytes of each note file and each final line the first time they lay in a folder.
  private readonly files = new Map<string, { steps: readonly Step[]; origin: string }>()
  private readonly finals = new Map<string, Step>()
  private readonly lines = new Set<string>()
  // Every state of a data file that ever lay in a folder: the drive can bring it again.
  readonly archive: { file: string; bytes: Buffer; modified: number }[] = []
  private readonly archived = new Set<string>()
  // The computer that wrote first under a name of a note, and every whole text that ever lay
  // under it anywhere.
  private readonly owners = new Map<string, string>()
  private readonly ever = new Map<string, Set<string>>()
  // The texts the drive held, but for those it lost by itself; and every deletion for good.
  private had = new Set<Step>()
  private readonly deletions: Step[] = []
  readonly cloud = new Cloud()
  // Where the test hears each flush of the disk: the files flushed in the present call.
  synced: Set<string> | null = null
  private broken: string[] = []

  constructor(private readonly now: () => number) {}

  // --- what the test tells -----------------------------------------------------

  async add(
    computer: Computer,
    understood: Readonly<Record<string, number>> = {},
    between: (files: FolderFiles) => FolderFiles = (files) => files
  ) {
    const side = new Side(computer, understood, between)
    this.sides.set(computer, side)
    this.connect(side)
    this.snapshot(side)
  }
  private side(computer: Computer) {
    return this.sides.get(computer)!
  }
  private connect(side: Side) {
    const { computer } = side
    side.id = computer.id
    computer.files = side.between(this.around(side))
    computer.folder = computer.folderAt(computer.root, side.understood)
  }
  count(what: string) {
    this.met.set(what, (this.met.get(what) ?? 0) + 1)
  }
  private fault(side: Side, what: string) {
    side.faults.push(what)
    this.count(what)
  }
  say(what: string) {
    this.log.push(what)
  }
  private wrong(what: string) {
    this.broken.push(what)
  }
  // Told here and not where it is found, because the program may catch what is thrown there.
  tell() {
    if (!this.broken.length) return
    const [broken, steps] = [this.broken, this.log.slice(-40)]
    this.broken = []
    throw new Error(`${broken.join('\n')}\nThe last steps:\n${steps.join('\n')}`)
  }

  // --- the files, with the faults ------------------------------------------------

  private around(side: Side): FolderFiles {
    const { computer } = side
    const relative = (file: string) => path.relative(computer.root, file).split(path.sep).join('/')
    const failed = (code: string, file: string) => {
      side.faults.push(`${code} ${relative(file)}`)
      return Object.assign(new Error(`${code}: ${relative(file)} (test)`), { code })
    }
    // What the drive does now; it needs time, so a step on the disk leaves it to the next call.
    const waits: (() => Promise<void>)[] = []
    const reach = () => {
      if (computer.ended) throw new ProgramEnded()
      const point = side.points++
      if (side.plan.end === point) {
        this.fault(side, 'the program ended in a pass')
        computer.end()
      }
      const act = side.plan.acts?.get(point)
      if (act && !computer.refuse) {
        side.acted = true
        this.fault(side, 'a save during a pass')
        act()
      }
      const move = side.plan.moves?.get(point)
      if (move) waits.push(move)
    }
    const come = async (before: boolean) => {
      if (before) {
        // The program came back to the disk: what it was given is committed by now.
        computer.refuse = false
        this.commit(side)
      }
      reach()
      for (const next of waits.splice(0)) {
        this.fault(side, 'the drive during a pass')
        side.moved = true
        await next()
      }
    }
    const real = createDiskFiles((step, file) => {
      reach()
      const { flush } = side.plan
      if (flush?.step === step && side.steps++ >= flush.from) {
        this.fault(side, `a failure at ${step}`)
        throw failed('EIO', file)
      }
    })
    const acknowledged = () => {
      if (side.flushed++ !== side.plan.unacknowledged) return
      this.fault(side, 'a flush that cannot be acknowledged')
      side.refusedOnce = computer.refuse = true
    }
    const refusing = (file: string) => {
      this.synced?.clear()
      if (side.plan.stop && side.took && !side.wrote) {
        this.fault(side, 'the end between an input and its output')
        computer.end()
      }
      side.wrote = true
      if (!side.plan.refused?.(relative(file))) return
      this.count('a write that is refused')
      throw failed('EBUSY', file)
    }
    return {
      names: real.names,
      list: async (directory) => {
        await come(true)
        const name = `${relative(directory)}/`
        if (side.plan.locked?.(name)) {
          if (name === '/' || name === `${PART}/`) side.barred = true
          this.count('a path that cannot be opened')
          throw failed('EACCES', directory)
        }
        const entries = await real.list(directory)
        await come(false)
        return entries
      },
      read: async (file) => {
        await come(true)
        if (side.plan.locked?.(relative(file))) {
          if (relative(file) === MARKER) side.barred = true
          this.count('a path that cannot be opened')
          throw failed('EBUSY', file)
        }
        const bytes = await real.read(file)
        await come(false)
        side.pending.push({ file: relative(file), bytes })
        return bytes
      },
      append: async (file, bytes, inspect) => {
        await come(true)
        refusing(file)
        let agreed = true
        const length = await real.append(file, bytes, (actual) => {
          agreed = inspect(actual)
          return agreed
        })
        if (agreed) this.confirm(side, relative(file), bytes)
        acknowledged()
        await come(false)
        return length
      },
      writeNew: async (file, bytes) => {
        await come(true)
        refusing(file)
        if (relative(file) !== MARKER)
          this.wrong(`${side.name} wrote ${relative(file)} as if it were the marker`)
        await real.writeNew(file, bytes)
        await come(false)
      },
      replace: async (file, bytes, may) => {
        await come(true)
        refusing(file)
        const done = await real.replace(file, bytes, (actual) => {
          const allowed = may(actual)
          if (allowed) this.approve(side, relative(file), actual, bytes)
          return allowed
        })
        if (done) {
          this.confirm(side, relative(file), bytes)
          acknowledged()
        }
        await come(false)
        return done
      },
      remove: async (file, proof) => {
        await come(true)
        refusing(file)
        const reason = await this.whyNot(side, relative(file))
        await real.remove(file, proof)
        if (reason === null) side.removable.add(relative(file))
        else if (!existsSync(file)) this.wrong(`removal: ${relative(file)} went, ${reason}`)
        await come(false)
      }
    }
  }

  // Asked by the `rename` of the disk, which the test replaces.
  refusesRenaming(to: string): boolean {
    for (const side of this.sides.values()) {
      const file = path.relative(side.computer.root, to).split(path.sep).join('/')
      if (file.startsWith('..') || !side.plan.unnamed?.(file)) continue
      this.fault(side, 'a renaming that is refused')
      return true
    }
    return false
  }

  // --- what the program was given, and what the disk confirmed ------------------------

  private commit(side: Side) {
    for (const { file, bytes } of side.pending.splice(0)) {
      const text = Buffer.from(bytes).toString('utf8')
      if (NOTE.test(file)) this.takeNote(side, file, text)
      else if (LOG.test(file)) for (const one of wholeLines(text)) this.takeLine(side, one)
    }
  }
  private hold(side: Side, held: Held) {
    this.count('an input held for an update')
    if (!side.held.some(({ raw }) => raw === held.raw)) side.held.push(held)
  }
  private takeNote(side: Side, file: string, raw: string) {
    const note = wholeNote(raw, file)
    if (!note) return
    side.last = Math.max(side.last, Date.parse(note.savedAt), Date.parse(note.createdAt))
    const { steps, origin } = this.fileOf(side, note, raw)
    const apply = () => {
      for (const step of steps) side.knows.add(step)
    }
    if (steps.some((step) => !side.knows.has(step))) {
      side.unsettled = side.took = true
      const final = [...side.knows].filter((one) => one.content === null && one.home === note.id)
      if (final.length && !steps.some((step) => final.some(({ line }) => line.has(step))))
        this.count('an unseen text after a deletion')
    }
    side.read.add(`${note.id} ${note.content}`)
    // This very text came from another computer: this one owes it no more.
    if (origin !== side.name && side.owes.get(`text ${note.id}`) === note.content)
      side.owes.delete(`text ${note.id}`)
    if (side.old('note-file')) this.hold(side, { key: `note ${note.id}`, raw, steps, apply })
    else apply()
  }
  // Which edits a file holds: those that its writer knew when it first lay in a folder.
  private fileOf(side: Side, { id, content }: { id: string; content: string }, raw: string) {
    let found = this.files.get(raw)
    if (!found) {
      const known = side.known.filter((step) => step.content === content)
      const here = known.filter((step) => step.home === id)
      const steps = here.length ? here : known
      if (!steps.length)
        this.wrong(`${side.name} wrote a text nobody gave it into ${id}: ${showing(content)}`)
      this.files.set(raw, (found = { steps, origin: side.name }))
    }
    return found
  }
  private finalOf(side: Side, { id }: Line, raw: string): Step | undefined {
    let found = this.finals.get(raw)
    if (!found) {
      found = [...side.knows].find(
        (step) => step.content === null && step.home === id && step.by === side.name
      )
      if (found) this.finals.set(raw, found)
      else this.wrong(`${side.name} wrote a deletion for good that nobody made: ${id}`)
    }
    return found
  }
  private takeLine(side: Side, { raw, line }: { raw: string; line: Line }) {
    side.last = Math.max(side.last, Date.parse(line.time))
    if (line.kind === 'note-deletion') {
      const final = this.finalOf(side, line, raw)
      if (!final) return
      if (!side.knows.has(final)) {
        side.unsettled = side.took = true
        const shown = side.shown.get(line.id)?.content
        const seen = [...final.line].some(({ content }) => content === shown)
        if (shown !== undefined && !seen) this.count('a deletion after an unseen text')
      }
      const apply = () => void side.knows.add(final)
      if (side.old(line.kind))
        this.hold(side, { key: `note ${line.id}`, raw, steps: [final], apply })
      else apply()
      return
    }
    const value = valueOf(line)
    if (value === null) return
    if (line.kind === 'note') side.unsettled = true
    const apply = () => {
      const need = needOf(line)
      if (need) side.needs.set(keyOf(line), need)
      this.word(side, line, value)
    }
    if (side.old(line.kind, line.format))
      this.hold(side, {
        key: line.kind === 'note' ? `note ${line.id}` : keyOf(line),
        raw,
        steps: [],
        apply
      })
    else apply()
  }
  // One's own line says which time and change its wording got; any other is one more wording.
  private word(side: Side, line: Line, value: string) {
    const [key, time] = [keyOf(line), Date.parse(line.time)]
    side.last = Math.max(side.last, time)
    const list = side.wordings.get(key) ?? []
    side.wordings.set(key, list)
    if (list.some(({ change }) => change === line.change)) return
    const own = list.find(
      (one) =>
        one.own &&
        !one.change &&
        one.value === value &&
        time >= one.since &&
        time <= one.time + CLOSE
    )
    if (own) Object.assign(own, { time, change: line.change })
    else {
      side.took = true
      list.push({ since: time, time, change: line.change, value, own: false, floor: 0 })
    }
  }
  // The call came back: the lines and files that lie there now are flushed.
  private confirm(side: Side, file: string, bytes: Uint8Array) {
    const name = path.posix.basename(file)
    if (this.synced && ![...this.synced].some((one) => path.basename(one).includes(name)))
      this.wrong(`marks: ${side.name} came back from ${file} without a flush`)
    const text = Buffer.from(bytes).toString('utf8')
    const there = readFileSync(path.join(side.computer.root, file), 'utf8')
    if (NOTE.test(file)) {
      const note = wholeNote(text, file)
      if (!note || there !== text) return
      side.flushes.add(`${note.id} ${note.content}`)
      if (side.owes.get(`text ${note.id}`) === note.content) side.owes.delete(`text ${note.id}`)
    } else if (LOG.test(file)) {
      const lying = new Set(there.split('\n').slice(0, -1))
      for (const { raw, line } of wholeLines(text)) {
        if (!lying.has(raw)) continue
        const key = line.kind === 'note-deletion' ? `final ${line.id}` : `line ${keyOf(line)}`
        const owed = side.owes.get(key)
        if (owed === undefined) continue
        if (owed && typeof owed === 'object') {
          if (owed.value !== valueOf(line) || Date.parse(line.time) < owed.since) continue
          this.word(side, line, owed.value)
        }
        side.owes.delete(key)
      }
    }
  }

  // --- the folder after each step ---------------------------------------------------------

  private snapshot(side: Side, tree = treeNow(side.computer.root)) {
    side.tree = tree
    for (const [file, { bytes, modified }] of side.tree) {
      if (!NOTE.test(file) && !LOG.test(file)) continue
      const state = `${file}\n${bytes.toString('latin1')}`
      if (this.archived.has(state)) continue
      this.archived.add(state)
      this.archive.push({ file, bytes, modified })
      const raw = bytes.toString('utf8')
      if (wholeNote(raw, file)) this.ever.set(file, (this.ever.get(file) ?? new Set()).add(raw))
    }
  }
  // Compares the folder with what lay there after the last step. The drive and the test say
  // beforehand when they change something, so every difference is the program's.
  private async compare(side: Side, still = false) {
    const { computer, name, tree: before } = side
    const own = new RegExp(`^${PART}/${logFolderPattern}/[0-9]{4}-[0-9]{2}[.]${side.id}[.]jsonl$`)
    const after = treeNow(computer.root)
    for (const [file, was] of before) {
      const is = after.get(file)
      const data = NOTE.test(file) || LOG.test(file)
      const what = data ? 'a data file' : 'the user’s own material'
      if (!is) {
        if (still || !side.removable.has(file)) this.wrong(`${name} removed ${what}: ${file}`)
      } else if (!is.bytes.equals(was.bytes)) {
        const grown = own.test(file) && is.bytes.subarray(0, was.bytes.length)
        const landed = side.landed.get(file)?.has(is.bytes.toString('utf8'))
        if ((!landed && !(grown && grown.equals(was.bytes))) || still)
          this.wrong(`${name} changed ${what}: ${file}`)
      } else if (!data && !isTemporary(file) && is.modified !== was.modified)
        this.wrong(`${name} touched ${what}: ${file}`)
    }
    for (const [file, { bytes }] of after) {
      const was = before.get(file)
      if (was?.bytes.equals(bytes)) continue
      if (isTemporary(file) && file.startsWith(`${PART}/`)) {
        // By the clock of the test, so that the seed alone says when it is a day old.
        const at = new Date(this.now())
        if (!was) await utimes(path.join(computer.root, file), at, at)
        continue
      }
      const raw = bytes.toString('utf8')
      if (NOTE.test(file)) {
        const note = wholeNote(raw, file)
        if (!note) this.wrong(`${name} wrote a file that is not whole: ${file}`)
        else if (!was && !side.landed.get(file)?.has(raw))
          this.wrong(`${name} did not ask what lay under the name: ${file}`)
        else if (!this.files.has(raw)) {
          const [step, ...more] = this.fileOf(side, note, raw).steps
          if (step && !more.length && Date.parse(note.savedAt) <= step.floor)
            this.wrong(`${name}: ${showing(note.content)} is not later than what was there`)
        }
      } else if (own.test(file))
        for (const { raw: one, line } of wholeLines(raw)) {
          if (this.lines.has(one)) continue
          this.lines.add(one)
          if (line.kind === 'note-deletion') this.finalOf(side, line, one)
          const value = valueOf(line)
          if (value === null) continue
          const known = side.wordings.get(keyOf(line)) ?? []
          this.word(side, line, value)
          const mine = known.find(({ change, own }) => own && change === line.change)
          if (mine && mine.time <= mine.floor)
            this.wrong(`${name}: ${keyOf(line)} is not later than what was read before it`)
        }
      else if (!was) this.wrong(`${name} wrote a file that no rule names: ${file}`)
      if (still) this.wrong(`${name} wrote ${file} though the folder was not open to it`)
    }
    side.removable.clear()
    this.snapshot(side, after)
  }
  // The drive or the user does something in the folders, also in the middle of a pass.
  async outside(act: () => Promise<unknown>) {
    const open = [...this.sides.values()].filter(
      ({ computer }) => !this.lostComputers.has(computer)
    )
    for (const side of open) await this.compare(side)
    await act()
    for (const side of open) this.snapshot(side)
    this.lookAtDrive()
  }
  readonly lostComputers = new Set<Computer>()
  lose(computer: Computer) {
    computer.close()
    this.lostComputers.add(computer)
    this.cloud.leave(computer)
  }
  // Files that this computer wrote for notes, and the states they ever had.
  ownStates = (computer: Computer) =>
    this.archive.filter(({ file }) => this.owners.get(file) === computer.name)

  // --- the drive: L6 ---------------------------------------------------------------------

  private stepsIn = (raw: string, file: string): readonly Step[] =>
    wholeNote(raw, file) ? (this.files.get(raw)?.steps ?? []) : []
  private continues = (now: readonly Step[], old: Step) =>
    now.some((step) => step.line.has(old) || step.content === old.content)
  private deleted = (step: Step) => this.deletions.some(({ line }) => line.has(step))
  // What the programs do must not take the last whole text of a note from the drive, in
  // whatever order it receives their changes.
  private lookAtDrive() {
    const now = [...this.cloud.files].flatMap(([file, { bytes }]) =>
      NOTE.test(file) ? this.stepsIn(bytes.toString('utf8'), file) : []
    )
    if (this.cloud.harmed) this.had = new Set()
    this.cloud.harmed = false
    for (const step of now) this.had.add(step)
    for (const step of this.had)
      if (!this.deleted(step) && !this.continues(now, step))
        this.wrong(`L6: the drive held ${showing(step.content!)} and has nothing after it`)
  }
  // A database was built from the folder of the drive alone.
  recovers(computer: Computer) {
    const contents = new Set([...this.view(computer).notes.values()].map(({ content }) => content))
    const shown = [...this.side(computer).knows].filter(
      ({ content }) => content !== null && contents.has(content)
    )
    for (const step of this.had)
      if (!this.deleted(step) && !this.continues(shown, step))
        this.wrong(`L6: built from the drive, ${computer.name} lacks ${showing(step.content!)}`)
    this.count('a database from the drive')
    this.tell()
  }
  // The texts under this name that are not in the folder of `side`, with who holds them.
  private elsewhere(side: Side, file: string): (readonly [string, string])[] {
    const drive = this.cloud.files.get(file)
    return [
      ...(drive ? [['the drive', drive.bytes.toString('utf8')] as const] : []),
      ...[...this.sides.values()].flatMap((other) => {
        const held = other !== side && !this.lostComputers.has(other.computer)
        const found = held && other.tree.get(file)
        return found ? [[other.name, found.bytes.toString('utf8')] as const] : []
      }),
      ...[...(this.ever.get(file) ?? [])].map((raw) => ['once somebody', raw] as const)
    ]
  }
  // The program is about to put these bytes under this name.
  private approve(side: Side, file: string, actual: Uint8Array | null, bytes: Uint8Array) {
    const raw = Buffer.from(bytes).toString('utf8')
    const there = actual && Buffer.from(actual).toString('utf8')
    side.landed.set(file, (side.landed.get(file) ?? new Set()).add(raw))
    if (there === raw) return
    const reasons: string[] = []
    const note = wholeNote(raw, file)
    if (!note) reasons.push('which is not a whole text of this note')
    const steps = note ? this.fileOf(side, note, raw).steps : []
    if (note && !side.releasing && side.held.some(({ key }) => key === `note ${note.id}`))
      reasons.push('while a newer input holds the note')
    const owner = this.owners.get(file)
    if (owner ? owner !== side.name : there !== null)
      reasons.push('a name this database did not begin')
    if (there !== null && !wholeNote(there, file)) reasons.push('where damaged bytes lie')
    const held = there === null ? [] : [[`the folder of ${side.name}`, there] as const]
    for (const [who, text] of [...held, ...this.elsewhere(side, file)])
      for (const step of this.stepsIn(text, file))
        if (!this.continues(steps, step)) reasons.push(`where ${who} has ${showing(step.content!)}`)
    if (reasons.length)
      this.wrong(
        `replacement: ${side.name} puts ${showing(note?.content ?? raw.slice(0, 40))} under ${file}, ${[...new Set(reasons)].join(', ')}`
      )
    if (!owner) this.owners.set(file, side.name)
    else this.count(there === null ? 'a used name where nothing lies' : 'a text replaced')
  }

  // --- may this file go? ------------------------------------------------------------------

  // Judged directly before the call, from the folders as they are then. Null: it may.
  private async whyNot(side: Side, file: string): Promise<string | null> {
    const { computer } = side
    if (isTemporary(file)) {
      if (!isOwnTemporary(file)) return 'which is no name the program gives'
      const { mtimeMs } = await stat(path.join(computer.root, file))
      return mtimeMs < computer.now().getTime() - DAY ? null : 'which may be under way'
    }
    if (!NOTE.test(file)) return 'which no rule lets go'
    const tree = treeNow(computer.root)
    const raw = tree.get(file)?.bytes.toString('utf8') ?? ''
    const note = wholeNote(raw, file)
    if (!note) return 'which is damaged'
    const reasons: string[] = []
    if (this.owners.get(file) !== side.name) reasons.push('which this database did not write')
    if (!side.releasing && this.isHeld(side, note.id))
      reasons.push('while a newer input holds its note')
    // The deletions whose line lies in the folder now, and is flushed if it is one's own.
    const finals: Step[] = []
    for (const [other, { bytes }] of tree)
      if (LOG.test(other))
        for (const { raw: one, line } of wholeLines(bytes.toString('utf8'))) {
          if (line.kind !== 'note-deletion') continue
          const final = this.finalOf(side, line, one)
          if (final && side.known.includes(final) && !side.owes.has(`final ${final.home}`))
            finals.push(final)
        }
    const { steps } = this.fileOf(side, note, raw)
    const here = steps.map((step) => ['its folder', step] as const)
    const away = this.elsewhere(side, file).flatMap(([who, text]) =>
      this.stepsIn(text, file).map((step) => [who, step] as const)
    )
    for (const [who, step] of [...here, ...away])
      if (!finals.some((final) => final.line.has(step) && final.home === note.id))
        reasons.push(
          finals.some((final) => settles(final, step, note.id))
            ? `though only the deletion of a note made from it saw ${showing(step.content!)} (${who})`
            : `though no deletion in the folder saw ${showing(step.content!)} (${who})`
        )
    // Every note made from it must be safe before.
    for (const [id, { content }] of this.view(computer).notes) {
      const version = `${id} ${content}`
      if (id === note.id || side.read.has(version) || side.flushes.has(version)) continue
      const made = side.known.some(
        (step) => step.content === content && [...step.line].some(({ home }) => home === note.id)
      )
      if (made) reasons.push(`while ${showing(content)}, made from it, waits`)
    }
    if (!reasons.length) this.count('a file removed after its deletion')
    return reasons.length ? [...new Set(reasons)].join(', ') : null
  }

  // --- what must be there -------------------------------------------------------------------

  private family = (id: string) => this.families.get(id) ?? id
  private isHeld(side: Side, id: string) {
    return side.held.some(
      ({ key }) => key.startsWith('note ') && this.family(key.slice(5)) === this.family(id)
    )
  }
  // The wording that counts; null while two are too close to be told apart.
  private winner(side: Side, key: string): Wording | null {
    const list = [...side.wordings.get(key)!].sort(
      (a, b) => b.time - a.time || ((b.change ?? '') > (a.change ?? '') ? 1 : -1)
    )
    // An exercise is kept as it was asked first.
    if (key.startsWith('exercise ')) return list[list.length - 1]
    const gone = key.startsWith('dictionary ') && list.find(({ value }) => value === 'gone')
    if (gone) return gone
    const [first, second] = list
    if (
      second &&
      second.value !== first.value &&
      first.time - second.time <= CLOSE &&
      (!first.change || !second.change)
    )
      return null
    return first
  }
  private usable(side: Side, key: string): boolean {
    const need = side.needs.get(key)
    return !need || (side.wordings.has(need) && this.usable(side, need))
  }
  // Everything the database keeps for later, as text.
  private retained({ computer }: Side): string[] {
    const texts: string[] = []
    for (const { name } of computer.sql<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name IN ('folder_inputs', 'folder_newer', 'folder_rows')`
    ))
      for (const row of computer.sql(
        `SELECT * FROM ${name}${name === 'folder_rows' ? ' WHERE waiting = 1' : ''}`
      ))
        texts.push(
          Object.values(row)
            .map((value) =>
              value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : String(value)
            )
            .join('\n')
        )
    return texts
  }

  // Looks at one computer. `settled`: a pass came to its end since anything was read.
  look(computer: Computer, settled = false) {
    const side = this.side(computer)
    const { name } = side
    const { notes, records } = this.view(computer)
    const { known } = side
    const finals = [...side.knows].filter((step) => step.content === null)
    const contents = new Set([...notes.values()].map(({ content }) => content))

    for (const [id, { content }] of notes) {
      const steps = known.filter((step) => step.content === content)
      if (!steps.length) {
        this.wrong(`${name} shows a text that never came here, in ${id}: ${showing(content)}`)
        continue
      }
      if (!this.families.has(id)) {
        this.families.set(id, this.family(steps[0].home))
        this.count('a note made of another text')
        const [step] = steps
        if (this.written.get(content) === 1 && finals.some((final) => final.line.has(step)))
          this.wrong(`L4: ${name} made a note of a text deleted for good: ${showing(content)}`)
      }
      if (steps.every((step) => step.home !== id))
        side.setAside.set(content, (side.setAside.get(content) ?? new Set()).add(id))
      const version = `${id} ${content}`
      if (
        side.shown.get(id)?.content !== content &&
        !side.read.has(version) &&
        !side.flushes.has(version)
      )
        side.owes.set(`text ${id}`, content)
      if (side.final.has(id))
        this.wrong(`L4: ${name} shows ${id} again, deleted for good: ${showing(content)}`)
    }
    // A text leaves its note only for one that goes on from it, by a deletion that saw it, or
    // into a note of its own.
    for (const [id, { content }] of side.shown) {
      if (notes.get(id)?.content === content) continue
      const steps = known.filter((step) => step.content === content)
      if (
        !steps.some((step) => known.some((act) => settles(act, step, id))) &&
        !(contents.has(content) && steps.some((step) => step.home === id))
      )
        this.wrong(`L1: ${name} lost ${showing(content)}, which ${id} showed`)
    }
    // Every text that was saved or read here and that nothing known here settled.
    let retained: string[] | null = null
    for (const step of side.knows) {
      if (step.content === null || contents.has(step.content)) continue
      if (known.some((act) => act !== step && act.line.has(step))) continue
      const parts = step.content.split('\n')
      if (settled && !this.isHeld(side, step.home))
        this.wrong(`L1: ${name} read ${showing(step.content)} and a pass did not settle it`)
      else if (
        !(retained ??= this.retained(side)).some((row) => parts.every((part) => row.includes(part)))
      )
        this.wrong(`L1: ${name} read ${showing(step.content)} and keeps it nowhere`)
    }
    if (!side.releasing)
      for (const { raw, key } of side.held) {
        const inside = JSON.stringify(raw).slice(1, -1)
        if (
          !(retained ??= this.retained(side)).some(
            (row) => row.includes(raw) || row.includes(inside)
          )
        )
          this.wrong(`T7: ${name} does not keep the newer input of ${key} byte for byte`)
      }
    if (settled)
      for (const { home } of finals) {
        if (this.isHeld(side, home)) continue
        if (notes.has(home)) this.wrong(`L4: ${name} still shows ${home}, deleted for good`)
        side.final.add(home)
      }
    for (const key of side.wordings.keys()) {
      const [kind, id] = key.split(' ')
      const winner = this.winner(side, key)
      if (!winner || side.held.some((held) => held.key === key)) continue
      if (kind === 'note') {
        const shown = notes.get(id)
        if (settled && shown && !this.isHeld(side, id) && String(shown.trashed) !== winner.value)
          this.wrong(`records: ${name}: is ${id} in the trash? It should be ${winner.value}`)
      } else if (this.usable(side, key) && records.get(key) !== winner.value)
        this.wrong(`records: ${name}: ${key} is ${records.get(key)}, not ${winner.value}`)
    }
    if (settled) {
      for (const [id, { trashed }] of notes)
        if (trashed && !side.wordings.has(`note ${id}`) && !this.isHeld(side, id))
          this.wrong(`records: ${name}: nobody put ${id} into the trash`)
      side.unsettled = false
    }
    this.show(side, notes)
  }
  private show(side: Side, notes: ReadonlyMap<string, Shown>) {
    side.shown = new Map(notes)
    for (const [id, { content }] of notes) side.lastShown.set(id, content)
  }
  // What was saved here, counts here now, and no flush of this computer has confirmed.
  private owing(side: Side): string[] {
    return [...side.owes].flatMap(([key, owed]) => {
      const [what, ...rest] = key.split(' ')
      const id = rest.join(' ')
      if (what === 'text') return side.shown.get(id)?.content === owed ? [key] : []
      if (what === 'final') return [key]
      if (id.startsWith('note ') && !side.shown.has(id.slice(5))) return []
      const winner = this.winner(side, id)
      return winner && winner === owed ? [key] : []
    })
  }

  // --- a pass, a restart, an update -----------------------------------------------------------

  async pass(computer: Computer, plan: Plan = {}): Promise<PassReport | null> {
    const side = this.side(computer)
    Object.assign(side, { plan, points: 0, flushed: 0, steps: 0 })
    Object.assign(side, { faults: [], acted: false, refusedOnce: false })
    Object.assign(side, { took: false, wrote: false, barred: false, moved: false })
    side.landed.clear()
    let report: PassReport | null = null
    try {
      report = await computer.folder.pass(plan.full ? { full: true } : undefined)
    } catch (error) {
      if (!computer.ended && !side.refusedOnce)
        this.wrong(
          `${side.name}: a pass ended with ${error instanceof Error ? error.stack : error}`
        )
    }
    const { points, faults } = side
    side.plan = {}
    computer.refuse = false
    this.say(
      `${side.name}: pass${plan.full ? ', full' : ''}: ${report ? `${report.state}, ${report.waiting} waiting` : 'it did not come to its end'}${faults.length ? `; ${[...new Set(faults)].join(', ')}` : ''}`
    )
    if (computer.ended) {
      side.pending = []
      await this.compare(side)
      await this.reopen(side)
    } else {
      side.lastPoints = Math.max(8, points)
      this.commit(side)
      await this.compare(side, !!report && report.state !== 'ours')
    }
    const ours = report?.state === 'ours'
    // What the drive brought in the middle may be read late, and is settled by the next pass.
    const settled = ours && !side.moved
    if (ours && side.releasing) {
      for (const { apply } of side.held.splice(0)) apply()
      side.releasing = false
    }
    this.look(computer, settled)
    if (report && side.barred && report.state !== 'unreadable')
      this.wrong(`${side.name}: the marker cannot be reached, and the pass says ${report.state}`)
    if (report && !side.acted) {
      const owing = this.owing(side)
      if (report.waiting < owing.length)
        this.wrong(
          `marks: ${side.name} says ${report.waiting} wait, but no flush confirmed ${owing.join(', ')}`
        )
      if (settled && !faults.length && !report.skipped.some(({ reason }) => reason === 'unopened'))
        this.whole(side, report)
    }
    this.tell()
    return report
  }
  // A pass without any fault: nothing waits, and every gap in the folder is filled.
  private whole(side: Side, report: PassReport) {
    const { name } = side
    this.count('a pass without a fault')
    const lying = new Set<string>()
    const lines = new Map<string, Line[]>()
    const finals = new Set<Step>()
    for (const [file, { bytes }] of side.tree) {
      const raw = bytes.toString('utf8')
      if (NOTE.test(file)) {
        const note = wholeNote(raw, file)
        if (note) lying.add(`${note.id} ${note.content}`)
      } else if (LOG.test(file))
        for (const { raw: one, line } of wholeLines(raw)) {
          if (this.finals.has(one)) finals.add(this.finals.get(one)!)
          lines.set(keyOf(line), [...(lines.get(keyOf(line)) ?? []), line])
        }
    }
    // Damaged bytes under its own name send a text to a new name, and that in the next pass.
    const late = new Set<string>()
    for (const [file, { bytes }] of side.tree) {
      const own = NOTE.test(file) && this.owners.get(file) === name
      if (!own || side.damaged.has(file) || wholeNote(bytes.toString('utf8'), file)) continue
      side.damaged.add(file)
      late.add(NOTE.exec(file)![1])
    }
    if (!side.held.length && report.waiting > late.size)
      this.wrong(`marks: ${name}: ${report.waiting} wait after a pass without a fault`)
    for (const [id, { content }] of side.shown)
      if (!this.isHeld(side, id) && !late.has(id) && !lying.has(`${id} ${content}`))
        this.wrong(`L1: ${name}: no file holds ${showing(content)} of ${id} after a whole pass`)
    for (const step of side.knows)
      if (step.content === null && !finals.has(step) && !this.isHeld(side, step.home))
        this.wrong(`L4: ${name}: the deletion of ${step.home} is in no file after a whole pass`)
    for (const key of side.wordings.keys()) {
      const winner = this.winner(side, key)
      if (!winner || !this.usable(side, key) || side.held.some((held) => held.key === key)) continue
      if (key.startsWith('note ')) {
        const id = key.slice(5)
        if (!side.shown.has(id) || this.isHeld(side, id)) continue
      }
      if (
        !(lines.get(key) ?? []).some(
          (line) =>
            valueOf(line) === winner.value && (!winner.change || line.change === winner.change)
        )
      )
        this.wrong(`records: ${name}: no line holds ${key} = ${winner.value} after a whole pass`)
    }
  }
  private async reopen(side: Side) {
    await side.computer.open(side.understood)
    this.connect(side)
  }
  async restart(computer: Computer, update = false) {
    const side = this.side(computer)
    computer.close()
    if (update && Object.keys(side.understood).length) {
      side.understood = {}
      side.releasing = side.held.length > 0
      this.count('an update')
    }
    await this.reopen(side)
    this.say(`${side.name}: ${update ? 'update' : 'restart'}`)
    this.look(computer)
    this.tell()
  }
  // Does this computer have an edit with this content?
  knowsText = (computer: Computer, title: string, text: string) =>
    [...this.side(computer).knows].some(({ content }) => content === contentOf(title, text))
  pointsOf = (computer: Computer) => this.side(computer).lastPoints
  holds = (computer: Computer, id: string) => this.isHeld(this.side(computer), id)
  knowsKind = (computer: Computer, kind: string) => !this.side(computer).old(kind)

  // --- what the user does -----------------------------------------------------------------------

  // The act happens in one moment. Everything it does not name stays as it is on the screen.
  private act<T>(
    computer: Computer,
    id: string | null,
    run: () => T
  ): { readonly side: Side; readonly result: T | null; readonly after: View } {
    const side = this.side(computer)
    this.look(computer)
    const before = this.view(computer)
    const newer = (error: unknown) => (error as { code?: string }).code === 'record_newer'
    let result: T | null = null
    computer.failures.length = 0
    try {
      result = run()
    } catch (error) {
      if (!newer(error)) throw error
    }
    // The app may pass the reason on or put it into other words; the database gave it.
    if (computer.failures.some(newer)) {
      result = null
      this.count('a change refused for a newer input')
      const reason =
        id === null ? side.held.some(({ key }) => !key.startsWith('note ')) : this.isHeld(side, id)
      if (!reason) this.wrong(`T7: ${side.name}: refused, and nothing newer is there: ${id}`)
    }
    const after = this.view(computer)
    const ids = new Set([...before.notes.keys(), ...after.notes.keys()])
    for (const one of ids)
      if (
        one !== id &&
        !(id === null && !before.notes.has(one)) &&
        JSON.stringify(before.notes.get(one)) !== JSON.stringify(after.notes.get(one))
      )
        this.wrong(`L1: ${side.name}: an act on ${id} changed ${one}`)
    return { side, result, after }
  }
  private changeable(side: Side, id: string) {
    if (!side.releasing && side.held.some(({ key }) => key === `note ${id}`))
      this.wrong(`T7: ${side.name}: ${id} was changed though a newer input holds it`)
  }
  private stamp(side: Side, began = Infinity) {
    const floor = side.last
    side.last = Math.max(side.computer.now().getTime(), floor + 1)
    return { floor, since: Math.min(Math.max(began, floor + 1), side.last), time: side.last }
  }
  private record(side: Side, step: Omit<Step, 'line'>, from: string | null, after: View) {
    const known = side.known.filter((one) => from !== null && one.content === from)
    const here = known.filter(({ home }) => home === step.home)
    const line = new Set((here.length ? here : known).flatMap((one) => [...one.line]))
    const done: Step = { ...step, line }
    line.add(done)
    side.knows.add(done)
    if (step.content !== null) {
      this.written.set(step.content, (this.written.get(step.content) ?? 0) + 1)
      side.owes.set(`text ${step.home}`, step.content)
    }
    this.show(side, after.notes)
    return done
  }
  create(computer: Computer, title: string, text: string): string {
    const {
      side,
      result: id,
      after
    } = this.act(computer, null, () => {
      return computer.createNote(title, text)
    })
    const content = contentOf(title, text)
    if (!id || after.notes.get(id)?.content !== content) {
      this.wrong(`L1: ${side.name}: a new note is not there: ${showing(content)}`)
      return ''
    }
    this.families.set(id, id)
    const { floor } = this.stamp(side)
    this.record(side, { home: id, by: side.name, content, floor }, null, after)
    this.say(`${side.name}: + ${id.slice(0, 4)} ${showing(content)}`)
    return id
  }
  // `revision`: of a page that was open for a while. It may be refused; then nothing changed.
  edit(
    computer: Computer,
    id: string,
    part: 'title' | 'body',
    value: string,
    json: string,
    revision?: string
  ): boolean {
    this.look(computer)
    const from = this.side(computer).lastShown.get(id)
    const { side, result, after } = this.act(computer, id, () =>
      computer.submit('notes.update', {
        noteId: id,
        changes:
          part === 'title'
            ? {
                title: {
                  expectedRevision: revision ?? computer.noteNow(id).note.titleRevision,
                  value
                }
              }
            : {
                body: { expectedRevision: revision ?? computer.noteNow(id).note.bodyRevision, json }
              }
      })
    )
    const kind = result?.kind ?? 'newer'
    this.say(`${side.name}: ${id.slice(0, 4)} ${showing(from ?? '')} -> ${value}: ${kind}`)
    if (kind !== 'committed') {
      if (kind !== 'newer' && !revision)
        this.wrong(`L1: ${side.name}: an edit of ${id} was refused: ${JSON.stringify(result)}`)
      return false
    }
    this.changeable(side, id)
    const [title, text] = (from ?? '\n').split('\n')
    const content = part === 'title' ? contentOf(value, text) : contentOf(title, value)
    if (after.notes.get(id)?.content !== content)
      this.wrong(`L1: ${side.name}: ${id} does not show what was saved: ${showing(content)}`)
    const { floor } = this.stamp(side)
    this.record(side, { home: id, by: side.name, content, floor }, from ?? null, after)
    return true
  }
  life(computer: Computer, id: string, trashed: boolean) {
    const { side, result, after } = this.act(computer, id, () => computer.tryLife(id, trashed))
    this.say(
      `${side.name}: ${trashed ? 'trash' : 'restore'} ${id.slice(0, 4)}: ${result ? result.ok : 'newer'}`
    )
    if (!result) return
    if (!result.ok) {
      if (!side.unsettled) this.wrong(`${side.name}: ${id}: ${JSON.stringify(result)}`)
      return
    }
    this.changeable(side, id)
    if (after.notes.get(id)?.trashed !== trashed)
      this.wrong(`records: ${side.name}: ${id} is not ${trashed ? 'in the trash' : 'restored'}`)
    this.own(side, `note ${id}`, String(trashed))
    this.show(side, after.notes)
  }
  purge(computer: Computer, id: string) {
    this.look(computer)
    const from = this.side(computer).shown.get(id)!.content
    const { side, result, after } = this.act(computer, id, () => computer.tryPurge(id))
    this.say(
      `${side.name}: delete ${id.slice(0, 4)} ${showing(from)} for good: ${result ? result.ok : 'newer'}`
    )
    if (!result) return
    if (!result.ok) {
      if (!side.unsettled) this.wrong(`${side.name}: ${id}: ${JSON.stringify(result)}`)
      return
    }
    this.changeable(side, id)
    this.count('a deletion for good')
    if (after.notes.has(id)) this.wrong(`L4: ${side.name}: ${id} is still there`)
    side.owes.set(`final ${id}`, null)
    side.final.add(id)
    const { floor } = this.stamp(side)
    this.deletions.push(
      this.record(side, { home: id, by: side.name, content: null, floor }, from, after)
    )
  }
  private own(side: Side, key: string, value: string, at = this.stamp(side)) {
    const wording: Wording = { ...at, change: null, value, own: true }
    side.wordings.set(key, [...(side.wordings.get(key) ?? []), wording])
    side.owes.set(`line ${key}`, wording)
  }
  // A small thing; `run` returns what must be true of the records now. What else changed with
  // it (an exercise, an undo) is taken as it is seen.
  small(computer: Computer, what: string, run: () => Record<string, string>) {
    const [before, began] = [this.view(computer).records, computer.now().getTime()]
    const { side, result, after } = this.act(computer, null, run)
    this.say(`${side.name}: ${what}`)
    for (const [key, value] of Object.entries(result ?? {}))
      if (after.records.get(key) !== value)
        this.wrong(`records: ${side.name}: ${key} is ${after.records.get(key)}, not ${value}`)
    const changed = [...after.records].filter(([key, value]) => before.get(key) !== value)
    if (!changed.length) return
    const at = this.stamp(side, began)
    for (const [key, value] of changed) this.own(side, key, value, at)
  }
}
