import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bodyOf, lineText, nameOfCounts, noteFileText, put, withWorld } from './folder-support'

// One folder (0136), package 1a: how long a first start takes and a pass with nothing
// new. Reported, no gate; what is asserted is only that everything arrived.
// By default a tenth of the size the page names; FOLDER_SPEED=1 takes the whole.

const SHARE = Number(process.env.FOLDER_SPEED ?? 0.1)
const NOTES = Math.round(5_000 * SHARE)
const LINES = Math.round(100_000 * SHARE)

test('speed: a first start with many notes and lines, and a pass with nothing new', async (t) => {
  await withWorld(async (world) => {
    const a = await world.computer('A')
    const writer = world.newId()
    const text = 'この文は長さのある本文です。'.repeat(20)
    for (let index = 0; index < NOTES; index++) {
      const id = world.newId()
      const counts = { [writer]: 1 + (index % 40) }
      await put(
        a.part(`notes/${id}/${nameOfCounts(counts)}`),
        noteFileText({
          library: a.libraryId,
          id,
          counts,
          savedAt: world.iso(-index * 60_000),
          title: `題 ${index}`,
          body: bodyOf(`${index} ${text}`)
        })
      )
    }
    // Words with their place in the list and many examples, over two years.
    const entries = Array.from({ length: Math.ceil(LINES / 20) }, () => world.newId())
    const months = new Map<string, string[]>()
    for (let index = 0; index < LINES; index++) {
      const time = world.iso(-index * 600_000)
      const entry = entries[Math.floor(index / 20)]
      const common = { change: world.newId(), time, device: writer }
      const line =
        index % 20 === 0
          ? lineText({
              library: a.libraryId,
              ...common,
              kind: 'language-entry',
              id: entry,
              data: {
                language: 'ja',
                headword: `語${index}`,
                reading: `ご${index}`,
                source: null,
                createdAt: time
              }
            })
          : index % 20 === 1
            ? lineText({
                library: a.libraryId,
                ...common,
                kind: 'entry-save',
                id: world.newId(),
                data: { entryId: entry, savedAt: time }
              })
            : lineText({
                library: a.libraryId,
                ...common,
                kind: 'word-example',
                id: world.newId(),
                data: {
                  entryId: entry,
                  ja: `例文 ${index}。`,
                  reading: null,
                  zh: null,
                  source: 'ai',
                  model: 'test-model',
                  edited: 0,
                  createdAt: time
                }
              })
      const month = time.slice(0, 7)
      const list = months.get(month) ?? []
      list.push(line)
      months.set(month, list)
    }
    for (const [month, list] of months)
      await put(a.part(`learning/words/${month}.${writer}.jsonl`), `${list.join('\n')}\n`)

    const measure = async (what: string, options?: { full: boolean }) => {
      const before = performance.now()
      const report = await a.pass(options)
      t.diagnostic(
        `${what}, ${NOTES} notes and ${LINES} lines: ${((performance.now() - before) / 1000).toFixed(2)} s`
      )
      return report
    }
    const first = await measure('first start')
    assert.deepEqual([first.skipped, first.waiting], [[], 0])
    const count = (table: string) =>
      a.sql<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE deleted = 0`)[0].n
    assert.equal(count('notes'), NOTES)
    assert.equal(count('language_entries') + count('entry_saves') + count('word_examples'), LINES)
    const second = await measure('a pass with nothing new')
    assert.deepEqual([second.notes, second.other], [[], false])
    await measure('every file read again', { full: true })
    assert.deepEqual(
      a.changed().filter(({ what }) => what !== 'remove'),
      [],
      'nothing was written'
    )
  })
})
