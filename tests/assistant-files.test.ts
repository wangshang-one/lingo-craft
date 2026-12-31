import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createAttachmentHost, type AttachmentHost } from '../src/main/ai/attachments'
import { AI_ATTACHMENT_LIMITS, type AiAttachment } from '../src/shared/contracts/ai'
import { CHAT_LIMITS, type SavedChat } from '../src/shared/contracts/chats'
import {
  createConversationStore,
  leaveConversation,
  type ConversationStore,
  type Written
} from '../src/renderer/src/features/assistant/conversation-store'
import { openGatedStore, type Command, type GatedStore, type OnDisk } from './assistant-files-store'

// One folder (0136), package 1b, F13: the files that the user gives to the assistant (decision 16),
// in every order of events. The holder of the main process and the store of the conversations are
// the real ones (its thread, SQLite on the disk); what the page does with them is modelled here, with
// the real module of the open conversation, by the calls that the page has:
//   ai.attachAdd      a file arrives; its answer can be late
//   ai.attachRelease  the files that the user has taken away, and those of a conversation that goes
//   ai.attachTake     the files of a question that is made anew or carried on, all or none
//   chats.clear       names the conversations that the question showed
//   chats.save        answers which files of the conversation the store does not have (`missing`)
//   chats.open        marks them
// The thread of the store gets one message for each command and answers it singly; the test lets it do
// them one after the other. What it then has to have is computed here, from the contents that were
// handed over and the limits. After each event everything that can go on by itself has done so, and
// then the rules of F13 are looked at, by the bytes, in the memory of the main process and in the file
// of the store: the program is asked nothing for it. All orders up to a length, from the situations
// that F13 names, and long ones that are drawn; the order that breaks a rule stands in the message.

// Files of 40 bytes: three have room in memory, two in a conversation, three in the store.
const SIZE = 40
const ROOM = 130
const IN_CHAT = 100
const IN_ALL = 140
Object.assign(AI_ATTACHMENT_LIMITS, { heldBytes: ROOM })
// A conversation finds no room in the store when it has so long a message that must be kept.
const TEXT = 20_000
Object.assign(CHAT_LIMITS, { bytesPerChat: TEXT })

const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

let files = 0
function picture(): { name: string; bytes: Buffer } {
  const name = `file ${++files}.png`
  const bytes = Buffer.alloc(SIZE, files % 251)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  bytes.writeUInt32BE(files, 8)
  return { name, bytes }
}

interface Ref {
  readonly file: AiAttachment
  missing: boolean
}
// A question with its files. Made anew, it is another one.
interface Question {
  readonly files: readonly Ref[]
  // The store has committed a save that had it.
  committed: boolean
}
interface Coming {
  readonly name: string
  readonly file: AiAttachment | null
  takenAway: boolean
}
interface Chat {
  readonly id: string
  questions: readonly Question[]
}
// A save that is out, and what the main process had of its files when it was asked for.
interface Write {
  readonly id: string
  readonly questions: readonly Question[]
  readonly given: ReadonlySet<string>
  readonly full: boolean
  missing: string[]
  command: number
  failed: boolean
}
// A conversation as the store has to have it: its files in the order in which they came.
interface Kept {
  readonly named: readonly string[]
  readonly files: readonly string[]
  // The last save, and on which day.
  readonly at: number
  readonly day: number
}
type Store = ReadonlyMap<string, Kept>
interface Event {
  readonly name: string
  readonly run: () => void | Promise<unknown>
}

let conversations = 0
const newChat = (): Chat => ({ id: `chat-${++conversations}`, questions: [] })
const idsOf = (questions: readonly Question[], shown = false) => [
  ...new Set(
    questions.flatMap((question) =>
      question.files.filter(({ missing }) => !shown || !missing).map(({ file }) => file.id)
    )
  )
]

class World {
  readonly host: AttachmentHost
  chat = newChat()
  // Another conversation in the history.
  other: string | null = null
  beside: AiAttachment[] = []
  coming: Coming[] = []
  turn: { readonly question: Question; asked: boolean } | null = null
  // One way to leave is under way.
  leaving: { readonly opens: string | null; deleted: boolean } | null = null
  ask: ((discard: boolean) => void) | null = null
  // The files of a question made anew are being taken.
  taking = false
  deleting = false
  full = false
  // The conversation finds no room in the store.
  noRoom = false
  cleaned = 0
  shorter = 0
  days = 0
  // The conversations that the question about the history shows.
  history: readonly string[] | null = null
  // Those that the question about a shorter time shows, and what the store had to say to it.
  aged: readonly string[] | null = null
  private old: readonly string[] = []
  private wanted: { command: string; ids: readonly string[] } | null = null
  // A shorter time to keep conversations has been stored.
  private keepsOneDay = false
  private asking = false
  private kept: Store = new Map()
  readonly wrong: string[] = []
  readonly bytes = new Map<string, Buffer>()
  // Taken for a question that did not come of it: held until the conversation is saved or goes.
  private spare = new Set<string>()
  // What the store has let go of and what the page cannot know yet, with the number of the command,
  // and everything that it has ever let go of.
  private commands = 0
  private readonly lost = new Map<string, number>()
  private readonly everLost = new Set<string>()
  private readonly deleted = new Set<string>()
  private readonly refused = new Set<string>()
  // The saves that are out, at most one of a conversation.
  private readonly writes = new Map<string, Write>()
  // What the store has at an opening: the files that the conversation names, and which it lacks.
  private reading: {
    readonly named: readonly string[]
    readonly missing: readonly string[]
    readonly command: number
  } | null = null
  // A reading of contents has failed.
  private unread = 0
  private disk: OnDisk = { chats: new Map(), files: new Map() }
  open: ConversationStore<true>

  constructor(readonly gate: GatedStore) {
    this.host = createAttachmentHost({
      pick: async () => [],
      stored: (ids) => gate.service.files(ids)
    })
    gate.holds(this.host)
    this.open = createConversationStore<true>(
      () => this.save(),
      (last) => {
        this.full = last === 'full'
      }
    )
  }
  // Inside a call of the page: the program takes an error there for a failure of the call.
  private must(holds: boolean, what: string) {
    if (!holds) this.wrong.push(what)
  }
  private same(found: Iterable<string>, wanted: Iterable<string>, what: string) {
    const names = (ids: Iterable<string>) =>
      [...ids]
        .map((id) => this.name(id))
        .sort()
        .join(', ')
    const [is, should] = [names(found), names(wanted)]
    this.must(is === should, `${what}: "${is}" and not "${should}"`)
  }
  name(id: string) {
    const bytes = this.bytes.get(id)
    return bytes ? `file ${bytes.readUInt32BE(8)}` : id
  }

  // --- the page ---------------------------------------------------------------------------------------

  private async save(): Promise<{ result: Written; saved?: true }> {
    const { chat } = this
    const { questions } = chat
    const out: Write = {
      id: chat.id,
      questions,
      given: new Set(idsOf(questions).filter((id) => this.host.held(id))),
      full: this.noRoom,
      missing: [],
      command: 0,
      failed: false
    }
    this.must(!this.writes.has(chat.id), 'one save of a conversation at a time')
    this.writes.set(chat.id, out)
    const gone = this.deleted.has(chat.id)
    const items = questions.flatMap((question, index) => [
      {
        role: 'user' as const,
        content: out.full && !index ? 'x'.repeat(TEXT) : `question ${index}`,
        purpose: 'chat' as const,
        state: 'done' as const,
        ...(question.files.length
          ? {
              attachments: question.files.map(({ file, missing }) =>
                missing ? { ...file, missing } : file
              )
            }
          : {}),
        retain: true as const
      }
    ])
    const result = await this.gate.service.api.save({ id: chat.id, items })
    this.writes.delete(chat.id)
    if (!result.ok) {
      const { code } = result
      const deleted = this.deleted.has(chat.id)
      if (!deleted && !out.failed)
        this.must((code === 'full') === out.full, `a save is refused as "${code}"`)
      this.must(deleted || out.full || out.failed, 'a save is refused, and nothing has failed')
      return { result: code === 'full' ? 'full' : 'failed' }
    }
    this.must(!gone && !out.full, 'a deleted or full conversation is said to be saved')
    this.must(out.command > 0, 'a save is said to have succeeded, and the store has not done it')
    // "Which files of the conversation the store does not have … is said … by the answer to a save."
    this.same(result.missing ?? [], out.missing, 'the answer to a save names what the store lacks')
    if (chat !== this.chat) return { result: 'failed' }
    for (const question of chat.questions) {
      // A question that was sent since holds its files itself.
      if (!out.questions.includes(question)) continue
      for (const ref of question.files) {
        ref.missing = out.missing.includes(ref.file.id)
        this.told(ref.file.id, out.command)
      }
    }
    return { result: 'stored', saved: true }
  }
  // An answer of the store says what it had then: a loss up to this command is known.
  private told(id: string, command: number) {
    if ((this.lost.get(id) ?? Infinity) <= command) this.lost.delete(id)
  }
  private store() {
    void this.open.store()
  }
  private ends() {
    this.turn = null
    this.open.changed()
    this.store()
  }
  private release(ids: readonly string[]) {
    this.host.release(ids)
  }
  private asks(question: Question, before: readonly Question[]) {
    this.chat.questions = [...before, question]
    this.turn = { question, asked: false }
    this.open.changed()
  }
  // The conversation goes: its files with it, but not those that a question takes along.
  private goes(next: Chat, along: readonly string[] = []) {
    const { questions } = this.chat
    this.chat = next
    this.turn = null
    this.full = false
    this.spare = new Set()
    this.open.replaced()
    this.release(idsOf(questions).filter((id) => !along.includes(id)))
  }
  private async leave<T>(
    read: () => Promise<T | null>,
    go: (next: T) => void,
    opens: string | null = null
  ) {
    const leaving = { opens, deleted: false }
    this.leaving = leaving
    await leaveConversation<T>({
      store: this.open,
      writing: () => false,
      cards: () => '',
      ask: () => new Promise((resolve) => (this.ask = resolve)),
      read: async () => (leaving.deleted ? null : read()),
      go: (next) => {
        this.leaving = null
        // "… end in the same step and change nothing afterwards, whatever has been read for them."
        if (!leaving.deleted) go(next)
      }
    })
    if (this.leaving === leaving) this.leaving = null
  }
  // All or none; what cannot be had is shown as missing. One that fails holds nothing more than before:
  // these files are not spare then, and what nothing needs must not be held.
  private async take(ids: readonly string[]): Promise<boolean> {
    const before = new Set(this.spare)
    for (const id of ids) this.spare.add(id)
    const { chat, unread } = this
    const taken = await this.host.take(ids)
    if (chat !== this.chat) {
      this.release(ids)
      return false
    }
    if (taken.ok) {
      for (const id of ids)
        this.must(!!this.host.held(id), `${this.name(id)} is said to be taken, and is not held`)
      this.shownMissing(ids, false)
      return true
    }
    this.spare = new Set([...this.spare].filter((id) => before.has(id)))
    this.must(
      taken.missing.length > 0 || unread < this.unread,
      'nothing is taken, and it is not said which file is missing'
    )
    for (const id of taken.missing)
      this.must(ids.includes(id) && this.everLost.has(id), `${this.name(id)} is said to be missing`)
    this.shownMissing(taken.missing)
    return false
  }
  private shownMissing(ids: readonly string[], missing = true) {
    for (const question of this.chat.questions)
      for (const ref of question.files) if (ids.includes(ref.file.id)) ref.missing = missing
  }
  private opens(id: string) {
    return this.leave<SavedChat>(
      async () => {
        const result = await this.gate.service.api.open(id)
        const reading = this.reading
        if (!result.ok || !reading) return null
        const named = result.chat.items.flatMap(({ attachments = [] }) => attachments)
        this.same(
          named.map(({ id }) => id),
          reading.named,
          'the answer to an opening has all files of the conversation'
        )
        this.same(
          named.flatMap(({ id, missing }) => (missing ? [id] : [])),
          reading.missing,
          'the answer to an opening names what the store lacks'
        )
        return result.chat
      },
      ({ items }) => {
        for (const file of items.flatMap(({ attachments = [] }) => attachments))
          this.told(file.id, this.reading!.command)
        this.goes({
          id,
          questions: items.map(({ attachments = [] }) => ({
            files: attachments.map((file) => ({ file, missing: file.missing === true })),
            committed: true
          }))
        })
      },
      id
    )
  }
  private get last() {
    return this.chat.questions.at(-1)
  }
  // With all its files: one that is missing does not make it shorter.
  private again(question: Question): Question {
    return {
      files: question.files.map(({ file }) => ({ file, missing: false })),
      committed: false
    }
  }
  // The conversations that the user was shown, and what the store says to have deleted.
  private async deletes(
    command: string,
    ids: readonly string[],
    work: () => Promise<readonly string[]>
  ) {
    this.deleting = true
    this.wanted = { command, ids }
    // "the page leaves it in the step in which the user says yes, before the deletion is sent".
    const open = ids.includes(this.chat.id)
    const { leaving } = this
    if (leaving) leaving.deleted ||= open || (!!leaving.opens && ids.includes(leaving.opens))
    if (open) {
      // When it fails, this one is still in the history.
      this.other = this.chat.id
      this.goes(newChat())
    }
    // "So the reply, however late, changes nothing on the page".
    for (const id of await work())
      this.must(ids.includes(id), 'a conversation is deleted that the user was not shown')
    this.deleting = false
  }

  // What can happen now.
  events(): Event[] {
    const { service } = this.gate
    const busy = !!this.turn || !!this.leaving || this.taking
    const events: Event[] = []
    const may = (when: boolean, name: string, run: Event['run']) => {
      if (when) events.push({ name, run })
    }
    const [coming] = this.coming
    may(this.coming.length < 1 && this.beside.length < 2, 'a file is given', () => {
      const { name, bytes } = picture()
      const held = this.heldBytes()
      const result = this.host.add(name, bytes)
      assert.ok(result.ok)
      const [file = null] = result.added
      if (file) this.bytes.set(file.id, bytes)
      // "When there is no room, the new file is refused and the reason is told."
      else {
        assert.deepEqual(result.rejected, [{ name, code: 'full' }])
        this.must(held + SIZE > ROOM, 'a file is refused, and there is room')
      }
      this.coming.push({ name, file, takenAway: false })
    })
    may(!!coming, 'the file stands beside the question', () => {
      this.coming.shift()
      if (!coming.file) return
      if (!coming.takenAway) return void this.beside.push(coming.file)
      this.refused.add(coming.file.id)
      this.release([coming.file.id])
    })
    may(!!coming && !coming.takenAway, 'the file on its way is taken away', () => {
      coming.takenAway = true
    })
    may(this.beside.length > 0, 'a file is taken away', () => {
      const { id } = this.beside.shift()!
      this.refused.add(id)
      this.release([id])
    })
    const waits = this.coming.some(({ takenAway }) => !takenAway)
    may(!busy && !this.full && !waits && this.beside.length > 0, 'the question is sent', () => {
      const files = this.beside.map((file) => ({ file, missing: false }))
      this.beside = []
      this.asks({ files, committed: false }, this.chat.questions)
    })
    may(!!this.turn && !this.turn.asked, 'the question goes out', async () => {
      const { chat } = this
      const turn = this.turn!
      turn.asked = true
      const own = turn.question.files.map(({ file }) => file.id)
      const ids = idsOf(chat.questions, true)
      const result = await this.host.files(ids)
      if (result.ok)
        for (const id of ids)
          this.must(
            result.files.get(id)?.data === this.bytes.get(id)!.toString('base64'),
            `the question goes out with other bytes of ${this.name(id)}`
          )
      if (chat !== this.chat || turn !== this.turn || result.ok) return
      // "When one cannot be had, nothing is sent, that is told, and the file is shown as missing."
      for (const id of result.missing) {
        this.must(!own.includes(id), `the question goes out without its ${this.name(id)}`)
        this.must(this.everLost.has(id), `${this.name(id)} is said to be missing`)
      }
      this.shownMissing(result.missing)
      this.ends()
    })
    may(!!this.turn, 'the answer ends', () => this.ends())
    const { last } = this
    may(!busy && !this.full && !!last, 'the question is made anew', async () => {
      const next = this.again(last!)
      const { chat } = this
      this.taking = true
      const taken = await this.take(next.files.map(({ file }) => file.id))
      this.taking = false
      if (!taken || chat !== this.chat) return
      this.asks(next, chat.questions.slice(0, -1))
    })
    may(!busy && !!last?.files.length, 'the question is carried on', () => {
      const next = this.again(last!)
      const { id } = this.chat
      const ids = next.files.map(({ file }) => file.id)
      return this.leave<true>(
        async () => ((await this.take(ids)) && !this.leaving?.deleted ? true : null),
        () => {
          this.goes(newChat(), ids)
          // The old one is in the history, where it can be deleted by itself.
          this.other = id
          this.asks(next, [])
        }
      )
    })
    may(!busy && last !== undefined, 'a new conversation is begun', () =>
      this.leave<true>(
        async () => true,
        () => this.goes(newChat())
      )
    )
    const { other } = this
    may(!busy && !!other && other !== this.chat.id, 'the other conversation is opened', () =>
      this.opens(other!)
    )
    may(!busy && this.disk.chats.has(this.chat.id), 'the same conversation is opened', () =>
      this.opens(this.chat.id)
    )
    const ask = (answer: boolean) => () => {
      const { ask } = this
      this.ask = null
      ask!(answer)
    }
    may(!!this.ask, 'the user stays', ask(false))
    may(!!this.ask, 'the user throws it away', ask(true))
    const remove = (id: string) => () =>
      this.deletes('remove', [id], async () => ((await service.api.remove(id)).ok ? [id] : []))
    const there = (id: string | null) => !!id && !this.deleting && this.disk.chats.has(id)
    may(there(this.chat.id), 'the conversation is deleted', remove(this.chat.id))
    may(there(other) && other !== this.chat.id, 'the other conversation is deleted', () =>
      remove(other!)()
    )
    const { history } = this
    may(!history && !this.deleting && this.disk.chats.size > 0, 'the history is shown', () => {
      this.history = [...this.disk.chats.keys()]
    })
    may(!!history && !this.deleting, 'the history is cleared', () => {
      this.history = null
      return this.deletes('clear', history!, async () => {
        const result = await service.api.clear(history!)
        return result.ok ? result.removedIds : []
      })
    })
    const { aged } = this
    may(!aged && !this.asking && this.shorter < 2, 'a shorter time is asked for', async () => {
      this.asking = true
      const result = await service.api.previewRetention(1)
      this.asking = false
      if (!result.ok) return
      this.same(result.ids, this.old, 'the question names what is too old')
      this.aged = result.ids
    })
    may(!!aged && !this.deleting, 'a shorter time is chosen', () => {
      this.aged = null
      this.shorter++
      return this.deletes('setRetention', aged!, async () => {
        const result = await service.api.setRetention(1, aged!)
        return result.ok ? result.removedIds : []
      })
    })
    may(this.days < 1, 'two days pass', () => {
      this.days += 2
      this.gate.passes(2)
    })
    may(this.days > 0 && this.cleaned < 1, 'the conversations are cleared by age', () => {
      this.cleaned++
      this.gate.cleans()
    })
    may(this.open.held() && !this.open.pending() && !busy, 'the save is tried again', () =>
      this.store()
    )
    may(!this.noRoom && !this.full, 'the conversation finds no room', () => {
      this.noRoom = true
    })
    may(this.noRoom, 'the conversation finds room again', () => {
      this.noRoom = false
      this.full = false
    })
    const first = this.gate.first()
    const waiting = this.gate.waiting()
    if (waiting) {
      const { command } = waiting
      may(waiting === first, `the store does "${command}" and answers`, async () => {
        this.done(await this.gate.does())
        this.gate.answers()
      })
      may(true, `the store does "${command}", late`, async () => {
        this.done(await this.gate.does())
      })
      may(waiting === first, `the store fails at "${command}"`, async () => {
        this.failed(await this.gate.fails())
        this.gate.answers()
      })
    }
    may(!!first?.reply, `the answer to "${first?.command}" comes`, () => {
      this.gate.answers()
    })
    return events
  }

  // What can still be brought to its end, all of it well: undefined when nothing is out.
  finish(): Event | undefined {
    if (this.noRoom)
      return this.events().find(({ name }) => name === 'the conversation finds room again')
    const wanted = [
      'the file stands beside the question',
      `the store does "${this.gate.waiting()?.command}" and answers`,
      `the answer to "${this.gate.first()?.command}" comes`,
      'the user stays',
      'the question goes out',
      'the answer ends',
      'the save is tried again'
    ]
    const events = this.events()
    for (const wish of wanted) {
      const event = events.find(({ name }) => name === wish)
      if (event) return event
    }
    return undefined
  }

  // --- the store --------------------------------------------------------------------------------------

  private failed(command: Command): void {
    // A clearing with nothing to clear cannot fail.
    if (command.reply?.ok) return this.done(command)
    if (command.command === 'files') this.unread++
    const out = this.writeOf(command)
    if (out) out.failed = true
    assert.deepEqual(this.gate.onDisk(), this.disk, 'who fails has changed nothing')
  }
  private writeOf({ command, input }: Command) {
    if (command !== 'save') return undefined
    const out = this.writes.get((input.chat as { id: string }).id)
    assert.ok(out, 'a save that the page has asked for')
    return out
  }
  // The store has done a command: it has what it has to have, and nothing else has gone.
  private done(given: Command): void {
    const { command, input, reply } = given
    const out = this.writeOf(given)
    // What was deleted, or has no room, can be refused here too.
    if (out && !reply?.ok && (this.deleted.has(out.id) || out.full))
      return assert.deepEqual(this.gate.onDisk(), this.disk, 'who refuses has changed nothing')
    assert.ok(reply?.ok, `the store does "${command}": ${reply?.code}`)
    const number = ++this.commands
    const before = this.disk
    const now = this.gate.onDisk()
    this.disk = now
    this.mustHave(command, number, out)
    const everywhere = (disk: OnDisk) =>
      new Set([...disk.files.values()].flatMap((files) => [...files.keys()]))
    const left = everywhere(now)
    for (const id of everywhere(before))
      if (!left.has(id)) {
        this.lost.set(id, number)
        this.everLost.add(id)
      }
    // "none of those that were named is saved again, also one that the store no longer had".
    if (command === 'remove' || command === 'clear' || command === 'setRetention')
      for (const id of this.wanted!.ids) this.deleted.add(id)
    if (command === 'previewRetention')
      this.old = [...this.kept].flatMap(([id, { day }]) => (this.days - day > 1 ? [id] : []))
    if (command === 'open') {
      const id = String(input.id)
      const has = now.files.get(id)
      const named = now.chats.get(id) ?? []
      const missing = named.filter((file) => !has?.has(file))
      this.reading = { named, missing, command: number }
    }
    if (!out) return
    const has = now.files.get(out.id)
    out.command = number
    out.missing = idsOf(out.questions).filter((id) => !has?.has(id))
    for (const question of out.questions) question.committed = true
    for (const id of out.missing) {
      this.lost.set(id, number)
      this.everLost.add(id)
    }
    if (out.id === this.chat.id && !this.taking && !this.leaving) this.spare = new Set()
  }
  // 0117: a conversation keeps its files up to its limit, the oldest go first; beyond the limit of all,
  // those of the conversation that was not saved for the longest time go, and not of this one. A
  // conversation goes when it is deleted, was shown when the history is cleared or a shorter time is
  // chosen, or, with the daily cleaning alone, when it is too old.
  private mustHave(command: string, number: number, out: Write | undefined) {
    const old = (kept: Kept) => this.keepsOneDay && this.days - kept.day > 1
    const wanted = this.wanted?.command === command ? this.wanted.ids : []
    if (command === 'setRetention') this.keepsOneDay = true
    const ages = command === 'prune'
    const without = (store: Store) =>
      new Map([...store].filter(([id, kept]) => !wanted.includes(id) && !(ages && old(kept))))
    const save = (store: Store): Store => {
      if (!out) return store
      const named = idsOf(out.questions)
      const had = (store.get(out.id)?.files ?? []).filter((id) => named.includes(id))
      const has = this.disk.files.get(out.id)
      // What the main process had when the save was asked for; more is no fault.
      const new_ = named.filter((id) => !had.includes(id) && (out.given.has(id) || has?.has(id)))
      const files = [...had, ...new_]
      for (const id of named) {
        if (files.length * SIZE <= IN_CHAT) break
        if (files.includes(id)) files.splice(files.indexOf(id), 1)
      }
      const next = new Map(store).set(out.id, { named, files, at: number, day: this.days })
      const size = () => [...next.values()].reduce((sum, { files }) => sum + files.length * SIZE, 0)
      while (size() > IN_ALL) {
        const [id, first] = [...next]
          .filter(([id, { files }]) => id !== out.id && files.length)
          .sort(([, one], [, other]) => one.at - other.at)[0]
        next.set(id, { ...first, files: first.files.slice(1) })
      }
      return next
    }
    const say = (one: string, files: Iterable<string>, named: Iterable<string>) =>
      `${one} (${[...named].map((id) => this.name(id))}) with ${[...files].map((id) => this.name(id)).sort()}`
    const is = [...this.disk.chats]
      .map(([id, named]) => say(id, this.disk.files.get(id)?.keys() ?? [], named))
      .sort()
      .join('; ')
    // Which of the two comes first, what is too old or the limit of all, is not said anywhere.
    const both = [without(save(this.kept)), save(without(this.kept))]
    const found = both.find(
      (store) =>
        [...store]
          .map(([id, { files, named }]) => say(id, files, named))
          .sort()
          .join('; ') === is
    )
    const [first] = both
    assert.ok(
      found,
      `after "${command}" the store has ${is || 'nothing'}, and should have ${
        [...first]
          .map(([id, { files, named }]) => say(id, files, named))
          .sort()
          .join('; ') || 'nothing'
      }`
    )
    this.kept = found
  }

  // --- the rules of F13 -------------------------------------------------------------------------------

  private heldBytes() {
    return [...this.bytes.keys()].filter((id) => this.host.held(id)).length * SIZE
  }
  // The files whose content must be had now, and why.
  private needed(): Map<string, string> {
    const needed = new Map<string, string>()
    for (const { file, takenAway } of this.coming)
      if (file && !takenAway) needed.set(file.id, 'is on its way')
    for (const { id } of this.beside) needed.set(id, 'stands beside the question')
    for (const question of this.chat.questions)
      for (const { file, missing } of question.files) {
        // What the store has had and taken again is known with its next answer.
        if (!missing && !(question.committed && this.lost.has(file.id)))
          needed.set(file.id, 'belongs to a message and is not shown as missing')
      }
    return needed
  }
  private mustBeHad() {
    for (const [id, why] of this.needed()) {
      const held = this.host.held(id)?.bytes
      const kept = [...this.disk.files.values()].find((files) => files.has(id))?.get(id)
      const content = held ?? kept
      assert.ok(content, `${this.name(id)} ${why}, and its content is gone`)
      assert.ok(this.bytes.get(id)!.equals(content), `the bytes of ${this.name(id)}`)
    }
  }
  private mustBeNowhere() {
    // In memory: only what the store does not have yet, or what a question under way needs.
    const uncommitted = this.chat.questions.filter(
      (question) =>
        !question.committed || this.writes.get(this.chat.id)?.questions.includes(question)
    )
    const wanted = new Set([
      ...this.coming.flatMap(({ file }) => (file ? [file.id] : [])),
      ...this.beside.map(({ id }) => id),
      ...idsOf(uncommitted),
      ...this.spare
    ])
    for (const id of this.bytes.keys())
      if (this.host.held(id) && !wanted.has(id))
        assert.fail(
          this.refused.has(id)
            ? `${this.name(id)} was taken away, and is held`
            : `${this.name(id)} is held, and nothing needs it: it is stored, thrown away or deleted`
        )
    // On the disk.
    for (const id of this.deleted)
      assert.ok(!this.disk.chats.has(id), 'a deleted conversation has come back')
    for (const [chat, files] of this.disk.files) {
      const named = this.disk.chats.get(chat)
      for (const [id, content] of files) {
        assert.ok(named?.includes(id), `${this.name(id)} is stored, and its conversation is not`)
        assert.ok(!this.refused.has(id), `${this.name(id)} was taken away, and is stored`)
        assert.ok(content.equals(this.bytes.get(id)!), `the stored bytes of ${this.name(id)}`)
      }
    }
  }
  check() {
    if (this.wrong.length) assert.fail(this.wrong.join('; '))
    this.mustBeHad()
    this.mustBeNowhere()
  }
  async end() {
    assert.ok(!this.open.held(), 'at the end the conversation is stored')
    assert.ok(!this.gate.first() && !this.leaving && !this.taking && !this.turn, 'nothing is out')
    const has = this.disk.files.get(this.chat.id)
    const here = this.disk.chats.has(this.chat.id)
    for (const id of here ? idsOf(this.chat.questions, true) : [])
      assert.ok(has?.has(id) || this.lost.has(id), `${this.name(id)} is not stored at the end`)
    // And the program gives what a question would need.
    for (const id of this.needed().keys()) {
      const result = await this.gate.through(() => this.host.files([id]))
      const data = result.ok && result.files.get(id)?.data
      assert.equal(data, this.bytes.get(id)!.toString('base64'), `${this.name(id)} is given`)
    }
    this.check()
  }
}

// --- the orders ----------------------------------------------------------------------------------------

// A situation to begin with: the events that lead there, each done and answered at once.
interface Situation {
  readonly name: string
  // How many files the other conversation in the history has; there is none without.
  readonly other?: number
  readonly events: readonly string[]
  // The length of all orders from here, and their events; the drawn ones have all events.
  readonly length: number
  readonly only: RegExp
}
const FILES = 'a file is given|the file stands beside|taken away'
const ASKING = 'the question is|the answer ends|the question goes out'
const STORE = 'the store|the answer to'
const LEAVING = 'the user|a new conversation|is opened'

const sent = ['a file is given', 'the file stands beside the question', 'the question is sent']
const asked = [...sent, 'the answer ends']
const stored = [...asked, 'the store does "save" and answers']
const unsaved = [...asked, 'the store fails at "save"']
const SITUATIONS: readonly Situation[] = [
  {
    name: 'a new conversation',
    events: [],
    length: 8,
    only: RegExp(`${FILES}|${ASKING}|${STORE}`)
  },
  {
    name: 'a file on its way, and a question whose save is under way',
    events: [...asked, 'a file is given'],
    length: 4,
    only: RegExp(`${FILES}|${ASKING}|${STORE}|is deleted`)
  },
  {
    name: 'a stored question with its file',
    events: stored,
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}|the conversation is deleted`)
  },
  {
    name: 'a question with its file whose save has failed',
    events: unsaved,
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}|tried again`)
  },
  {
    name: 'a save has failed, and the question is carried on',
    events: [
      ...unsaved,
      'the question is carried on',
      'the store fails at "save"',
      'the user throws it away'
    ],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}|${FILES}`)
  },
  {
    name: 'a stored question is carried on, and the old conversation can be deleted',
    events: [...stored, 'the question is carried on'],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|deleted|tried again`)
  },
  {
    name: 'the history is shown, and the open conversation with its file is not stored',
    other: 1,
    events: [...unsaved, 'the history is shown'],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|tried again|the history is cleared`)
  },
  {
    name: 'a conversation is open that has lost one of the two files of its question',
    other: 2,
    events: [
      ...stored,
      ...stored,
      'the other conversation is opened',
      'the store does "open" and answers'
    ],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}`)
  },
  {
    name: 'the store is at its limits',
    other: 1,
    events: [...stored, ...stored],
    length: 5,
    only: RegExp(`${FILES}|${ASKING}|${STORE}|the other conversation`)
  },
  {
    name: 'the save that takes more than the limits allow is under way',
    other: 1,
    events: [...stored, ...stored, ...asked],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}|deleted`)
  },
  {
    name: 'the memory is full of files that are not stored',
    events: [
      ...unsaved,
      ...sent,
      'the answer ends',
      'the store fails at "save"',
      ...sent.slice(0, 2)
    ],
    length: 5,
    only: RegExp(`${FILES}|${ASKING}|${STORE}|tried again`)
  },
  {
    name: 'days have passed',
    events: [
      ...stored,
      'a shorter time is asked for',
      'the store does "previewRetention" and answers',
      'a shorter time is chosen',
      'the store does "setRetention" and answers',
      'two days pass'
    ],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|shorter time|by age|${LEAVING}`)
  },
  {
    name: 'the question about a shorter time shows the open conversation, which is too old',
    events: [
      ...stored,
      'a shorter time is asked for',
      'the store does "previewRetention" and answers',
      'a shorter time is chosen',
      'the store does "setRetention" and answers',
      'two days pass',
      'a shorter time is asked for',
      'the store does "previewRetention" and answers'
    ],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|time is chosen|by age|is opened`)
  },
  {
    name: 'the conversation finds no room',
    events: [...sent, 'the conversation finds no room'],
    length: 5,
    only: RegExp(`${ASKING}|${STORE}|${LEAVING}|room again|tried again`)
  }
]

async function begin(gate: GatedStore, situation: Situation): Promise<World> {
  await gate.empty()
  const world = new World(gate)
  gate.shut()
  const events = [...situation.events]
  if (situation.other) {
    // The other one is written like the open one, and then left.
    const file = ['a file is given', 'the file stands beside the question']
    const rest = ['the question is sent', 'the answer ends', 'the store does "save" and answers']
    const first = [...file, ...(situation.other > 1 ? file : []), ...rest]
    events.unshift(...first, 'a new conversation is begun')
  }
  for (const wanted of events) {
    const { id } = world.chat
    const events = world.events()
    const event = events.find(({ name }) => name === wanted)
    assert.ok(event, `"${wanted}" can happen: ${events.map(({ name }) => name)}`)
    await happens(event)
    if (situation.other && !world.other && world.chat.id !== id) world.other = id
    // What the program reads for it is read.
    for (;;) {
      const read = world.events().find(({ name }) => name === 'the store does "files" and answers')
      if (!read) break
      await happens(read)
    }
  }
  return world
}
// An event can wait for others: only what it does by itself is waited for. The store is awaited.
async function happens({ name, run }: Event) {
  const work = run()
  if (/^the store/.test(name)) await work
  else void Promise.resolve(work).catch((error: unknown) => broken.push(error))
  await settled()
  if (broken.length) throw broken.splice(0)[0]
}
const broken: unknown[] = []

// Runs one order. What was looked at in an order before is not looked at again (`known` events).
async function order(
  gate: GatedStore,
  situation: Situation,
  length: number,
  known: number,
  choose: (events: readonly Event[], at: number) => Event | undefined
) {
  const names: string[] = []
  try {
    const world = await begin(gate, situation)
    if (!known) world.check()
    for (let at = 0; at < length; at++) {
      const event = choose(world.events(), at)
      if (!event) break
      names.push(event.name)
      await happens(event)
      if (at >= known) world.check()
    }
    names.push('and then all goes well')
    for (let more = 0, next = world.finish(); next; next = world.finish()) {
      assert.ok(more++ < 40, 'it comes to an end')
      names.push(next.name)
      await happens(next)
      world.check()
    }
    await world.end()
    if (broken.length) throw broken.splice(0)[0]
  } catch (error) {
    const { message } = error as Error
    throw new Error(`${situation.name}: ${names.join(' → ')}: ${message}`, { cause: error })
  } finally {
    await gate.empty()
  }
}

async function everyOrder(gate: GatedStore, situation: Situation) {
  const chosen: number[] = []
  let known = 0
  for (let orders = 1; ; orders++) {
    const widths: number[] = []
    await order(gate, situation, situation.length, known, (all, at) => {
      const events = all.filter(({ name }) => situation.only.test(name))
      if (!events.length) return undefined
      widths.push(events.length)
      return events[(chosen[at] ??= 0)]
    })
    chosen.length = widths.length
    while (chosen.length && chosen.at(-1)! + 1 >= widths[chosen.length - 1]) chosen.pop()
    if (!chosen.length) return orders
    chosen[chosen.length - 1]++
    known = chosen.length - 1
  }
}

// Long orders, drawn with a fixed seed: the same ones in each run.
async function drawnOrders(gate: GatedStore, situation: Situation, count: number, length: number) {
  let seed = SITUATIONS.indexOf(situation) + 1
  // mulberry32
  const draw = (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below
  }
  for (let made = 0; made < count; made++)
    await order(gate, situation, length, 0, (events) => events[draw(events.length)])
}

// Each situation has a store of its own; several run beside one another.
const LANES = 4
const gates: GatedStore[] = []
after(async () => {
  for (const gate of gates) await gate.close()
})
async function inEach(work: (gate: GatedStore, situation: Situation) => Promise<void>) {
  while (gates.length < LANES)
    gates.push(
      await openGatedStore({
        attachmentBytesPerChat: IN_CHAT,
        attachmentBytesTotal: IN_ALL,
        bytesPerChat: TEXT
      })
    )
  const left = [...SITUATIONS]
  const failures: unknown[] = []
  await Promise.all(
    gates.map(async (gate) => {
      for (let next = left.shift(); next; next = left.shift())
        await work(gate, next).catch((error: unknown) => failures.push(error))
    })
  )
  if (failures.length) assert.fail(failures.map((error) => (error as Error).message).join('\n'))
}

test('F13: every file can be had until it is stored, taken away, thrown away or deleted, in every order of events', async () => {
  await inEach(async (gate, situation) => {
    const orders = await everyOrder(gate, situation)
    assert.ok(orders > 100, `orders from "${situation.name}": ${orders}`)
  })
})

test('F13: and in long orders of events, drawn', async () => {
  await inEach((gate, situation) => drawnOrders(gate, situation, 500, 25))
})
