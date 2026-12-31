import { test } from 'node:test'
import assert from 'node:assert/strict'
import { atEveryEnd, folderHoldsAll, type Computer } from './folder-support'

// One folder (0136), package 1a, T1: the program ends before and after every call and at
// every step on the disk; what was saved last reaches the folder. In a file of its own so
// that it runs beside the others.

interface Scenario {
  readonly prepare?: (a: Computer) => Promise<void>
  readonly change: (a: Computer) => void
}
const scenarios: Record<string, Scenario> = {
  'a new note, the first file of all': {
    change: (a) => void a.createNote('題', '新しい本文')
  },
  'a changed note': {
    prepare: async (a) => {
      a.createNote('題', '前の本文')
      await a.pass()
    },
    change: (a) => a.editNote(a.notes()[0].id, '後の本文')
  },
  'a word with its example': {
    prepare: async (a) => {
      a.saveWord('桜')
      await a.pass()
    },
    change: (a) => void a.saveExample(a.saveWord('梅'), '梅が咲く。')
  },
  'an answer': {
    prepare: async (a) => {
      a.saveWord('桜')
      await a.pass()
    },
    change: (a) => void a.answer(a.words.list()[0].entryId, 3)
  }
}
for (const [name, { prepare, change }] of Object.entries(scenarios))
  test(`T1 the program ends at any point: ${name}`, async () => {
    const points = await atEveryEnd(async (world, end) => {
      const a = await world.computer('A')
      await prepare?.(a)
      change(a)
      const saved = a.look()
      a.endAt(end)
      const ended = await a.passToTheEnd()
      if (!ended) {
        await folderHoldsAll(a, 'fresh')
        return false
      }
      const { brokenNotes } = await a.content()
      assert.deepEqual(brokenNotes, [], 'a note file with its right name is whole')
      await a.restart()
      assert.deepEqual(a.look(), saved, 'what was saved is still here')
      const report = await a.pass()
      assert.equal(report.waiting, 0)
      assert.deepEqual(report.copies, [], 'no second note is made of one text')
      assert.deepEqual(a.look(), saved)
      await folderHoldsAll(a, 'fresh')
      return true
    })
    assert.ok(points >= 8, `the disk was reached (${points} points)`)
  })
