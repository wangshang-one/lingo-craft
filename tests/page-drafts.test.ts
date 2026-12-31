import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PageSaves } from '../src/renderer/src/saving'

// One folder (0136), package 1b, decision 8.1: a form that saves only by its button is not
// saved by a closing. While it holds text that is stored nowhere, it says so, and the closing
// stops. `draft(held)` is how a form says it.

function setup(lock: (stop: boolean) => void = () => {}) {
  const registry = new PageSaves()
  const replies: [string, boolean][] = []
  const locks: boolean[] = []
  let ask!: (id: string) => void
  let resume!: () => void
  registry.connect(
    {
      onSave(listener) {
        ask = listener
        return () => {}
      },
      onResume(listener) {
        resume = listener
        return () => {}
      },
      async saved(id, ok) {
        replies.push([id, ok])
      }
    },
    async (stop) => {
      locks.push(stop)
      lock(stop)
      return true
    }
  )
  // A form of the page: what is typed in it, and whether that is stored.
  function form(text: string) {
    const state = { text, stored: false }
    const held = () => state.text.length > 0 && !state.stored
    return { state, held }
  }
  async function closing(id: string): Promise<boolean> {
    ask(id)
    await tick()
    const [reply, ...more] = replies.splice(0)
    assert.deepEqual([reply?.[0], more], [id, []], 'one answer to one question')
    return reply[1]
  }
  return { registry, replies, locks, form, closing, ask: (id: string) => ask(id), resume }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a form with text that is stored nowhere stops the closing, and the other pages are saved', async () => {
  for (const first of ['the form', 'the page'] as const) {
    const { registry, replies, form, ask } = setup()
    const { state, held } = form('a { color: red }')
    const typed = structuredClone(state)
    const saved: string[] = []
    let finish!: () => void
    const written = new Promise<void>((resolve) => (finish = resolve))
    if (first === 'the form') registry.draft(held)
    registry.register(async () => {
      await written
      saved.push('note')
      return true
    })
    registry.register(async () => {
      saved.push('position')
      return true
    })
    if (first === 'the page') registry.draft(held)
    ask('closing')
    await tick()
    finish()
    await tick()
    assert.deepEqual(saved.sort(), ['note', 'position'], `${first} came first`)
    assert.deepEqual(replies, [['closing', false]])
    assert.deepEqual(state, typed, 'the text is as it was')
  }
})

test('the text is as it was after the refusal and when typing goes on, and stops the next closing too', async () => {
  const { registry, form, closing, resume, locks } = setup()
  const { state, held } = form('長い質問')
  const typed = structuredClone(state)
  registry.draft(held)
  for (const id of ['first', 'second']) {
    assert.equal(await closing(id), false)
    resume()
    await tick()
    assert.equal(registry.locked, false)
    assert.deepEqual(state, typed)
  }
  assert.deepEqual(locks, [true, false, true, false])
})

test('once stored, or thrown away by the user, the text no longer counts', async () => {
  const { registry, form, closing } = setup()
  const { state, held } = form('例文')
  registry.draft(held)
  assert.equal(await closing('typed'), false)
  state.stored = true
  assert.equal(await closing('stored'), true)
  state.stored = false
  assert.equal(await closing('typed again'), false)
  state.text = ''
  assert.equal(await closing('emptied'), true)
})

test('a form that has gone no longer counts', async () => {
  const { registry, form, closing } = setup()
  const { held } = form('例文')
  const gone = registry.draft(held)
  assert.equal(await closing('there'), false)
  gone()
  assert.ok(held())
  assert.equal(await closing('gone'), true)
})

test('any one of several forms stops the closing, each for itself', async () => {
  const { registry, form, closing } = setup()
  const forms = [form('一'), form('二'), form('三')]
  const gone = forms.map(({ held }) => registry.draft(held))
  assert.equal(await closing('three'), false)
  gone[0]()
  forms[2].state.stored = true
  assert.equal(await closing('the second'), false)
  gone[1]()
  assert.equal(await closing('none'), true)
  forms[2].state.stored = false
  assert.equal(await closing('the third'), false)
})

test('a form without text of its own changes nothing: a page that fails still stops the closing', async () => {
  const { registry, form, closing } = setup()
  registry.draft(form('').held)
  assert.equal(await closing('empty'), true)
  const remove = registry.register(async () => false)
  assert.equal(await closing('a page failed'), false)
  remove()
  assert.equal(await closing('left'), true)
})

test('text that is there only when the typing is stopped or while a page still saves counts', async () => {
  // The words of an input method are put into the field when the typing is stopped.
  const composed = { text: '' }
  const one = setup((stop) => {
    if (stop) composed.text = 'にほんご'
  })
  one.registry.draft(() => composed.text !== '')
  assert.equal(await one.closing('composed'), false)

  const two = setup()
  const late = { text: '' }
  let finish!: (ok: boolean) => void
  two.registry.draft(() => late.text !== '')
  two.registry.register(() => new Promise<boolean>((resolve) => (finish = resolve)))
  two.ask('slow')
  await tick()
  assert.deepEqual(two.replies, [])
  late.text = 'an answer that came in'
  finish(true)
  await tick()
  assert.deepEqual(two.replies, [['slow', false]])
})

test('a form registered or gone does nothing by itself: no saving, no answer, no stop of the typing', async () => {
  const { registry, replies, locks, form } = setup()
  let saves = 0
  registry.register(async () => {
    saves++
    return true
  })
  const { state, held } = form('例文')
  const typed = structuredClone(state)
  const gone = registry.draft(held)
  await tick()
  gone()
  gone()
  await tick()
  assert.deepEqual([saves, replies, locks, registry.locked], [0, [], [], false])
  assert.deepEqual(state, typed)
})
