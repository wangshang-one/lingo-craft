import { test } from 'node:test'
import { put, withWorld } from './folder-support'
import { assertUnchanged, inventory, runTaggedLibrary } from './library-older-support'
import { marker } from './library-support'

for (const same of [true, false]) {
  test(
    'An older library: the v0.1.1 writer leaves a layout-2 folder of ' +
      (same ? 'the same id' : 'another id') +
      ' untouched',
    (t) =>
      withWorld(async (world) => {
        const a = await world.computer('A', { vault: false })
        await marker(a.root, a.libraryId, 2)
        await put(a.part('learning/words/2027-01.some-device.jsonl'), 'a layout-2 input\n')
        const before = await inventory(a.root)
        const ran = await runTaggedLibrary(
          t,
          world.directory,
          `
        const assert = require('node:assert/strict')
        const path = require('node:path')
        const { withWorld } = require(path.join(process.argv[1], 'tests/folder-support.ts'))
        withWorld(async world => {
          const peer = await world.computer('old', { root: process.argv[2], library: process.argv[3], vault: false })
          peer.saveWord('old writer')
          peer.createNote('old writer', 'must not be written')
          const report = await peer.folder.pass({ full: true })
          assert.deepEqual([report.state, report.waiting], ['newer', 3])
        }).catch(error => { console.error(error); process.exitCode = 1 })
      `,
          a.root,
          same ? a.libraryId : world.newId()
        )
        if (ran) await assertUnchanged(a.root, before)
      })
  )
}
