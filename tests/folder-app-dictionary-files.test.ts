import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rm, rename } from 'node:fs/promises'
import { createDictionaryWorker } from '../src/main/dictionaries/worker-client'
import { dictionariesOf } from './folder-app-dictionaries'
import {
  withLibrary,
  ownOf,
  mark,
  Program,
  markerOf,
  type Program as Host
} from './folder-app-support'
import { locked, whole } from './image-fixtures'
import { copyFolder, withDiskFaults } from './folder-support'
import { quietly } from './dictionary-support'

async function realService(p: Host, root: string) {
  const worker = createDictionaryWorker(path.join(__dirname, '../src/main/dictionaries/worker.ts'))
  const d = await dictionariesOf(p, {}, worker)
  const id = await d.import().catch(async (error) => {
    await d.stop()
    throw error
  })
  const files = (await d.files(root)).map((name) => path.join(root, name))
  const main = files.find((file) => file.endsWith('.mdx'))!
  const css = files.find((file) => file.endsWith('.css'))!
  assert.ok(main && css)
  const available = async () => {
    const result = await d.service.imported()
    assert.ok(result.ok)
    return result.dictionaries.find((item) => item.id === id)?.available
  }
  async function lookup() {
    const hits = await d.service.lookup(['甲'])
    assert.equal(hits.length, 1)
    assert.equal(hits[0].id, id)
    assert.ok(hits[0].entries.length)
    assert.ok(worker.isOpen(id))
  }
  return { ...d, lookup, id, main, css, available, worker }
}
for (const change of ['cut', 'same length', 'missing'] as const)
  for (const open of [false, true])
    test('I12 repair ' + change + (open ? ' while open' : ' before opening'), () =>
      withLibrary(async (p, root) => {
        const d = await realService(p, root)
        try {
          const { main, css } = d
          const bytes = await readFile(main)
          const companion = await readFile(css)
          if (open) await d.lookup()
          // The worker holds the main file for reads. On Windows we can truncate it
          // through a shared handle. The companion can also disappear while the main file is open.
          const file = open && change === 'missing' ? css : main
          const original = await readFile(file)
          if (change === 'missing') await rm(file)
          else
            await writeFile(
              file,
              change === 'cut' ? original.subarray(0, 4) : Buffer.alloc(original.length, 17)
            )
          assert.equal(await d.available(), change === 'same length')
          const plan = await d.propose()
          const result = await d.service.confirmImport(plan, ['look.css'])
          assert.deepEqual(result, { ok: false, code: 'duplicate' })
          assert.ok(!d.worker.isOpen(d.id))
          await whole(main, bytes)
          await whole(css, companion)
          assert.equal(await d.available(), true)
          await d.lookup()
        } finally {
          await d.stop()
        }
      })
    )

test('I12 a refused flush never publishes the new name', () =>
  withLibrary(async (p, root) => {
    const d = await dictionariesOf(p)
    try {
      // A full drive is not available. Refuse sync at the handle, not at the service.
      let tried = 0
      await withDiskFaults(
        {
          flushFails: (file) => {
            if (!file.replaceAll('\\', '/').includes('/dictionaries/')) return false
            tried++
            return true
          }
        },
        async () => {
          const result = await quietly(async () =>
            d.service.confirmImport(await d.propose(), ['look.css'])
          )
          assert.ok(tried > 0, 'the copy was flushed')
          assert.ok(!result.ok)
        }
      )
      assert.deepEqual(
        (await d.files(root)).filter((name) => /\.(mdx|css)$/.test(name)),
        []
      )
      await d.import()
    } finally {
      await d.stop()
    }
  }))

test(
  'I12 a locked dictionary fails to open, then opens without restarting',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (p, root) => {
      const d = await realService(p, root)
      try {
        await locked(d.main, async () => {
          const hits = await quietly(() => d.service.lookup(['甲']))
          assert.ok(!hits.some((row) => row.entries.length))
          assert.equal(d.worker.isOpen(d.id), false)
        })
        await d.lookup()
      } finally {
        await d.stop()
      }
    })
)

for (const loss of ['other computer', 'one file', 'marker'] as const)
  test('I12 open dictionary released at the pass: ' + loss, () =>
    withLibrary(async (p, root, lib) => {
      const d = await realService(p, root)
      const original = await readFile(markerOf(root))
      try {
        await p.sent()
        await d.lookup()
        if (loss === 'marker') await mark(root, randomUUID())
        if (loss === 'one file') await rm(d.css)
        if (loss === 'other computer') {
          const b = await Program.make(p.directory, 'remote')
          const drive = path.join(p.directory, 'second-drive')
          await copyFolder(root, drive)
          try {
            await b.start()
            await b.choose(drive)
            const other = await dictionariesOf(b)
            try {
              assert.deepEqual(await other.service.change({ kind: 'trash', id: d.id }), {
                ok: true
              })
              assert.ok((await other.service.purge(d.id)).ok)
              await b.sent()
              const records = ownOf(root, lib, 'dictionaries/index')
              await copyFolder(path.join(drive, path.relative(root, records)), records)
            } finally {
              await other.stop()
            }
            await b.close()
          } finally {
            await b.clean()
          }
        }
        await p.pass()
        await d.service.passed()
        assert.ok(!d.worker.isOpen(d.id), 'before another lookup')
        await rename(d.main, d.main + '.removed')
        await rename(d.main + '.removed', d.main)
        if (loss === 'other computer') {
          assert.deepEqual(await p.db.call('dictionaries.list', null), [])
          assert.deepEqual(await d.service.lookup(['甲']), [])
          assert.ok(!d.worker.isOpen(d.id))
        } else {
          await writeFile(markerOf(root), original)
          if (loss === 'one file')
            await writeFile(d.css, await readFile(path.join(p.directory, 'Downloads', 'look.css')))
          await p.pass()
          await d.service.passed()
          await d.lookup()
        }
      } finally {
        await d.stop()
      }
    })
  )
