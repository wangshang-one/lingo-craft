export type Written = 'stored' | 'failed' | 'full'
export interface ConversationStore<S> {
  readonly opening: symbol
  changed(): number
  store(): Promise<boolean>
  upTo(number: number): Promise<S | null>
  readonly number: number
  stored(): number
  pending(): Promise<void> | null
  held(): boolean
  replaced(): void
}
export function createConversationStore<S>(
  write: () => Promise<{ result: Written; saved?: S }>,
  told: (last: Written) => void
): ConversationStore<S> {
  function fresh() {
    return {
      opening: Symbol(),
      number: 0,
      stored: 0,
      saved: null as S | null,
      pending: null as Promise<void> | null,
      callers: [] as ((ok: boolean) => void)[],
      cards: new Map<number, ((saved: S | null) => void)[]>()
    }
  }
  let open = fresh()

  // Resolve every observer before yielding. A caller in the next microtask can retry.
  function finish(chat: typeof open, ok: boolean) {
    chat.pending = null
    for (const answer of chat.callers.splice(0)) answer(ok)
    for (const answers of chat.cards.values()) for (const answer of answers) answer(null)
    chat.cards.clear()
  }

  async function save(chat: typeof open) {
    while (chat.number !== chat.stored) {
      const number = chat.number
      const { result, saved } = await write().catch(() => ({
        result: 'failed' as const,
        saved: undefined
      }))
      if (chat !== open) return
      if (result !== 'stored') {
        finish(chat, false)
        told(result)
        return
      }
      chat.stored = number
      chat.saved = saved ?? null
      for (const [wanted, answers] of chat.cards) {
        if (wanted > number) continue
        chat.cards.delete(wanted)
        for (const answer of answers) answer(chat.saved)
      }
    }
    finish(chat, true)
    told('stored')
  }

  return {
    get opening() {
      return open.opening
    },
    get number() {
      return open.number
    },
    changed: () => ++open.number,
    stored: () => open.stored,
    pending: () => open.pending,
    held: () => open.number !== open.stored,
    store() {
      if (open.number === open.stored) return Promise.resolve(true)
      const answer = new Promise<boolean>((resolve) => open.callers.push(resolve))
      open.pending ??= save(open)
      return answer
    },
    upTo(number) {
      if (number <= open.stored) return Promise.resolve(open.saved)
      return new Promise((resolve) => {
        const answers = open.cards.get(number) ?? []
        answers.push(resolve)
        open.cards.set(number, answers)
      })
    },
    replaced() {
      finish(open, false)
      open = fresh()
    }
  }
}

export interface Leaving<T> {
  readonly store: Omit<ConversationStore<unknown>, 'opening'>
  sync?(): void
  cancelled?(): boolean
  writing(): boolean
  cards(): string
  ask(): Promise<boolean>
  read(): Promise<T | null>
  go(next: T): void
}
export type Left = 'gone' | 'stayed' | 'writing' | 'failed'
export async function leaveConversation<T>(leaving: Leaving<T>): Promise<Left> {
  const { store, writing, cards, ask, read, go } = leaving
  for (;;) {
    if (leaving.cancelled?.()) return 'stayed'
    leaving.sync?.()
    if (writing()) return 'writing'
    const number = store.number
    if (store.held()) await store.store()
    if (leaving.cancelled?.()) return 'stayed'
    leaving.sync?.()
    if (writing()) return 'writing'
    if (number !== store.number) continue
    const edits = cards()
    if ((store.held() || edits) && !(await ask())) return 'stayed'
    if (leaving.cancelled?.()) return 'stayed'
    leaving.sync?.()
    if (writing()) return 'writing'
    if (number !== store.number || edits !== cards()) continue
    const stored = store.stored()
    const next = await read()
    if (next === null) return 'failed'
    // A close can start another write as soon as the previous one ends.
    let pending
    while (!leaving.cancelled?.() && (pending = store.pending())) await pending
    if (leaving.cancelled?.()) return 'stayed'
    leaving.sync?.()
    if (writing()) return 'writing'
    if (number !== store.number || stored !== store.stored() || edits !== cards()) continue
    // No await between the last look and the switch.
    go(next)
    return 'gone'
  }
}

export interface Field {
  readonly text: string
  readonly typed: number
}
export function afterSending(field: Field, taken: Field): Field {
  return field.typed === taken.typed ? { ...field, text: '' } : field
}
