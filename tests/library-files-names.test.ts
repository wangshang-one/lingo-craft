import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileName } from '../src/main/modules/library/names'
import { assertTreeBytes, treeOf, withWorld } from './folder-support'
import { marker } from './library-support'
import {
  expectImport,
  importRows,
  picked,
  quietProgress,
  usingFiles
} from './library-files-support'

test('1: NFC, Japanese, Windows characters and devices, fallback and the UTF-16 cut', () => {
  const cases = [
    '桜の庭-é-é.pdf',
    '濁点-が-ぱ.pdf',
    'é\\/:*?"<>|\u0001\u001f\u007f.pdf',
    '\\/:*?"<>|\u0001',
    'con.PDF',
    'NUL',
    'AUX.text.pdf',
    'COM1.pdf',
    'LPT9.mp3',
    'PRN.pdf',
    'COM².pdf',
    'a. ',
    '.hidden.pdf',
    '.~é.pdf',
    'é'.repeat(300) + '.PDF',
    '桜'.repeat(15) + '😀.pdf'
  ]
  const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
  for (const original of cases) {
    for (const room of [20, 120]) {
      const name = fileName(original.normalize('NFC'), room)
      assert.equal(fileName(original.normalize('NFD'), room), name, original)
      assert.equal(name, name.normalize('NFC'), original)
      assert.ok(name.length > 0 && name.length <= room, original)
      assert.ok(!/[\\/:*?"<>|\p{Cc}]/u.test(name), name)
      assert.ok(!/^\./u.test(name) && !/[. ]$/u.test(name), name)
      assert.ok(!device.test(name), name)
      assert.ok(!/[\uD800-\uDFFF]/u.test(name), name)
      const extension = /\.(pdf|mp3)$/i.exec(original)?.[0]
      if (extension) assert.ok(name.endsWith(extension), name)
    }
  }
  assert.equal(fileName('\\/:*?"<>|\u0001', 20), 'file.pdf')
  assert.equal(fileName('x'.repeat(15) + '😀.pdf', 20), 'x'.repeat(15) + '.pdf')
  assert.equal(fileName('桜の庭-e\u0301.pdf', 120), '桜の庭-é.pdf')
})

for (const room of [19, 20]) {
  test('1: import at the Windows path boundary, room ' + room, () =>
    withWorld(async (world) => {
      const computer = await world.computer('A')
      const fixed = path.join(world.directory, 'Lingo Craft', 'files', 'pdf', 'x'.repeat(36), 'x')
      const parent = path.join(world.directory, 'x'.repeat(259 - fixed.length + 1 - room - 1))
      const root = path.join(parent, 'Lingo Craft')
      await marker(parent, computer.libraryId, 2)
      const file = await picked(computer, '長'.repeat(60) + '-e\u0301.pdf', 'whole')
      const before = await treeOf(root)
      await usingFiles(
        computer,
        async ({ imports }) => {
          const report = await imports.start([{ source: file }], quietProgress)
          if (room === 19) {
            assert.deepEqual(report.problems, [{ source: file, problem: 'path-too-long' }])
            assert.deepEqual(report.done, [])
            assertTreeBytes(await treeOf(root), before)
            assert.deepEqual(importRows(computer), [])
          } else {
            computer.root = parent
            const asset = await expectImport(computer, report, file, 'whole')
            assert.match(asset.relativePath, /^files\/pdf\/[^/]+\/長{16}\.pdf$/u)
            assert.equal(asset.originalName, path.basename(file).normalize('NFC'))
            assert.equal(computer.part(asset.relativePath).length, 259)
          }
        },
        { root: () => root }
      )
    })
  )
}
