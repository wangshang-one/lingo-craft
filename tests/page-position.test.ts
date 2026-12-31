import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parsePosition } from '../src/main/modules/reader'
import type { PageSaves } from '../src/renderer/src/saving'
import type { ReaderAnchor } from '../src/shared/contracts/reader'

// One folder (0136), package 1b, decision 8 step 1 and F6: a place in a text that could not be
// saved stops a closing, and no longer when it is saved later. This is the hook of the reader and
// the real list of the pages, without a page: React is a stand-in that keeps what a component
// keeps between two renders and runs its effects, and so is the answer of the main process, which
// checks a place with the real parser.

const load = createRequire(__filename)

// --- React for one component without a picture --------------------------------------------------

interface Effect {
  readonly deps: readonly unknown[] | undefined
  readonly end: void | (() => void)
}
class Component<T> {
  private static now: Component<unknown> | null = null
  private readonly kept: unknown[] = []
  private effects: (() => void)[] = []
  private readonly ends = new Map<number, Effect>()
  private place = 0
  current!: T
  constructor(private readonly body: () => T) {
    this.render()
  }
  render() {
    this.place = 0
    Component.now = this
    this.current = this.body()
    Component.now = null
    for (const run of this.effects.splice(0)) run()
  }
  leave() {
    for (const { end } of this.ends.values()) end?.()
    this.ends.clear()
  }
  private keep<V>(make: () => V): { value: V } {
    const index = this.place++
    return (this.kept[index] ??= { value: make() }) as { value: V }
  }
  private static memo<V>(make: () => V, deps?: readonly unknown[]): V {
    const kept = Component.now!.keep<{ value: V; deps?: readonly unknown[] } | null>(() => null)
    if (!kept.value || !same(kept.value.deps, deps)) kept.value = { value: make(), deps }
    return kept.value.value
  }
  private static effect(run: () => void | (() => void), deps?: readonly unknown[]) {
    const component = Component.now!
    const index = component.place++
    component.effects.push(() => {
      const before = component.ends.get(index)
      if (before && same(before.deps, deps)) return
      before?.end?.()
      component.ends.set(index, { deps, end: run() })
    })
  }
  static readonly react = {
    useState<V>(initial: V | (() => V)) {
      const component = Component.now!
      const kept = component.keep(() =>
        typeof initial === 'function' ? (initial as () => V)() : initial
      )
      const set = (next: V | ((value: V) => V)) => {
        kept.value = typeof next === 'function' ? (next as (value: V) => V)(kept.value) : next
      }
      return [kept.value, set] as const
    },
    useRef: <V>(current: V) => Component.now!.keep(() => ({ current })).value,
    useCallback: <V>(call: V, deps?: readonly unknown[]) => Component.memo(() => call, deps),
    useMemo: <V>(make: () => V, deps?: readonly unknown[]) => Component.memo(make, deps),
    useEffect: Component.effect,
    useLayoutEffect: Component.effect
  }
}
const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
  !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

const react = load.resolve('react')
load.cache[react] = Object.assign(Object.create(null), {
  id: react,
  filename: react,
  loaded: true,
  exports: Component.react
}) as NodeJS.Module

// --- the page and the main process ------------------------------------------------------------------

// The places of a text, one further on than the other.
type Kind = 'pdf' | 'audio'
const PLACES: Record<Kind, (step: number) => ReaderAnchor> = {
  pdf: (step) => ({ kind: 'pdf-page', page: step }),
  audio: (step) => ({ kind: 'audio-time', start: step * 60.5 })
}
const inRenderer = (file: string) => load.resolve(path.join('../src/renderer/src', file))
const tick = () => new Promise((resolve) => setImmediate(resolve))

// A page of its own for each test: the list of the pages is one for the whole program.
function page(kind: Kind) {
  const files = [inRenderer('saving.ts'), inRenderer('features/reader/position.ts')]
  for (const file of files) delete load.cache[file]
  const [{ pageSaves }, { usePositionSaver }] = files.map((file) => load(file)) as [
    { pageSaves: PageSaves },
    {
      usePositionSaver(
        text: string,
        initial: ReaderAnchor | null
      ): { save(place: ReaderAnchor): void }
    }
  ]
  const refused = new Set<string>()
  const forGood = new Map<string, 'record_newer' | 'invalid_request'>()
  const strange: unknown[] = []
  // While it is there, the main process answers no save.
  let answers: Promise<void> | null = null
  const stored = new Map<string, ReaderAnchor>()
  Object.assign(globalThis, {
    window: {
      reader: {
        async savePosition(text: string, place: unknown) {
          const parsed = parsePosition(place, kind)
          if (!parsed) {
            strange.push(place)
            return { ok: false, code: 'invalid_request' }
          }
          await answers
          const never = forGood.get(text)
          if (never) return { ok: false, code: never }
          if (refused.has(text)) return { ok: false, code: 'failed' }
          stored.set(text, parsed)
          return { ok: true }
        }
      }
    }
  })
  let ask!: (id: string) => void
  let resume!: () => void
  const replies: boolean[] = []
  pageSaves.connect(
    {
      onSave(listener) {
        ask = listener
        return () => {}
      },
      onResume(listener) {
        resume = listener
        return () => {}
      },
      async saved(_, ok) {
        replies.push(ok)
      }
    },
    async () => true
  )
  const open = (text: string) =>
    new Component(() => usePositionSaver(text, stored.get(text) ?? null))
  return {
    refused,
    forGood,
    stored,
    open,
    // No save is answered until this is called.
    silence(): () => void {
      let answer!: () => void
      answers = new Promise((resolve) => (answer = resolve))
      return () => {
        answers = null
        answer()
      }
    },
    // Asks the pages as a closing does, which is then given up: they take typing again.
    async closing(meanwhile?: () => void): Promise<boolean> {
      ask('a closing')
      await tick()
      if (meanwhile) {
        assert.equal(replies.length, 0, 'the pages wait for what is under way')
        meanwhile()
        await tick()
      }
      assert.equal(replies.length, 1, 'the pages answer')
      resume()
      assert.deepEqual(strange, [], 'the main process knows every place it gets')
      return replies.pop()!
    },
    // The text is opened, read to this place and left.
    async readTo(text: string, step: number) {
      const reader = open(text)
      reader.current.save(PLACES[kind](step))
      reader.leave()
      await tick()
    }
  }
}

for (const kind of ['pdf', 'audio'] as const) {
  const at = PLACES[kind]
  for (const [again, step] of [
    ['at another place', 9],
    ['at the same place', 7]
  ] as const)
    test(`F6 ${kind}: a place that could not be saved stops the closing, and no longer when the text is saved again ${again}`, async () => {
      const { refused, stored, closing, readTo } = page(kind)
      refused.add('本')
      await readTo('本', 7)
      assert.equal(await closing(), false, 'the place is stored nowhere')
      refused.delete('本')
      await readTo('本', step)
      assert.deepEqual(stored.get('本'), at(step))
      assert.equal(await closing(), true, 'the text has its place now')
      assert.deepEqual(stored.get('本'), at(step), 'and the old one does not come back over it')
    })

  for (const [what, code] of [
    ['was deleted elsewhere', 'invalid_request'],
    ['is held for a newer program', 'record_newer']
  ] as const)
    test(`V13 ${kind}: the text ${what}, its place is refused for good: that stops no later closing, and one of another text still counts`, async () => {
      const { refused, forGood, stored, closing, readTo } = page(kind)
      forGood.set('本', code)
      await readTo('本', 7)
      assert.equal(await closing(), true, 'no new try can save it')
      refused.add('乙')
      await readTo('乙', 5)
      assert.equal(await closing(), false, 'that one can still be saved')
      assert.equal(stored.size, 0)
    })

  // "One that comes during a closing stops that closing, once, so that it can be told."
  for (const [what, code] of [
    ['was deleted elsewhere', 'invalid_request'],
    ['is held for a newer program', 'record_newer']
  ] as const)
    for (const [where, left] of [
      ['still open', false],
      ['left', true]
    ] as const)
      test(`V13 ${kind}: the text ${what}, and that comes while the closing waits for its place, the text ${where}: this closing stops, the next one does not`, async () => {
        const { forGood, stored, open, silence, closing } = page(kind)
        forGood.set('本', code)
        const reader = open('本')
        const answer = silence()
        reader.current.save(at(7))
        if (left) reader.leave()
        assert.equal(await closing(answer), false, 'the user has not heard of it yet')
        assert.equal(await closing(), true, 'no new try can save it')
        if (!left) reader.leave()
        await tick()
        assert.equal(await closing(), true, 'nor when the text is left')
        assert.equal(stored.size, 0)
      })

  test(`F6 ${kind}: a place that could not be saved several times is one place, and is saved once`, async () => {
    const { refused, stored, closing, readTo } = page(kind)
    refused.add('何度も')
    for (const step of [1, 2, 3]) await readTo('何度も', step)
    assert.equal(await closing(), false)
    refused.delete('何度も')
    await readTo('何度も', 4)
    assert.equal(await closing(), true, 'the text has its place now')
    assert.deepEqual(stored.get('何度も'), at(4))
  })

  test(`F6 ${kind}: the place saved later is that of the same text: one of another text still counts`, async () => {
    const { refused, stored, closing, readTo } = page(kind)
    for (const text of ['甲', '乙']) refused.add(text)
    await readTo('甲', 3)
    await readTo('乙', 5)
    refused.delete('乙')
    await readTo('乙', 6)
    assert.equal(await closing(), false, 'that of the first text is still stored nowhere')
    refused.delete('甲')
    await readTo('甲', 4)
    assert.equal(await closing(), true, 'both texts have their place now')
    assert.deepEqual([stored.get('甲'), stored.get('乙')], [at(4), at(6)])
  })

  test(`F6 ${kind}: a place that failed while its text is open is saved with the next one`, async () => {
    const { refused, stored, closing, open } = page(kind)
    refused.add('開')
    const reader = open('開')
    reader.current.save(at(1))
    assert.equal(await closing(), false)
    refused.delete('開')
    reader.current.save(at(2))
    assert.equal(await closing(), true)
    reader.leave()
    await tick()
    assert.equal(await closing(), true)
    assert.deepEqual(stored.get('開'), at(2))
  })
}
