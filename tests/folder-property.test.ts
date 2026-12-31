import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import fsPromises, { open, readFile, rename, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import type { DiskStep, FolderFiles } from '../src/main/folder'
import {
  bodyOf,
  DAY,
  lineText,
  PART,
  pick,
  put,
  randomFrom,
  sameEverywhere,
  shuffled,
  uuidFrom,
  withWorld,
  type Computer,
  type Random,
  type World
} from './folder-support'
import { Ledger, viewOf, type Carry, type Plan } from './folder-ledger'

// One folder (0136), package 1a: the generated test with combined faults (one-folder.md). Two
// real databases, each with a folder of its own, and the drive as a third folder between them;
// a user who writes on both; a drive that takes and brings each change by itself in any order,
// loses, cuts, doubles and replaces files; and a disk, a database and a program that fail at
// any point. An independent ledger (folder-ledger.ts) says after each step what must be there.
// Now and then a database is built from what the drive holds at that moment. In half of the
// runs one computer is lost on the way, and sometimes a new one takes its place. At the end all
// is repaired, updated and delivered: the passes come to rest, every computer that is left and
// a database built from its folder show the same, and one more pass reads and writes nothing.
//
// FOLDER_SEED=<the seed a failure names> repeats one run. FOLDER_RUNS sets how many seeds are
// tried, FOLDER_SHARE=2/4 takes the second quarter of them, for several processes. The seed
// fixes the acts, the faults, the order of the drive, the clocks and every id, also those the
// program makes by itself: names of files, and with them their order, hang on these.

const RUNS = Number(process.env.FOLDER_RUNS ?? 30)
const [SHARE, SHARES] = (process.env.FOLDER_SHARE ?? '1/1').split('/').map(Number)
const seeds = process.env.FOLDER_SEED
  ? [Number(process.env.FOLDER_SEED)]
  : Array.from({ length: RUNS }, (_, index) => index + 1).filter(
      (seed) => Math.floor(((seed - 1) * SHARES) / RUNS) === SHARE - 1
    )

// What an older program on the second computer does not understand; it is updated on the way.
const OLDER: readonly Readonly<Record<string, number>>[] = [
  { 'note-deletion': 0 },
  { note: 0, 'note-deletion': 0 },
  { 'note-file': 0, 'note-deletion': 0 },
  { 'word-example': 0, 'review-settings': 0 }
]
const STRANGERS = [
  '本.pdf',
  '音声/第一課.mp3',
  `${PART}/read me.txt`,
  `${PART}/.~draft.tmp`,
  `${PART}/notes/mine.txt`,
  `${PART}/records/mine.txt`,
  // The folder of another library.
  `${PART}/00000000-0000-4000-a000-0000000000b0/notes/mine.txt`
]
const STRANGERS_WITHIN = [
  'read me.txt',
  '.~draft.tmp',
  'images/x.png',
  'notes/mine.txt',
  'records/mine.txt'
]
const noteOf = (file: string) => /^Lingo Craft\/[^/]+\/notes\/([^/]+)\/[^/]+\.json$/.exec(file)?.[1]
const isData = (file: string) => /^Lingo Craft\/[^/]+\/(notes|records)\/.+\/.+\.jsonl?$/.test(file)

const weighted = <T>(random: Random, list: readonly (readonly [number, T])[]): T => {
  let left = random() * list.reduce((sum, [weight]) => sum + weight, 0)
  return (list.find(([weight]) => (left -= weight) < 0) ?? list[list.length - 1])[1]
}

class Run {
  readonly random: Random
  a!: Computer
  b!: Computer
  both: readonly Computer[] = []
  private built = 0
  private library = ''
  // Paths of one computer that the drive never takes, until all is repaired.
  private stuck: (carry: Carry) => boolean = () => false
  private texts = 0
  private titles = 0
  // Pages that stay open while things arrive.
  private pages: { on: Computer; id: string; revision: string }[] = []

  constructor(
    readonly world: World,
    readonly seed: number,
    readonly ledger: Ledger
  ) {
    this.random = randomFrom(seed ^ 0x2545f491)
  }
  private chance = (share: number) => this.random() < share

  async begin() {
    const { world, ledger, random } = this
    this.a = await world.computer('A')
    this.library = this.a.libraryId
    for (const name of [...STRANGERS, ...STRANGERS_WITHIN.map((name) => this.a.place(name))])
      await put(path.join(this.a.root, name), `mine: ${name}`, new Date('2020-02-02T02:02:02Z'))
    await ledger.add(this.a)
    for (let count = 0; count < 2; count++) this.create(this.a)
    this.word(this.a, 0)
    await ledger.pass(this.a)
    const older = this.seed % 3 === 0 ? OLDER[(this.seed / 3) % OLDER.length] : {}
    this.b = await world.join(this.a, 'B', { understood: older })
    await ledger.add(this.b, older)
    this.both = [this.a, this.b]
    for (const computer of this.both) ledger.cloud.join(computer)
    await ledger.outside(() => ledger.cloud.deliver())
    if (this.chance(0.3)) {
      const [on, some] = [pick(random, this.both), this.share()]
      this.stuck = (carry) => carry.on === on && some(carry.file)
    }
    ledger.say(`B understands ${Object.keys(older).length ? JSON.stringify(older) : 'all'}`)
    // In every fifth run one clock is wrong, sometimes by a year.
    if (this.seed % 5 === 0) this.b.skew = pick(random, [-365 * DAY, -3_600_000, 3_600_000])
    await ledger.pass(this.b)
  }

  // --- the user ---------------------------------------------------------------

  private newText = () => `本文 ${++this.texts}。`
  // Mostly one of the first two notes, the same on both computers, so that both often go on
  // from one text.
  private some(on: Computer, trashed: boolean) {
    const notes = on.notes().filter((note) => note.trashed === trashed)
    if (!notes.length) return null
    // Often one that must not be changed, because of an input this program does not know.
    const held = notes.filter(({ id }) => this.ledger.holds(on, id))
    if (held.length && this.chance(0.6)) return pick(this.random, held)
    return pick(this.random, this.chance(0.7) ? notes.slice(0, 2) : notes)
  }
  private write(on: Computer, id: string, text: string, revision?: string) {
    return this.ledger.edit(on, id, 'body', text, bodyOf(text), revision)
  }
  private create(on: Computer) {
    this.ledger.create(on, `題 ${++this.titles}番`, this.newText())
  }
  private readonly acts: Readonly<Record<string, (on: Computer) => void>> = {
    edit: (on) => {
      const note = this.some(on, false)
      if (note) this.write(on, note.id, this.newText())
    },
    create: (on) => this.create(on),
    rename: (on) => {
      const note = this.some(on, false)
      if (note) this.ledger.edit(on, note.id, 'title', `題 ${++this.titles}番`, '')
    },
    // The same words on both computers, each written by itself.
    twin: (on) => {
      const other = this.both.find((computer) => computer !== on)
      const note = this.some(on, false)
      const theirs = other && note && this.shownBy(other, note.id)
      if (!theirs || !note || theirs.title !== note.title) return
      if (!this.ledger.knowsText(on, theirs.title, theirs.text)) {
        this.ledger.count('equal texts')
        this.write(on, note.id, theirs.text)
      }
    },
    // The text of a second note is copied into the first.
    paste: (on) => {
      const notes = on.notes()
      const pairs = notes.flatMap((one) =>
        notes
          .filter(
            ({ id, title, text }) => id !== one.id && title === one.title && text !== one.text
          )
          .map(({ text }) => ({ one, text }))
      )
      const pair = pairs.length ? pick(this.random, pairs) : null
      if (pair && !pair.one.trashed) this.write(on, pair.one.id, pair.text)
    },
    trash: (on) => {
      const note = this.some(on, false)
      if (note && this.ledger.knowsKind(on, 'note')) this.ledger.life(on, note.id, true)
    },
    restore: (on) => {
      const note = this.some(on, true)
      if (note && this.ledger.knowsKind(on, 'note')) this.ledger.life(on, note.id, false)
    },
    purge: (on) => {
      const note = this.some(on, true)
      if (note && this.ledger.knowsKind(on, 'note-deletion')) this.ledger.purge(on, note.id)
    },
    open: (on) => {
      const note = this.some(on, false)
      if (note)
        this.pages.push({ on, id: note.id, revision: on.noteNow(note.id).note.bodyRevision })
    },
    // What the page shows may have become a note of its own meanwhile, and the note may have
    // no text here; or a newer text came: then it is refused.
    save: (on) => {
      const index = this.pages.findIndex((page) => page.on === on)
      if (index < 0) return
      const [{ id, revision }] = this.pages.splice(index, 1)
      if (this.write(on, id, this.newText(), revision)) this.ledger.count('an open page saved')
    },
    small: (on) => this.small(on)
  }
  private shownBy = (on: Computer, id: string) =>
    this.ledger.lostComputers.has(on) || on.ended
      ? undefined
      : on.notes().find((note) => note.id === id)
  act(on: Computer) {
    const what = weighted(this.random, [
      ...([
        [6, 'edit'],
        [1, 'create'],
        [1, 'rename'],
        [2, 'twin'],
        [1, 'paste'],
        [2, 'trash']
      ] as const),
      ...([
        [1, 'restore'],
        [2, 'purge'],
        [1.5, 'open'],
        [1.5, 'save'],
        [4, 'small']
      ] as const)
    ])
    if (this.can(on, what)) this.acts[what](on)
  }
  // An older program that knows no notes has no page for them.
  private can = (on: Computer, what: string) =>
    what === 'small' || this.ledger.knowsKind(on, 'note-file')
  private word(on: Computer, index: number) {
    const headword = ['桜', '梅', '松'][index]
    this.ledger.small(on, `word ${headword}`, () => {
      const id = on.saveWord(headword, 1000 + index)
      return { [`language-entry ${id}`]: 'there', [`entry-save ${id}`]: 'there' }
    })
  }
  private small(on: Computer) {
    const { ledger, random } = this
    const list = on.words.list()
    const what = Math.floor(random() * 9)
    const tag = ledger.log.length
    if (what === 0 || !list.length) return this.word(on, Math.floor(random() * 3))
    const { entryId } = pick(random, list)
    if (what === 1)
      ledger.small(on, 'unsave a word', () => {
        on.unsaveWord(entryId)
        return { [`entry-save ${entryId}`]: 'gone' }
      })
    else if (what === 2 && ledger.knowsKind(on, 'word-example'))
      ledger.small(on, `example ${tag}`, () => ({
        [`word-example ${on.saveExample(entryId, `例文 ${tag}。`)}`]: `例文 ${tag}。`
      }))
    else if (what === 3 && ledger.knowsKind(on, 'word-example')) {
      const [example] = on.words.detail(entryId)?.examples ?? []
      if (example)
        ledger.small(on, 'delete an example', () => {
          on.deleteExample(example.id)
          return { [`word-example ${example.id}`]: 'gone' }
        })
    } else if (what === 4 && ledger.knowsKind(on, 'review-settings')) {
      // More than there are words, or the app refuses an answer.
      const limit = 10 + Math.floor(random() * 90)
      ledger.small(on, `limit ${limit}`, () => {
        on.setLimit(limit)
        return { 'review-settings': String(limit) }
      })
    } else if (what === 5 || what === 6) {
      const undone = this.chance(0.4)
      ledger.small(on, undone ? 'answer and undo' : 'answer', () => {
        const given = on.answer(entryId, pick(random, [1, 2, 3, 4] as const))
        if (undone) on.undo(given)
        return { [`review-event ${given.eventId}`]: 'there' }
      })
    } else {
      const dictionaries = on.dictionaries.list()
      if (!dictionaries.length || this.chance(0.3)) {
        ledger.small(on, `dictionary ${tag}`, () => ({
          [`dictionary ${on.addDictionary(`辞書 ${tag}`)}`]: JSON.stringify([`辞書 ${tag}`, false])
        }))
        return
      }
      const { id, title, trashedAt } = pick(random, dictionaries)
      const key = `dictionary ${id}`
      if (trashedAt)
        ledger.small(on, 'restore a dictionary', () => {
          on.changeDictionary({ kind: 'restore', id })
          return { [key]: JSON.stringify([title, false]) }
        })
      else if (this.chance(0.3))
        ledger.small(on, `delete ${title} for good`, () => {
          on.purgeDictionary(id)
          return { [key]: 'gone' }
        })
      else if (this.chance(0.3))
        ledger.small(on, `a look of ${title}`, () => {
          on.saveLook(id, { css: `a${tag}{}` })
          return {}
        })
      else
        ledger.small(on, `rename ${title}`, () => {
          on.changeDictionary({ kind: 'rename', id, title: `名 ${tag}` })
          return { [key]: JSON.stringify([`名 ${tag}`, false]) }
        })
    }
  }

  // --- the drive -----------------------------------------------------------------

  // A part of all paths, always the same.
  private share() {
    const [part, salt] = [pick(this.random, [0.2, 0.5, 1]), Math.floor(this.random() * 1e9)]
    return (file: string) =>
      randomFrom([...file].reduce((sum, sign) => sum * 31 + sign.charCodeAt(0), salt))() < part
  }
  get left() {
    return this.both.filter((computer) => !this.ledger.lostComputers.has(computer))
  }
  // The drive takes and brings what `only` names.
  private async carry(only: (carry: Carry) => boolean) {
    await this.ledger.outside(() => this.ledger.cloud.deliver((list) => list.filter(only)))
  }
  async move(during = false) {
    const { ledger, random } = this
    const { cloud } = ledger
    const on = pick(random, this.left)
    const what = weighted(random, [
      ...([
        [9, 'carries'],
        [1, 'loses'],
        [1, 'cuts']
      ] as const),
      ...([
        [1, 'doubles'],
        [2, 'brings an old state of'],
        [1.5, 'lets vanish']
      ] as const)
    ])
    const say = (told: string) => ledger.say(`the drive ${told}${during ? ' during a pass' : ''}`)
    if (what === 'lets vanish') {
      const notes = [...(await on.tree()).keys()].flatMap((file) => noteOf(file) ?? [])
      if (notes.length) await this.vanish(on, pick(random, notes))
      return
    }
    await ledger.outside(async () => {
      if (what === 'carries') {
        const share = pick(random, [0.2, 0.5, 1])
        const count = await cloud.deliver((list) => {
          const free = shuffled(
            random,
            list.filter((carry) => !this.stuck(carry))
          )
          return free.filter((_, index) => !index || random() < share)
        })
        return say(`carries ${count}`)
      }
      // On the drive, from where it reaches every computer, or in one folder only.
      const at = this.chance(0.5) ? on : undefined
      const files = [...(at ? await at.tree() : cloud.files)].filter(([file]) => isData(file))
      if (!files.length) return
      const [name, { bytes, modified }] = pick(random, files)
      const now = this.world.time
      let told = name
      if (what === 'loses') await cloud.harm(name, null, 0, at)
      else if (what === 'cuts')
        await cloud.harm(name, bytes.subarray(0, Math.floor(random() * bytes.length)), now, at)
      else if (what === 'doubles') {
        told = name.replace(/(\.jsonl?)$/, ` (${ledger.log.length})$1`)
        await cloud.harm(told, bytes, modified, at)
      } else {
        const own = ledger.ownStates(on)
        const old = pick(random, own.length && this.chance(0.5) ? own : ledger.archive)
        told = old.file
        await cloud.harm(told, old.bytes, old.modified, at)
      }
      ledger.count(`the drive ${what}`)
      say(`${what} ${told}${at ? ` on ${at.name}` : ''}`)
    })
  }
  // The folder of one note is not there for a while; the drive still has it.
  private async vanish(on: Computer, id: string) {
    const { ledger } = this
    await ledger.outside(async () => {
      for (const file of (await on.tree()).keys())
        if (noteOf(file) === id) await ledger.cloud.harm(file, null, 0, on)
      await rm(on.part(`notes/${id}`), { recursive: true, force: true })
    })
    ledger.count('the folder of a note vanishes')
    ledger.say(`the folder of ${id.slice(0, 4)} vanishes on ${on.name}`)
  }

  // --- runs that chance alone would seldom make ------------------------------------

  private readonly plots = {
    // The next text of a line is written while nothing lies under its name here.
    vanished: async (on: Computer) => {
      const note = this.some(on, false)
      if (!note) return
      this.more(on, note.id)
      if (this.chance(0.7)) await this.ledger.pass(on)
      if (this.chance(0.7)) await this.carry((carry) => !this.stuck(carry))
      await this.vanish(on, note.id)
      if (this.chance(0.3)) await this.restart(on)
      if (this.chance(0.8)) this.more(on, note.id)
      await this.passes(on)
    },
    // An own older text lies under the name again.
    older: async (on: Computer) => {
      const { ledger, random } = this
      const note = this.some(on, false)
      if (!note) return
      for (let more = 0; more < 2; more++) {
        this.more(on, note.id)
        await ledger.pass(on)
      }
      const states = ledger.ownStates(on).filter(({ file }) => noteOf(file) === note.id)
      if (!states.length) return
      const old = pick(random, states.slice(0, -1).length ? states.slice(0, -1) : states)
      const at = this.chance(0.7) ? on : undefined
      await ledger.outside(() => ledger.cloud.harm(old.file, old.bytes, old.modified, at))
      ledger.count('an own older text comes back')
      ledger.say(`${old.file} is an older one again${at ? ` on ${on.name}` : ''}`)
      if (this.chance(0.6)) this.more(on, note.id)
      else if (this.chance(0.5)) this.remove(on, note.id)
      await this.passes(on)
    },
    // Two texts become two notes, and the file of the new note cannot be written.
    split: async (on: Computer, other: Computer) => {
      const { ledger } = this
      const note = this.shared(on, other)
      if (!note) return
      this.more(on, note.id)
      if (this.chance(0.7)) await ledger.pass(on)
      if (this.chance(0.5)) await this.carry(() => true)
      this.more(other, note.id)
      await ledger.pass(other)
      if (this.chance(0.25)) this.more(on, note.id)
      await this.carry(({ file }) => noteOf(file) === note.id)
      await this.carry((carry) => carry.on === on && noteOf(carry.file) === note.id)
      const known = new Set(on.notes().map(({ id }) => id))
      const refused = (file: string) => !!noteOf(file) && !known.has(noteOf(file)!)
      const before = known.size
      await ledger.pass(on, { refused })
      if (on.notes().length > before) ledger.count('a split whose second file is refused')
      if (this.chance(0.5)) await this.vanish(on, note.id)
      if (this.chance(0.3)) await this.restart(on)
      this.more(on, note.id)
      await this.passes(on, { refused })
    },
    // One computer deletes a note for good while a later text of the other is on its way.
    deletion: async (on: Computer, other: Computer) => {
      const { ledger } = this
      const note = this.shared(on, other)
      if (!note || !['note', 'note-deletion'].every((kind) => ledger.knowsKind(on, kind))) return
      if (this.chance(0.6)) this.more(on, note.id)
      if (this.chance(0.7)) await ledger.pass(on)
      if (this.chance(0.7)) await this.carry(() => true)
      if (this.chance(0.7)) await ledger.pass(other)
      if (this.shownBy(other, note.id)?.trashed !== false) return
      this.more(other, note.id)
      await ledger.pass(other)
      if (this.chance(0.7)) await this.carry((carry) => carry.on === other)
      const there = !!this.shownBy(on, note.id)
      this.remove(on, note.id)
      // It may have been refused, or not tried.
      const deleted = there && !this.shownBy(on, note.id)
      await this.passes(on)
      if (deleted) ledger.count('a deletion while a later text is on its way')
      if (this.chance(0.4)) return
      await this.carry(() => true)
      await ledger.pass(other)
      // An older program holds the note now, and refuses.
      this.more(other, note.id)
    }
  }
  // One more text, if the note is still there.
  private more(on: Computer, id: string) {
    if (this.shownBy(on, id)?.trashed === false) this.write(on, id, this.newText())
  }
  private shared(on: Computer, other: Computer) {
    const theirs = new Set(other.notes().flatMap(({ id, trashed }) => (trashed ? [] : [id])))
    const free = (note: { id: string; trashed: boolean }) =>
      !note.trashed && theirs.has(note.id) && !this.ledger.holds(on, note.id)
    const notes = on.notes().filter((note) => free(note) && !this.ledger.holds(other, note.id))
    return notes.length ? pick(this.random, notes) : null
  }
  private remove(on: Computer, id: string) {
    const { ledger } = this
    if (!['note', 'note-deletion'].every((kind) => ledger.knowsKind(on, kind))) return
    if (this.shownBy(on, id)?.trashed === false) ledger.life(on, id, true)
    if (this.shownBy(on, id)?.trashed) ledger.purge(on, id)
  }
  // One or two passes, the first often with faults.
  private async passes(on: Computer, more: Plan = {}) {
    await this.ledger.pass(on, {
      ...(this.chance(0.6) ? this.plan(on) : {}),
      ...(this.chance(0.2) ? { stop: true } : {}),
      ...more
    })
    if (this.chance(0.5)) await this.ledger.pass(on)
  }
  private async plot(on: Computer) {
    const other = this.left.find((computer) => computer !== on)
    const name = weighted(this.random, [
      [1, 'vanished'],
      [1, 'older'],
      [other ? 3 : 0, 'split'],
      [other ? 1.5 : 0, 'deletion']
    ] as const)
    if (![on, other ?? on].every((computer) => this.ledger.knowsKind(computer, 'note-file'))) return
    this.ledger.say(`a run on ${on.name}: ${name}`)
    await this.plots[name](on, other ?? on)
  }

  // A database built from what the drive holds now, whatever is on its way.
  private async fromDrive(name: string): Promise<Computer> {
    const computer = await built(this.world, this.ledger, name, this.library)
    this.ledger.recovers(computer)
    return computer
  }
  async replaceLost() {
    const computer = await this.fromDrive('C')
    this.both = [...this.both, computer]
    this.ledger.cloud.join(computer)
    this.ledger.count('a new computer after a loss')
  }

  // --- a pass with faults --------------------------------------------------------

  // Each fault by itself, so that several often meet in one pass.
  private plan(on: Computer): Plan {
    const { random } = this
    const points = this.ledger.pointsOf(on)
    const point = () => Math.floor(random() * points * 1.2)
    const locked = this.share()
    const several = <T>(make: () => T) =>
      new Map(Array.from({ length: 1 + Math.floor(random() * 3) }, () => [point(), make()]))
    const marker = this.chance(0.15) ? pick(random, ['vault.json', `${PART}/`]) : null
    return {
      ...(this.chance(0.12) ? { full: true } : {}),
      ...(this.chance(0.15) ? { end: point() } : {}),
      ...(this.chance(0.3) ? { stop: true } : {}),
      ...(this.chance(0.12)
        ? {
            locked: (file: string) =>
              /\/(notes|records)\//.test(file)
                ? locked(file)
                : marker !== null && file.endsWith(marker)
          }
        : {}),
      ...(this.chance(0.12) ? { refused: this.share() } : {}),
      ...(this.chance(0.06) ? { unnamed: this.share() } : {}),
      ...(this.chance(0.2)
        ? { flush: { step: pick(random, STEPS), from: Math.floor(random() * 2) } }
        : {}),
      ...(this.chance(0.04) ? { unacknowledged: Math.floor(random() * 3) } : {}),
      ...(this.chance(0.15) ? { acts: several(() => () => this.act(on)) } : {}),
      ...(this.chance(0.1) ? { moves: several(() => () => this.move(true)) } : {})
    }
  }

  async step(left: readonly Computer[]) {
    const { ledger, random, world } = this
    const on = pick(random, left)
    const what = random()
    if (what < 0.4) for (let more = 1 + random() * 2; more > 0; more--) this.act(on)
    else if (what < 0.69) {
      const plan = this.plan(on)
      // A write can only fail when there is something to write.
      if (plan.flush || plan.refused || plan.unnamed || plan.unacknowledged !== undefined)
        for (const act of ['edit', 'small']) if (this.can(on, act)) this.acts[act](on)
      await ledger.pass(on, plan)
      // What a newer input holds must refuse the user.
      const held = on.notes().filter(({ id, trashed }) => !trashed && ledger.holds(on, id))
      if (held.length && this.can(on, 'edit') && this.chance(0.5))
        this.write(on, pick(random, held).id, this.newText())
    } else if (what < 0.84) await this.move()
    else if (what < 0.91) await this.plot(on)
    else if (what < 0.95) ledger.lose(await this.fromDrive(`N${++this.built}`))
    else if (what < 0.98) await this.restart(on)
    else await this.restart(on, true)
    ledger.look(on)
    ledger.tell()
    if (this.chance(0.04)) world.tick(DAY)
  }
  private async restart(on: Computer, update = false) {
    this.pages = this.pages.filter((page) => page.on !== on)
    await this.ledger.restart(on, update)
  }

  // --- the end -------------------------------------------------------------------

  // Everything is open again and delivered, until no folder changes any more.
  async rest(left: readonly Computer[]) {
    const { ledger, random } = this
    for (const computer of shuffled(random, left)) await this.restart(computer, true)
    const { cloud } = ledger
    const all = () => ledger.outside(() => cloud.deliver())
    const print = async () =>
      [...(await Promise.all(left.map((computer) => computer.tree()))), cloud.files]
        .flatMap((tree) => [...tree].map(([file, { bytes }]) => `${file} ${bytes.length}`))
        .join('\n')
    ledger.say('all is repaired and delivered')
    for (let round = 0; round < 15; round++) {
      const before = await print()
      for (const computer of shuffled(random, left)) {
        await all()
        await ledger.pass(computer)
      }
      await all()
      if ((await print()) === before && !(await cloud.pending()).length) return
    }
    assert.fail('The computers never come to rest: they keep changing the folder')
  }
  async compare(left: readonly Computer[]) {
    const { ledger, world } = this
    sameEverywhere(...left)
    for (const computer of left) {
      const fresh = await world.join(computer, `fresh ${computer.name}`)
      await ledger.add(fresh)
      await ledger.pass(fresh)
      sameEverywhere(computer, fresh)
    }
    // One more ordinary pass: nothing is written, and only the marker is read.
    for (const computer of left) {
      const calls: string[] = []
      const { files } = computer
      const heard =
        <A extends [string, ...unknown[]], R>(what: string, call: (...args: A) => Promise<R>) =>
        (...args: A) => {
          calls.push(`${what} ${path.basename(args[0])}`)
          return call(...args)
        }
      computer.files = {
        list: files.list,
        names: files.names,
        read: heard('read', files.read),
        append: heard('append', files.append),
        writeNew: heard('writeNew', files.writeNew),
        replace: heard('replace', files.replace),
        remove: heard('remove', files.remove)
      }
      computer.folder = computer.folderAt(computer.root)
      await ledger.pass(computer)
      calls.length = 0
      await ledger.pass(computer)
      assert.deepEqual(
        calls.filter((call) => call !== 'read vault.json'),
        [],
        `${computer.name}: an ordinary pass with nothing new`
      )
    }
  }
}
async function built(world: World, ledger: Ledger, name: string, library: string) {
  const root = path.join(world.directory, name, 'cloud')
  for (const [file, { bytes, modified }] of ledger.cloud.files)
    await put(path.join(root, file), bytes, new Date(modified))
  const computer = await world.computer(name, { library, root })
  await ledger.add(computer)
  ledger.say(`${name} is built from the drive`)
  await ledger.pass(computer)
  return computer
}

const STEPS = [
  ...(['temporary-written', 'flushed', 'renamed', 'verified'] as const),
  ...(['appended', 'append-flushed'] as const)
] satisfies readonly DiskStep[]

async function run(world: World, seed: number, ledger: Ledger) {
  refusesRenaming = (to) => ledger.refusesRenaming(to)
  const synced = (ledger.synced = new Set<string>())
  flushed = (file) => void synced.add(file)
  const one = new Run(world, seed, ledger)
  await one.begin()
  const { random } = one
  const lost = seed % 2 ? pick(random, one.both) : null
  const steps = 14 + Math.floor(random() * 26)
  const end = lost ? 4 + Math.floor(random() * (steps - 4)) : steps
  for (let step = 0; step < steps; step++) {
    if (step === end && lost) {
      ledger.lose(lost)
      ledger.say(`${lost.name} is lost`)
      if (random() < 0.5) await one.replaceLost()
    }
    await one.step(one.left)
  }
  const { left } = one
  await one.rest(left)
  await one.compare(left)
  return { notes: left[0].notes().length, lost: lost ? 1 : 0 }
}

// The seed gives the ids the program makes by itself, too.
async function withIdsFrom<T>(seed: number, call: () => Promise<T>): Promise<T> {
  const { randomUUID } = crypto
  const random = randomFrom(seed ^ 0x1b873593)
  const naming = async (from: string, to: string) => {
    if (refusesRenaming(String(to)))
      throw Object.assign(new Error('EPERM: the name is refused (test)'), { code: 'EPERM' })
    await realRename(from, to)
  }
  // A flush is only heard: waiting for the real disk would take most of the time, and what it
  // is for, the end of the power, cannot be shown here. folder-disk.test.ts has the real one.
  const opening = async (...args: Parameters<typeof open>) => {
    const handle = await realOpen(...args)
    const sync = async () => flushed(String(args[0]))
    return Object.assign(handle, { sync, datasync: sync })
  }
  crypto.randomUUID = () => uuidFrom(random) as ReturnType<typeof randomUUID>
  fsPromises.rename = naming as typeof rename
  fsPromises.open = opening as typeof open
  syncBuiltinESMExports()
  try {
    return await call()
  } finally {
    crypto.randomUUID = randomUUID
    fsPromises.rename = realRename
    fsPromises.open = realOpen
    refusesRenaming = () => false
    flushed = () => undefined
    syncBuiltinESMExports()
  }
}
const [realRename, realOpen] = [rename, open]
let refusesRenaming: (to: string) => boolean = () => false
let flushed: (file: string) => void = () => undefined

// Each of these must have happened, or the runs do not test what they speak of.
const MET = [
  ...['a note made of another text', 'a deletion for good', 'equal texts', 'an open page saved'],
  ...['the program ended in a pass', 'a save during a pass', 'the drive during a pass'],
  ...['the drive loses', 'the drive cuts', 'the drive doubles', 'the drive brings an old state of'],
  ...['an input held for an update', 'an update', 'a pass without a fault'],
  ...['a flush that cannot be acknowledged', 'a path that cannot be opened'],
  ...['a write that is refused', 'a renaming that is refused'],
  ...['the end between an input and its output', 'a deletion after an unseen text'],
  ...['an unseen text after a deletion', 'a text replaced', 'a used name where nothing lies'],
  ...['a file removed after its deletion', 'the folder of a note vanishes'],
  ...['an own older text comes back', 'a split whose second file is refused'],
  ...['a deletion while a later text is on its way', 'a database from the drive'],
  'a new computer after a loss'
]

test('T1 to T10 at random, with faults that meet: after each step the ledger finds everything, and at the end all is the same', async (t) => {
  const met = new Map<string, number>()
  const failed: string[] = []
  let [notes, lost] = [0, 0]
  for (const seed of seeds) {
    try {
      const found = await withIdsFrom(seed, () =>
        withWorld(async (world) => {
          const ledger = new Ledger(() => world.time)
          try {
            return await run(world, seed, ledger)
          } catch (error) {
            const told = error instanceof Error ? error : new Error(String(error))
            if (!told.message.includes('The last steps:'))
              told.message += `\nThe last steps:\n${ledger.log.slice(-40).join('\n')}`
            throw told
          } finally {
            for (const [what, count] of ledger.met) met.set(what, (met.get(what) ?? 0) + count)
          }
        }, seed)
      )
      notes += found.notes
      lost += found.lost
    } catch (error) {
      if (process.env.FOLDER_SEED) throw error
      failed.push(`FOLDER_SEED=${seed}: ${error instanceof Error ? error.message : error}`)
    }
  }
  t.diagnostic(
    `${seeds.length} seeds, one computer lost in ${lost}, ${notes} notes at the end; ${[...met].map(([what, count]) => `${what}: ${count}`).join('; ')}`
  )
  const first = failed.map((told) => told.split('\n', 1)[0]).join('\n')
  assert.ok(!failed.length, `${failed.length} seeds failed:\n${first}\n\nThe first:\n${failed[0]}`)
  if (seeds.length < 30) return
  assert.deepEqual(
    MET.filter((what) => !met.has(what)),
    [],
    'the runs meet what they speak of'
  )
  const failures = [...met.keys()].filter((what) => what.startsWith('a failure at'))
  assert.ok(failures.length >= 3, `the disk fails at different steps: ${failures.join(', ')}`)
})

// --- is the ledger strict enough? -------------------------------------------------

// The same short run each time, once as it is and once with one fault put before the ledger: a
// screen that shows something else, or files that do what the program must not do. The first
// must pass and the second must be told, by the check that is meant for it.
interface Bench {
  readonly world: World
  readonly ledger: Ledger
  readonly a: Computer
  readonly id: string
  readonly copy: string
  readonly theirs: string
  readonly newer: string
  readonly pass: (plan?: Plan) => Promise<unknown>
  // The file of a note that holds this text now, and the bytes any file had with it.
  readonly fileOf: (note: string, text: string) => Promise<string>
  readonly bytesOf: (text: string) => Buffer
}
// A has settled its own text 甲 and 乙 of B, both written from 初め: two notes, and three files.
// The third note was made by B alone.
async function bench(world: World, between?: (files: FolderFiles) => FolderFiles) {
  const ledger = new Ledger(() => world.time)
  const { cloud } = ledger
  const a = await world.computer('A')
  await put(path.join(a.root, '本.pdf'), 'mine', new Date('2020-02-02T02:02:02Z'))
  const newer = a.part('records/later/1.jsonl')
  const line = { kind: 'grammar-point', id: world.newId(), change: world.newId(), format: 99 }
  await put(newer, `${lineText({ ...line, time: world.iso(), data: { later: true } })}\n`)
  await ledger.add(a, {}, between)
  const id = ledger.create(a, '題 1番', '初め。')
  await ledger.pass(a)
  const b = await world.join(a, 'B')
  await ledger.add(b)
  for (const computer of [a, b]) cloud.join(computer)
  await ledger.pass(b)
  ledger.edit(b, id, 'body', '乙。', bodyOf('乙。'))
  const theirs = ledger.create(b, '題 2番', '丙。')
  await ledger.pass(b)
  ledger.edit(a, id, 'body', '甲。', bodyOf('甲。'))
  await ledger.pass(a)
  for (let round = 0; round < 2; round++) {
    await ledger.outside(() => cloud.deliver())
    await ledger.pass(a)
  }
  await ledger.outside(() => cloud.deliver())
  const copy = a.notes().find((note) => note.id !== id && note.id !== theirs)!.id
  ledger.lose(b)
  const pass = (plan?: Plan) => ledger.pass(a, plan)
  const holds = (bytes: Buffer, text: string) => bytes.includes(JSON.stringify(bodyOf(text)))
  const fileOf = async (note: string, text: string) => {
    const found = [...(await a.tree())].find(
      ([file, { bytes }]) => noteOf(file) === note && holds(bytes, text)
    )
    assert.ok(found, `${text} lies there`)
    return found[0]
  }
  const bytesOf = (text: string) => ledger.archive.find(({ bytes }) => holds(bytes, text))!.bytes
  return { world, ledger, a, id, copy, theirs, newer, pass, fileOf, bytesOf } satisfies Bench
}
// The program says that all went well, whatever the disk answered.
const lying = (files: FolderFiles): FolderFiles => ({
  ...files,
  append: (...args) => files.append(...args).catch(() => 0),
  replace: (...args) => files.replace(...args).catch(() => true)
})
// The program asks nobody and puts this text under this name.
const replaces = ({ a }: Bench, file: string, bytes: Buffer) =>
  a.files.replace(path.join(a.root, file), bytes, () => true)
async function removes({ a, ledger }: Bench, file: string) {
  const place = path.join(a.root, file)
  const expected = await readFile(place)
  await a.files.remove(place, { expected, required: [], stillCurrent: () => true })
  ledger.tell()
}
const without =
  (id: string): typeof viewOf =>
  (computer) => {
    const { notes, records } = viewOf(computer)
    return { records, notes: new Map([...notes].filter(([one]) => one !== id)) }
  }
const FAULTS: readonly {
  readonly name: string
  readonly told: RegExp
  readonly between?: (files: FolderFiles) => FolderFiles
  readonly run: (bench: Bench, fault: boolean) => Promise<unknown>
}[] = [
  {
    name: 'a text is lost: the note made of it is not there any more',
    told: /L1: A lost 題 1番 \/ 乙。/,
    run: ({ ledger, copy, pass }, fault) => {
      if (fault) ledger.view = without(copy)
      return pass()
    }
  },
  {
    name: 'a deletion is lost: the note is shown again',
    told: /L4: A shows .* again, deleted for good/,
    run: async ({ ledger, a, copy, pass }, fault) => {
      ledger.life(a, copy, true)
      const shown = viewOf(a).notes.get(copy)!
      ledger.purge(a, copy)
      await pass()
      if (fault)
        ledger.view = (computer) => {
          const { notes, records } = viewOf(computer)
          return { records, notes: new Map([...notes, [copy, shown]]) }
        }
      return pass()
    }
  },
  {
    name: 'a mark ends though the flush of the text failed',
    told: /marks: A says 0 wait, but no flush confirmed text/,
    between: lying,
    run: ({ ledger, a, id, pass }, fault) => {
      ledger.edit(a, id, 'body', '甲の続き。', bodyOf('甲の続き。'))
      return pass(fault ? { flush: { step: 'temporary-written', from: 0 } } : {})
    }
  },
  {
    name: 'a mark ends though the flush of a line failed',
    told: /marks: A says 0 wait, but no flush confirmed line review-settings/,
    between: lying,
    run: ({ ledger, a, pass }, fault) => {
      ledger.small(a, 'limit 9', () => {
        a.setLimit(9)
        return { 'review-settings': '9' }
      })
      return pass(fault ? { flush: { step: 'appended', from: 0 } } : {})
    }
  },
  {
    name: 'a mark ends because another text of the note was read',
    told: /marks: A says 0 wait, but no flush confirmed text/,
    run: ({ ledger, a, id, pass }, fault) => {
      ledger.edit(a, id, 'body', '甲の続き。', bodyOf('甲の続き。'))
      const { folder } = a
      if (fault)
        a.folder = {
          ...folder,
          pass: async (options) => ({ ...(await folder.pass(options)), waiting: 0 })
        }
      return pass({ full: true, refused: (file) => file.includes(id) })
    }
  },
  {
    name: 'the source of a split is removed',
    told: /removal: .* went, .*though no deletion in the folder saw 題 1番 \/ 甲。/,
    run: async (bench, fault) => {
      if (fault) await removes(bench, await bench.fileOf(bench.id, '甲。'))
    }
  },
  {
    name: 'the file of a text is removed after the deletion of the note made of it',
    told: /removal: .* went, .*though only the deletion of a note made from it saw 題 1番 \/ 乙。/,
    run: async (bench, fault) => {
      const { ledger, a, id, copy, pass, fileOf } = bench
      ledger.life(a, copy, true)
      ledger.purge(a, copy)
      await pass()
      if (fault) await removes(bench, await fileOf(id, '乙。'))
    }
  },
  {
    name: 'a file of another database is removed after a deletion that saw it',
    told: /removal: .* went, which this database did not write$/m,
    run: async (bench, fault) => {
      const { ledger, a, theirs, pass, fileOf } = bench
      const file = await fileOf(theirs, '丙。')
      ledger.life(a, theirs, true)
      ledger.purge(a, theirs)
      await pass()
      if (fault) await removes(bench, file)
    }
  },
  {
    name: 'a text takes the place of one that only the drive still holds',
    told: /replacement: A puts 題 1番 \/ 乙。 under [^,]*, where the drive has 題 1番 \/ 甲。/,
    run: async (bench, fault) => {
      const { ledger, a, id, fileOf, bytesOf } = bench
      const file = await fileOf(id, '甲。')
      await ledger.outside(() => ledger.cloud.harm(file, bytesOf('初め。'), 0, a))
      await replaces(bench, file, bytesOf(fault ? '乙。' : '甲。'))
      ledger.tell()
    }
  },
  {
    name: 'another text comes under an old name after the folder of the note vanished',
    told: /replacement: A puts 題 1番 \/ 乙。 under [^,]*, where the drive has 題 1番 \/ 甲。/,
    run: async (bench, fault) => {
      const { ledger, a, id, fileOf, bytesOf } = bench
      const file = await fileOf(id, '甲。')
      await ledger.outside(() => ledger.cloud.harm(file, null, 0, a))
      await replaces(bench, file, bytesOf(fault ? '乙。' : '甲。'))
      ledger.tell()
    }
  },
  {
    name: 'a part of a text lies under a name',
    told: /A wrote a file that is not whole: /,
    run: async ({ a, id, pass, fileOf, bytesOf }, fault) => {
      const file = path.join(a.root, await fileOf(id, '甲。'))
      const bytes = bytesOf('甲。')
      return pass({
        acts: new Map([[2, () => writeFileSync(file, fault ? bytes.subarray(0, 99) : bytes)]])
      })
    }
  },
  {
    name: 'the drive has nothing left of a text',
    told: /L6: the drive held 題 1番 \/ 甲。 and has nothing after it/,
    run: async ({ ledger, id, fileOf }, fault) => {
      const file = await fileOf(id, '甲。')
      await ledger.outside(async () => fault && ledger.cloud.files.delete(file))
      ledger.tell()
    }
  },
  {
    name: 'a database built from the drive lacks a text',
    told: /L6: built from the drive, N lacks 題 1番 \/ 甲。/,
    run: async ({ world, ledger, a, id }, fault) => {
      const computer = await built(world, ledger, 'N', a.libraryId)
      if (fault) ledger.view = without(id)
      ledger.recovers(computer)
    }
  },
  {
    name: 'a file of a newer program is written over',
    told: /A changed a data file: .*later/,
    run: ({ newer, pass }, fault) =>
      pass({
        acts: new Map([[2, () => writeFileSync(newer, fault ? 'over' : readFileSync(newer))]])
      })
  },
  {
    name: 'a file of the user is changed',
    told: /A changed the user’s own material: 本\.pdf/,
    run: ({ a, pass }, fault) =>
      pass({
        acts: new Map([[2, () => fault && appendFileSync(path.join(a.root, '本.pdf'), '!')]])
      })
  },
  {
    name: 'an earlier wording counts again',
    told: /records: A: review-settings is 9, not 12/,
    run: ({ ledger, a, pass }, fault) => {
      for (const limit of [9, 12])
        ledger.small(a, `limit ${limit}`, () => {
          a.setLimit(limit)
          return { 'review-settings': String(limit) }
        })
      if (fault)
        ledger.view = (computer) => {
          const { notes, records } = viewOf(computer)
          return { notes, records: new Map([...records, ['review-settings', '9']]) }
        }
      return pass()
    }
  }
]
for (const { name, told, between, run } of FAULTS)
  test(`the ledger tells it: ${name}`, async () => {
    await withWorld(async (world) => run(await bench(world, between), false))
    await assert.rejects(
      withWorld(async (world) => run(await bench(world, between), true)),
      told
    )
  })
