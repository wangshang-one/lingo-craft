import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  afterSending,
  createConversationStore,
  leaveConversation,
  type ConversationStore,
  type Field,
  type Left,
  type Written
} from '../src/renderer/src/features/assistant/conversation-store'

// One folder (0136), package 1b, F12: the open conversation with the assistant (decision 15), in
// every order of events. A world of its own stands around the real module: a store on the disk
// whose writes answer late, a user, an answer that ends, a card that writes, a reading that is
// late or fails. The tests go through all orders of these events up to a length, not through chosen
// ones, and through long ones that are drawn; after each event everything that can go on by itself has done so, and then the
// rules of F12 are looked at. The shortest order that breaks one stands in the message.

const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

interface Event {
  readonly name: string
  readonly run: () => void
}
interface World {
  // What can happen now.
  events(): Event[]
  // After each event.
  check(): void
  // What can still be brought to its end, all of it well: undefined when nothing is out.
  finish(): Event | undefined
  end(): void
}
// All orders up to this length. Returns how many there were.
async function everyOrder(length: number, begin: () => World): Promise<number> {
  async function through(limit: number) {
    const chosen: number[] = []
    let orders = 0
    for (;;) {
      const world = begin()
      const names: string[] = []
      const widths: number[] = []
      const step = async ({ name, run }: Event) => {
        names.push(name)
        run()
        await settled()
        world.check()
      }
      try {
        world.check()
        for (let at = 0; at < limit; at++) {
          const events = world.events()
          if (!events.length) break
          widths.push(events.length)
          await step(events[(chosen[at] ??= 0)])
        }
        if (names.length) names.push('and then all goes well')
        for (let more = 0, next = world.finish(); next; next = world.finish()) {
          assert.ok(more++ < 40, 'it comes to an end')
          await step(next)
        }
        world.end()
      } catch (error) {
        const { message } = error as Error
        throw new Error(`${names.join(' → ')}: ${message}`, { cause: error })
      }
      orders++
      chosen.length = widths.length
      while (chosen.length && chosen.at(-1)! + 1 >= widths[chosen.length - 1]) chosen.pop()
      if (!chosen.length) return orders
      chosen[chosen.length - 1]++
    }
  }
  try {
    return await through(length)
  } catch (longest) {
    for (let limit = 1; limit < length; limit++) await through(limit)
    throw longest
  }
}

// Long orders, drawn with a fixed seed: the same ones in each run. What only a late event of a long
// order shows (the third write, a second leaving) is out of reach for all orders.
async function drawnOrders(count: number, length: number, begin: () => World) {
  let seed = 1
  // mulberry32
  const draw = (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below
  }
  for (let order = 0; order < count; order++) {
    const world = begin()
    const names: string[] = []
    const step = async ({ name, run }: Event) => {
      names.push(name)
      run()
      await settled()
      world.check()
    }
    try {
      for (let at = 0; at < length; at++) {
        const events = world.events()
        if (!events.length) break
        await step(events[draw(events.length)])
      }
      names.push('and then all goes well')
      for (let more = 0, next = world.finish(); next; next = world.finish()) {
        assert.ok(more++ < 60, 'it comes to an end')
        await step(next)
      }
      world.end()
    } catch (error) {
      const { message } = error as Error
      throw new Error(`${names.join(' → ')}: ${message}`, { cause: error })
    }
  }
}

// --- the store on the disk and the conversation on the page -----------------------------------------

// What the stored copy holds, as the main process says it.
interface Saved {
  readonly parts: readonly string[]
}
interface Write {
  readonly shown: number
  readonly number: number
  readonly id: string
  readonly parts: readonly string[]
  answer(result: Written): void
}
const lacks = (all: readonly string[], some: readonly string[]) =>
  some.filter((part) => !all.includes(part))

// The page with its open conversation. Everything in it that the store must have is a part: a
// question, an answer, the state or the record of a card.
class Page {
  readonly disk = new Map<string, readonly string[]>([
    ['this one', ['1']],
    ['another one', ['old']]
  ])
  id = 'this one'
  parts: readonly string[] = ['1']
  // Counts the conversations that were shown.
  shown = 0
  // What a later state has dropped: the store may still have it.
  private readonly dropped: string[] = []
  readonly writes: Write[] = []
  readonly wrong: string[] = []
  private last: Written | null = null
  private refused = false
  private made = 1
  readonly waiting = new Set<string>()
  // Something came in the middle of a turn: an answer that is on its way does not know of it.
  between = false
  readonly store: ConversationStore<Saved>

  constructor() {
    this.store = createConversationStore<Saved>(
      () => this.write(),
      (last: Written) => this.told(last)
    )
  }
  // A rule that is broken inside a call of the module is told after the event.
  must(holds: boolean, what: string) {
    if (!holds) this.wrong.push(what)
  }
  // What the disk does not have, and what it has of the conversation that is shown.
  get missing() {
    return lacks(this.disk.get(this.id) ?? [], this.parts)
  }
  // Each state of the conversation is a list of its own.
  private kept: readonly string[] = this.parts
  get differs() {
    return this.kept !== this.parts
  }
  get out() {
    return this.writes.some(({ shown }) => shown === this.shown)
  }
  // The writes that have begun, whatever came of them.
  begun = 0
  onWrite: () => void = () => {}
  private write(): Promise<{ result: Written; saved?: Saved }> {
    this.must(!this.out, 'at most one write of a conversation is out')
    this.begun++
    this.onWrite()
    return new Promise((resolve) => {
      const write: Write = {
        shown: this.shown,
        number: this.store.number,
        id: this.id,
        parts: this.parts,
        answer: (result) => {
          this.writes.splice(this.writes.indexOf(write), 1)
          this.answering = write
          this.lastResult = { shown: write.shown, result }
          if (write.shown === this.shown) queueMicrotask(() => this.onEnd())
          if (result !== 'stored') return resolve({ result })
          this.disk.set(write.id, write.parts)
          if (write.shown === this.shown) {
            this.kept = write.parts
            this.upTo = write.number
          }
          resolve({ result, saved: { parts: write.parts } })
        }
      }
      this.writes.push(write)
    })
  }
  onEnd: () => void = () => {}
  // The number of the last write that succeeded.
  private upTo = 0
  private answering: Write | null = null
  lastResult: { readonly shown: number; readonly result: Written } | null = null
  private told(last: Written) {
    this.must(this.answering?.shown === this.shown, 'a late reply of a conversation before is told')
    if (last === 'stored') this.must(!this.differs, '"stored" is told, and a part is missing')
    this.last = last
    if (last !== 'stored') this.refused = true
  }
  add(what: string) {
    const part = `${what} ${++this.made}`
    this.parts = [...this.parts, part]
    const before = this.store.number
    const number = this.store.changed()
    this.must(number === this.store.number && number > before, 'a change has a new number')
    return { part, number }
  }
  // Something that the page waits for: it must come to an end.
  waitFor<T>(what: string, promise: Promise<T>, then: (value: T) => void) {
    const name = `${what} ${++this.made}`
    this.waiting.add(name)
    void promise.then(
      (value) => {
        this.waiting.delete(name)
        then(value)
      },
      (error) => this.must(false, `${what}: ${String(error)}`)
    )
  }
  save(what: string) {
    const { shown } = this
    this.quiet = false
    // "Is tried again with the next change, at a closing and before the conversation goes."
    if (this.differs && !this.out && !this.store.pending()) this.due = { what, begun: this.begun }
    this.waitFor(what, this.store.store(), (stored) => {
      if (shown !== this.shown) return
      if (stored) this.must(!this.differs, '"stored" is answered, and a part is missing')
      else
        this.must(this.differs || this.between, '"not stored" is answered, and nothing is missing')
    })
  }
  // A change that nobody asks to be stored.
  change(what: string) {
    if (!this.out) this.quiet = true
    this.add(what)
  }
  private quiet = false
  // A try that has to reach the disk.
  private due: { readonly what: string; readonly begun: number } | null = null
  // A later state may have dropped a record.
  drop(part: string) {
    this.parts = this.parts.filter((one) => one !== part)
    this.dropped.push(part)
    this.store.changed()
    this.save('the saving without the record')
  }
  // "Who must have something stored first (a card before it writes) waits for a write that has its
  // number and that says that it holds just this."
  record(go: (mayWrite: boolean) => void) {
    const { part, number } = this.add('the record of a card')
    const { shown } = this
    // One that has just failed may still have to be told to who waits.
    let failed = !this.out && !!this.store.pending() && this.lastResult?.result !== 'stored'
    this.failing.add(() => (failed = true))
    this.save('the saving')
    this.waitFor('the card', this.store.upTo(number), (saved: Saved | null) => {
      if (saved) {
        this.must(shown === this.shown, 'a card of a conversation that has gone is let go')
        this.must(
          saved.parts === this.kept,
          'the card is told of another write than the stored one'
        )
        this.must(
          saved.parts.includes(part) || this.dropped.includes(part),
          'the card gets a stored copy without its record'
        )
      } else
        this.must(failed || shown !== this.shown, 'the card is refused, and nothing has failed')
      go(!!saved && saved.parts.includes(part))
    })
    return part
  }
  private readonly failing = new Set<() => void>()
  show(id: string, parts: readonly string[]) {
    this.id = id
    this.parts = [...parts]
    this.kept = this.parts
    this.shown++
    this.quiet = false
    this.last = null
    this.refused = false
    this.store.replaced()
    this.upTo = this.store.number
    this.must(!this.store.held(), 'nothing is held of a conversation that has just come')
    this.must(!this.store.pending(), 'and no write of it is out')
  }
  // The thread of the database is a queue: the first write is answered first.
  answers(results: readonly Written[]): Event[] {
    const [write] = this.writes
    if (!write) return []
    const whose = write.shown === this.shown ? 'the write' : 'the write of the one before'
    return results.map((result) => ({
      name: `${whose} of ${write.parts.length} parts ${ENDS[result]}`,
      run: () => {
        if (result !== 'stored') for (const fail of this.failing) fail()
        write.answer(result)
      }
    }))
  }
  check() {
    assert.deepEqual(this.wrong, [], this.wrong[0])
    if (this.due)
      assert.ok(this.begun > this.due.begun, `nothing is written, and it was due: ${this.due.what}`)
    this.due = null
    assert.equal(this.store.held(), this.differs, 'it says whether everything is stored')
    assert.equal(this.store.stored(), this.upTo, 'and up to which number')
    assert.equal(this.store.pending() !== null, this.out, 'and whether a write is out')
    const older = lacks([...this.parts, ...this.dropped], this.disk.get(this.id) ?? [])
    assert.deepEqual(older, [], 'what is shown is what the store has or something newer')
    if (!this.writes.length)
      assert.deepEqual([...this.waiting], [], 'nobody waits for a write when none is out')
    if (this.out) return
    if (this.lastResult?.shown === this.shown) {
      const { result } = this.lastResult
      if (result !== 'stored') assert.equal(this.last, result, 'the page is told what has failed')
      else
        assert.ok(
          !this.differs || this.quiet,
          'what has changed meanwhile goes with the next write, which follows by itself'
        )
    }
    if (!this.differs && this.refused)
      assert.equal(this.last, 'stored', 'the page is told that it is stored again')
  }
}
const ENDS: Readonly<Record<Written, string>> = {
  stored: 'succeeds',
  failed: 'fails',
  full: 'finds it full'
}

// --- the store alone --------------------------------------------------------------------------------

test('F12: two numbers and one write at a time, in every order of changes, writes, cards and another conversation', async (t) => {
  const orders = await everyOrder(6, () => {
    const page = new Page()
    let changes = 0
    let record: string | null = null
    let closings = 0
    return {
      events() {
        const events: Event[] = []
        if (changes < 3) {
          events.push({
            name: 'a question is sent',
            run: () => (changes++, page.add('a question'), page.save('the question'))
          })
          events.push({
            name: 'a card changes, nobody asks',
            run: () => (changes++, page.change('the state of a card'))
          })
        }
        if (record === null)
          events.push({
            name: 'a card records and waits',
            run: () => (record = page.record(() => {}))
          })
        else if (page.parts.includes(record))
          events.push({ name: 'its record is dropped', run: () => page.drop(record!) })
        if (!closings)
          events.push({
            name: 'the program closes',
            run: () => (closings++, page.save('the closing'))
          })
        if (!page.shown)
          events.push({
            name: 'another conversation is shown',
            run: () => page.show('another one', page.disk.get('another one')!)
          })
        return [...events, ...page.answers(['stored', 'failed', 'full'])]
      },
      check: () => page.check(),
      finish() {
        if (page.writes.length) return page.answers(['stored'])[0]
        return page.store.held()
          ? { name: 'it is tried again', run: () => page.save('the next try') }
          : undefined
      },
      end() {
        assert.deepEqual(page.missing, [], 'everything is stored in the end')
        assert.deepEqual([...page.waiting], [], 'nobody waits any more')
      }
    }
  })
  t.diagnostic(`${orders} orders`)
})

test('F12: who asks for a number that is stored already gets what that write said', async () => {
  let saves = 0
  const store = createConversationStore<number>(
    () => Promise.resolve({ result: 'stored', saved: ++saves }),
    () => {}
  )
  const number = store.changed()
  assert.equal(await store.store(), true)
  const answer = await Promise.race([store.upTo(number), settled().then(() => 'no answer')])
  assert.equal(answer, 1)
  assert.equal(await store.store(), true, 'nothing newer is left')
  assert.equal(saves, 1, 'and nothing is written again')
})

// --- the leaving ------------------------------------------------------------------------------------

type Way = 'another one' | 'the same one' | 'a new one' | 'send in a new one'

// How often each event may come. In all orders up to a length, typing and sending come only where
// they can matter; in the drawn ones each may come at any moment.
const FEW = { left: 1, typed: 1, sent: 1, asked: 2, card: 2, second: 1, writes: 1, closings: 1 }
const MANY = { left: 3, typed: 4, sent: 3, asked: 6, card: 4, second: 2, writes: 2, closings: 3 }

class Leave {
  readonly page = new Page()
  field: Field = { text: 'words', typed: 1 }
  // The changed text of two cards, '' when one is not changed. Only the first one writes.
  private readonly cards = ['', '']
  writing = false
  private sending = false
  private under: { readonly taken: Field } | null = null
  private question: { answer(away: boolean): void } | null = null
  private reading: { come(): void; fail(): void } | null = null
  // Held when the user was asked last, and what has come since then.
  private asked: { readonly held: readonly string[]; agreed: boolean } | null = null
  private since: string[] = []
  // Since the leaving stands at its first step (again) a write has begun, or was still out then.
  private tried = false
  // The other one is there, and a write that is out is waited for.
  private handing = false
  private begun = this.state
  private went = false
  // It was told that a card is writing. The card can have ended since then.
  private wrote = false
  private ended: 'stays' | 'fails' | null = null
  private left = 0
  private justLeft = false
  private readonly count = {
    typed: 0,
    card: 0,
    second: 0,
    sent: 0,
    answer: 0,
    writes: 0,
    closings: 0
  }

  constructor(
    readonly way: Way,
    private readonly most = FEW
  ) {
    this.page.onWrite = () => {
      this.tried = true
      this.handing = false
    }
    this.page.onEnd = () => {
      if (this.handing && !this.page.out) this.tried = false
    }
  }

  // What must not have changed since the reading began.
  private get state() {
    const { store } = this.page
    const cards = this.cards.join('\n')
    return { number: store.number, stored: store.stored(), cards }
  }
  private get held() {
    return [...this.page.missing, ...this.cards.filter(Boolean)]
  }
  private add(what: string) {
    this.since.push(this.page.add(what).part)
    this.page.save(what)
  }
  private send(taken: Field) {
    const before = this.field
    this.field = afterSending(before, taken)
    this.page.must(
      this.field.text === (before.typed === taken.typed ? '' : before.text),
      'the field is emptied only when nobody has typed since its text was taken'
    )
    this.add(`the question "${taken.text}"`)
  }
  // "If the user stays, or the reading fails, everything is as it was."
  private mustGoOn(what: string) {
    this.page.must(this.ended !== 'stays', `it ${what}, and the user has said to stay`)
    this.page.must(this.ended !== 'fails', `it ${what}, and the reading has failed`)
  }
  private leave() {
    const { page, way } = this
    const world = this
    this.left++
    this.justLeft = true
    this.under = { taken: this.field }
    this.went = false
    this.wrote = false
    this.asked = null
    this.ended = null
    this.since = []
    this.tried = page.out
    this.handing = false
    const { shown } = page
    void leaveConversation<Pick<Page, 'id' | 'parts'>>({
      store: page.store,
      writing: () => {
        this.wrote ||= this.writing
        return this.writing
      },
      cards: () => this.cards.filter(Boolean).join('\n'),
      ask: () => {
        this.mustGoOn('asks again')
        page.must(!this.question && !this.reading, 'one step of the leaving at a time')
        page.must(this.held.length > 0, 'the user is asked, and nothing is held')
        page.must(
          this.tried || !page.missing.length,
          'the user is asked, and it was not tried to store it before'
        )
        this.asked = { held: this.held, agreed: false }
        this.since = []
        return new Promise((resolve) => {
          this.question = {
            answer: (away) => {
              this.question = null
              this.tried = page.out
              if (away) this.asked!.agreed = true
              else this.ended = 'stays'
              resolve(away)
            }
          }
        })
      },
      read: () => {
        this.mustGoOn('reads')
        page.must(!this.question && !this.reading, 'one step of the leaving at a time')
        const covered = this.asked?.agreed ? [...this.asked.held, ...this.since] : []
        page.must(
          page.between || !lacks(covered, this.held).length,
          'the other conversation is read before the open one is stored'
        )
        this.begun = this.state
        this.handing = false
        const next =
          way === 'the same one'
            ? { id: page.id, parts: [...page.disk.get(page.id)!] }
            : way === 'another one'
              ? { id: way, parts: [...page.disk.get(way)!] }
              : { id: `a new one ${this.left}`, parts: [] }
        const comes = () => {
          this.tried = false
          this.handing = true
        }
        if (way === 'a new one' || way === 'send in a new one') {
          comes()
          return Promise.resolve(next)
        }
        return new Promise((resolve) => {
          this.reading = {
            come: () => ((this.reading = null), comes(), resolve(next)),
            fail: () => ((this.reading = null), (this.ended = 'fails'), resolve(null))
          }
        })
      },
      go: (next: Pick<Page, 'id' | 'parts'>) => {
        this.mustGoOn('goes')
        page.must(!page.out, 'it goes, and a write of it is out')
        for (const [what, now] of Object.entries(this.state))
          page.must(
            now === this.begun[what as keyof Leave['begun']],
            `it goes, and this is another than when the reading began: ${what}`
          )
        page.must(!this.went, 'it goes once')
        page.must(!this.writing, 'a card that is writing keeps the conversation')
        const lost = this.held
        const agreed = this.asked?.agreed ? this.asked.held : []
        const gone = lacks(agreed, lost)
        page.must(!gone.length, `gone, neither stored nor thrown away as it stood: ${gone.join()}`)
        this.went = true
        this.handing = false
        this.cards.fill('')
        page.show(next.id, next.parts)
        if (way === 'send in a new one') this.send(this.under!.taken)
      }
    }).then(
      (left: Left) => {
        this.under = null
        page.must((left === 'gone') === this.went, `it says "${left}"`)
        page.must(this.went === page.shown > shown, 'who stays has the conversation')
        if (left === 'stayed')
          page.must(this.ended === 'stays', 'it stays, and the user did not say so')
        if (left === 'failed')
          page.must(this.ended === 'fails', 'it failed, and the reading did not')
        if (left === 'writing') page.must(this.wrote, 'no card was writing')
      },
      (error: unknown) => page.must(false, `the leaving: ${String(error)}`)
    )
  }

  events(): Event[] {
    const { page, count } = this
    const events: Event[] = []
    const event = (name: string, run: () => void) => events.push({ name, run })
    if (this.left < this.most.left && !this.under)
      event(`leaves for ${this.way}`, () => this.leave())
    if (count.answer + count.sent < this.most.asked)
      event('an answer ends', () => (count.answer++, this.add('an answer')))
    if (count.card < this.most.card && !this.writing)
      event('the user changes a card', () => (this.cards[0] = `text ${++count.card} on a card`))
    if (count.second < this.most.second && this.writing)
      event('the user changes a second card', () => {
        this.cards[1] = `text ${++count.second} on the second card`
      })
    // It tries the write again. Something else then keeps the program open, so nothing follows.
    if (count.closings < this.most.closings && (this.under || page.store.held()))
      event('the program closes, and that is called off', () => {
        count.closings++
        page.save('the closing')
      })
    // For the store a question that is sent is an answer that ends, and the leaving never sees the
    // field. So in three of the ways the user types directly after the leaving has begun, and sends
    // when it has ended. Where a question goes with the leaving, and in the drawn orders, both come
    // at any time.
    const goesAlong = this.way === 'send in a new one' || this.most === MANY
    if (count.typed < this.most.typed && (goesAlong || this.justLeft)) {
      event('the user types on', () => this.type(`${this.field.text} and ${++count.typed}`))
      if (goesAlong)
        event(
          'the user types the same words anew',
          () => (count.typed++, this.type(this.field.text))
        )
    }
    if (
      count.sent < this.most.sent &&
      count.answer + count.sent < this.most.asked &&
      !this.under &&
      this.field.text
    )
      if (goesAlong || this.left)
        event('the question is sent', () => (count.sent++, this.send(this.field)))
    if (count.writes < this.most.writes && !this.writing)
      event('a card begins to write', () => {
        count.writes++
        this.writing = true
        this.since.push(
          page.record((mayWrite) => {
            if (mayWrite) this.sending = true
            else this.writing = false
          })
        )
      })
    if (this.sending) event('the card has written', () => this.written())
    if (this.question) {
      event('the user stays', () => this.question!.answer(false))
      event('the user throws it away', () => this.question!.answer(true))
    }
    if (this.reading) {
      event('the other one has been read', () => this.reading!.come())
      event('the reading fails', () => this.reading!.fail())
    }
    return [...events, ...page.answers(['stored', 'failed', 'full'])].map(({ name, run }) => ({
      name,
      run: () => {
        this.justLeft = false
        run()
      }
    }))
  }
  private type(text: string) {
    this.field = { text, typed: this.field.typed + 1 }
  }
  private written() {
    this.sending = false
    this.writing = false
    this.cards[0] = ''
    this.add('the state of a card')
  }
  check() {
    this.page.check()
    if (!this.page.writes.length && !this.question && !this.reading)
      assert.equal(this.under, null, 'the leaving comes to an end')
  }
  finish(): Event | undefined {
    const { page } = this
    if (page.writes.length) return page.answers(['stored'])[0]
    if (this.sending) return { name: 'the card has written', run: () => this.written() }
    if (this.reading)
      return { name: 'the other one has been read', run: () => this.reading!.come() }
    if (this.question)
      return { name: 'the user throws it away', run: () => this.question!.answer(true) }
    if (page.store.held())
      return { name: 'it is tried again', run: () => page.save('the next try') }
    return undefined
  }
  end() {
    assert.deepEqual(this.page.missing, [], 'everything is stored in the end')
    assert.equal(this.under, null, 'the leaving has ended')
  }
}

for (const way of ['another one', 'the same one', 'a new one', 'send in a new one'] as const)
  test(`F12: the way to leave a conversation, in every order of events: ${way}`, async (t) => {
    // The leaving does not know whether the other one is the same: it is that one that goes further.
    const length = way === 'send in a new one' || way === 'another one' ? 6 : 7
    const orders = await everyOrder(length, () => new Leave(way))
    t.diagnostic(`${orders} orders`)
  })

for (const way of ['another one', 'the same one', 'a new one', 'send in a new one'] as const)
  test(`F12: the way to leave a conversation, in long orders that are drawn: ${way}`, () =>
    drawnOrders(8000, 24, () => new Leave(way, MANY)))

// Three orders by name. What counts in them is a write that is out while the other one is read:
// the numbers differ before it and after it, so that `held()` alone says nothing.
async function inOrder(world: Leave, ...steps: readonly (string | (() => void))[]) {
  for (const step of steps) {
    if (typeof step === 'string') {
      const event = world.events().find(({ name }) => name.startsWith(step))
      assert.ok(event, `"${step}" can happen: ${world.events().map(({ name }) => name)}`)
      event.run()
    } else step()
    await settled()
    world.check()
  }
}
async function toTheEnd(world: Leave) {
  for (let more = 0, next = world.finish(); next; next = world.finish()) {
    assert.ok(more++ < 20, 'it comes to an end')
    await inOrder(world, () => next!.run())
  }
  world.end()
}
const READ = ['another one', 'the same one'] as const

// The store of the program takes the newest number with each write, and a change after the question
// begins the leaving again; and how many turns lie between the end of a write and the next step is
// its own matter. So here the store is one of the test, which only counts.
class Counts {
  stands = 4
  out: Promise<void> | null = null
  asked = 0
  private reads = 0
  readonly went: string[] = []
  constructor(readonly number: number) {}
  // A write that ends after so many turns. `then` runs in the step in which it ends.
  begin(turns: number, then: () => void) {
    this.out = (async () => {
      for (let turn = 0; turn < turns; turn++) await settled()
      this.out = null
      then()
    })()
  }
  leave(ask: () => void, reading: () => Promise<void>) {
    const counts = this
    return leaveConversation<string>({
      store: {
        number: counts.number,
        stored: () => counts.stands,
        held: () => counts.stands !== counts.number,
        pending: () => counts.out,
        store: () => Promise.resolve(counts.stands === counts.number),
        changed: () => assert.fail('nothing changes'),
        async upTo(number: number) {
          while (counts.stands < number && counts.out) await counts.out
          return counts.stands < number ? null : {}
        },
        replaced: () => undefined
      },
      writing: () => false,
      cards: () => '',
      async ask() {
        if (!counts.asked++) ask()
        return true
      },
      async read() {
        const read = `reading ${++counts.reads}, begun with ${counts.stands}`
        await reading()
        return read
      },
      go(next: string) {
        assert.equal(counts.out, null, 'it goes, and a write of it is out')
        counts.went.push(next)
      }
    })
  }
}
const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await settled()
}
test('F12: a write of number 5 is out while the conversation is at 6, and succeeds while the other one is read: it is read again', async () => {
  const counts = new Counts(6)
  const left = await counts.leave(
    () => counts.begin(2, () => (counts.stands = 5)),
    () => turns(5)
  )
  assert.equal(left, 'gone')
  assert.deepEqual(counts.went, ['reading 2, begun with 5'])
})
test('F12: a write is out at the hand-over, and with its end a closing begins another one: that one is waited for too', async () => {
  const counts = new Counts(5)
  // The first one fails, the second one succeeds.
  const left = await counts.leave(
    () => counts.begin(6, () => counts.begin(6, () => (counts.stands = 5))),
    () => turns(1)
  )
  assert.equal(left, 'gone')
  assert.deepEqual(counts.went, ['reading 2, begun with 5'])
})
for (const way of READ) {
  test(`F12: a write is out while another change comes and the user throws away, and it succeeds: ${way}`, async () => {
    const world = new Leave(way)
    await inOrder(world, 'an answer ends', 'leaves for', 'the write of 2 parts fails')
    await inOrder(world, 'the program closes', 'an answer ends', 'the user throws it away')
    await inOrder(world, 'the write of 2 parts succeeds')
    await toTheEnd(world)
    assert.deepEqual(world.page.disk.get('this one')?.length, 3, 'both are stored')
  })
  for (const comes of ['before', 'after'] as const)
    test(`F12: nothing is out when the user throws away, a closing tries it again while the other one is read, and its answer comes ${comes} the end of the reading: ${way}`, async () => {
      const world = new Leave(way)
      await inOrder(world, 'an answer ends', 'leaves for', 'the write of 2 parts fails')
      await inOrder(world, 'the user throws it away', 'the program closes')
      const end = ['the other one has been read', 'the write of 2 parts succeeds']
      await inOrder(world, ...(comes === 'after' ? end : end.reverse()))
      assert.equal(world.page.shown, 0, 'it is still there, and the reading begins again')
      await toTheEnd(world)
      assert.equal(world.page.shown, 1)
      assert.equal(world.page.disk.get('this one')?.length, 2, 'what was thrown away was stored')
    })
  // Between the end of the write and the next step of who waits lie a few turns of the queue: the
  // closing comes in each of them.
  for (const result of ['fails', 'finds it full'])
    test(`F12: the write that is waited for at the hand-over ${result}, and a closing begins another before the waiting goes on: that one is waited for too: ${way}`, async (t) => {
      let waited = 0
      for (let turns = 0; turns < 12; turns++) {
        const world = new Leave(way)
        const { page } = world
        await inOrder(world, 'an answer ends', 'leaves for', 'the write of 2 parts fails')
        await inOrder(world, 'the user throws it away', 'the program closes')
        await inOrder(world, 'the other one has been read')
        assert.equal(page.shown, 0, 'the hand-over waits for the write')
        await inOrder(world, () => {
          world
            .events()
            .find(({ name }) => name === `the write of 2 parts ${result}`)!
            .run()
          const comes = (left: number) => {
            if (left) return queueMicrotask(() => comes(left - 1))
            if (!page.shown) page.save('the second closing')
          }
          comes(turns)
        })
        if (page.out) {
          waited++
          assert.equal(page.shown, 0, `${turns} turns later: it waits for that one too`)
        }
        await toTheEnd(world)
        assert.equal(page.shown, 1)
      }
      t.diagnostic(`another write was out in ${waited} of 12 turns`)
    })
}

// "When none is out, the open one is looked at and goes in that same step, with no waiting between."
// What the program looks at, and when, is its own matter: here something happens in each turn of the
// queue from the last answer that it waited for on, until it has gone. `go` sees it if it fell
// between a look and the going.
const LAST: Record<string, { readonly reads: string[]; readonly begins: string[] }> = {
  'everything is stored': {
    reads: ['leaves for', 'the other one has been read'],
    begins: ['leaves for']
  },
  'an answer was thrown away': {
    reads: [
      ...['an answer ends', 'leaves for', 'the write of 2 parts fails'],
      ...['the user throws it away', 'the other one has been read']
    ],
    begins: [
      ...['an answer ends', 'leaves for', 'the write of 2 parts fails'],
      ...['the user throws it away']
    ]
  },
  'a write was out at the hand-over': {
    reads: [
      ...['an answer ends', 'leaves for', 'the write of 2 parts fails', 'the user throws it away'],
      ...['the program closes', 'the other one has been read', 'the write of 2 parts fails']
    ],
    begins: []
  }
}
const COMES: readonly (readonly string[])[] = [
  ['the user changes a card'],
  ['an answer ends'],
  ['a card begins to write'],
  ['the program closes'],
  // With its answer at once.
  ['the program closes', 'the write of 2 parts succeeds']
]
for (const way of ['another one', 'the same one', 'a new one', 'send in a new one'] as const)
  for (const [last, { reads, begins }] of Object.entries(LAST)) {
    const steps = way === 'another one' || way === 'the same one' ? reads : begins
    if (!steps.length) continue
    test(`F12: ${last}, and something comes in any turn before the going: ${way}`, async (t) => {
      for (const names of COMES) {
        let met = 0
        for (let turns = 0, gone = false; !gone; turns++) {
          assert.ok(turns < 200, 'it goes without waiting for anything else')
          const world = new Leave(way, { ...FEW, closings: 2 })
          const happens = (name: string) => {
            const event = world.events().find((one) => one.name.startsWith(name))
            event?.run()
            return !!event
          }
          const wait = (left: number) => {
            if (left) return queueMicrotask(() => wait(left - 1))
            gone = world.page.shown > 0
            if (gone) return
            world.page.between = true
            if (names.filter(happens).length === names.length) met++
          }
          try {
            await inOrder(world, ...steps.slice(0, -1))
            await inOrder(world, () => {
              assert.ok(happens(steps.at(-1)!))
              wait(turns)
            })
            await toTheEnd(world)
            // A card that writes keeps it.
            if (names[0] !== 'a card begins to write') assert.equal(world.page.shown, 1)
          } catch (error) {
            const where = `${names.join(', ')}, ${turns} turns later`
            throw new Error(`${where}: ${(error as Error).message}`, { cause: error })
          }
        }
        t.diagnostic(`${names.join(', ')}: ${met} times before the going`)
      }
    })
  }

// --- the field --------------------------------------------------------------------------------------

test('F12: a question that is sent empties the field only if nobody has typed since its text was taken', () => {
  const taken: Field = { text: 'words', typed: 3 }
  assert.equal(afterSending(taken, taken).text, '')
  assert.equal(afterSending({ ...taken }, taken).text, '', 'it is the number that says so')
  const more = { text: 'words and more', typed: 4 }
  assert.deepEqual(afterSending(more, taken), more)
  // The same words again are a new question.
  const again = { text: 'words', typed: 8 }
  assert.deepEqual(afterSending(again, taken), again)
})
