import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  atEveryEnd,
  folderHoldsAll,
  gone,
  kept,
  rest,
  sameEverywhere,
  textOf,
  unlock,
  withWorld,
  type Computer,
  type World
} from './folder-support'

// One folder (0136), package 1a, T5: the note made of a text that a deletion for good had
// not seen (rule 8), when the program ends at any step of it or the folder refuses it.

const unseen = async (
  world: World,
  end?: number,
  by: 'the one that deleted' | 'the other' = 'the other'
) => {
  const { a, b, drive } = await world.pair((a) => {
    a.createNote('題', '消した本文', [a.addImage()])
    a.createNote('他', '他の本文')
  })
  const { id } = a.notes().find((note) => note.text === '消した本文')!
  a.purgeNote(id)
  await a.pass()
  b.editNote(id, '見ていない本文')
  await b.pass()
  const [taker, to] = by === 'the other' ? [b, 'b'] : [a, 'a']
  await drive.deliver((changes) => changes.filter((change) => change.to === to))
  if (end !== undefined) taker.endAt(end)
  return { a, b, drive, id, taker }
}
const inFolder = async (computer: Computer, text: string) =>
  (await computer.content()).notes.some(({ body }) => textOf(body) === text)
for (const by of ['the one that deleted', 'the other'] as const) {
  test(`T5 the program ends at each step of keeping a text a deletion has not seen: ${by}`, async () => {
    const points = await atEveryEnd(async (world, end) => {
      const { a, b, drive, id, taker } = await unseen(world, end, by)
      const ended = await taker.passToTheEnd()
      assert.ok(await inFolder(taker, '見ていない本文'), 'the folder alone holds it at any time')
      if (ended) {
        await taker.restart()
        await taker.pass()
      }
      await kept(taker, id, '見ていない本文')
      await gone(taker, id, '消した本文')
      await folderHoldsAll(taker, 'fresh')
      await rest(drive, a, b)
      sameEverywhere(a, b)
      return ended
    })
    assert.ok(points >= 8, `the disk was reached (${points} points)`)
  })
  test(`T5 the note of a text a deletion has not seen cannot be written for a while: ${by}`, () =>
    withWorld(async (world) => {
      const { a, b, drive, id, taker } = await unseen(world, undefined, by)
      taker.at = ({ when, what, file }) => {
        if (when === 'before' && what === 'replace' && !file.includes(id))
          throw Object.assign(new Error('EBUSY: refused (test)'), { code: 'EBUSY' })
      }
      for (let time = 0; time < 3; time++) {
        assert.ok((await taker.pass()).waiting > 0, 'it is told that something waits')
        assert.ok(taker.texts(false).includes('見ていない本文'))
        assert.ok(await inFolder(taker, '見ていない本文'), 'the folder alone still holds it')
        if (time === 1) await reopened(taker)
      }
      unlock(taker)
      assert.equal((await taker.pass()).waiting, 0)
      await kept(taker, id, '見ていない本文')
      await folderHoldsAll(taker, 'fresh')
      await rest(drive, a, b)
      sameEverywhere(a, b)
      await gone(a, id, '消した本文')
      await gone(b, id, '消した本文')
    }))
}
// A restart; what was refused stays refused.
async function reopened(computer: Computer) {
  const { at } = computer
  await computer.restart()
  computer.at = at
}
