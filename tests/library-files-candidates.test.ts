import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { listCandidates } from '../src/main/modules/library'
import { assertBytes, put, withWorld } from './folder-support'
import { copiesOnDisk } from './library-files-support'

test('F1: candidate scan skips hidden folders and reports its entry limit', () =>
  withWorld(async (world) => {
    const root = path.join(world.directory, 'selection')
    await put(path.join(root, 'nested', 'a.PDF'), 'pdf')
    await put(path.join(root, 'sound.MP3'), 'music')
    await put(path.join(root, 'ignore.txt'), 'text')
    await put(path.join(root, '.hidden', 'other.pdf'), 'hidden')
    await put(path.join(root, '.hidden.pdf'), 'hidden file')
    const scan = await listCandidates(root)
    assert.deepEqual(
      scan.files.map(({ relativePath, kind, size }) => [relativePath, kind, size]),
      [
        ['nested/a.PDF', 'pdf', 3],
        ['sound.MP3', 'audio', 5]
      ]
    )
    assert.equal(scan.truncated, false)
    const limited = await listCandidates(root, 1)
    assert.ok(limited.files.length <= 1)
    assert.equal(limited.truncated, true)
  }))

test(
  'F1: candidate scan does not follow a junction back to its own root',
  { timeout: 5_000 },
  (t) =>
    withWorld(async (world) => {
      const root = path.join(world.directory, 'selection')
      await put(path.join(root, 'nested', 'a.pdf'), 'pdf')
      try {
        await fs.symlink(root, path.join(root, 'nested', 'back'), 'junction')
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        if (code !== 'EPERM' && code !== 'EACCES') throw error
        // The sandbox can refuse creating a real junction.
        t.skip('junction creation refused: ' + code)
        return
      }
      const scan = await listCandidates(root, 50)
      assert.deepEqual(
        scan.files.map((file) => file.relativePath),
        ['nested/a.pdf']
      )
      assert.equal(scan.truncated, false)
    })
)

test('F10: the independent copy inventory covers exactly the files tree at any depth', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const expected = new Map([
      ['files/index/example.jsonl', 'journal bytes'],
      ['files/loose.pdf', 'loose bytes'],
      ['files/other/a/b/c/deep.pdf', 'deep bytes']
    ])
    for (const [relative, body] of expected) await put(a.part(relative), body)
    await put(a.part('files-next/loose.pdf'), 'outside bytes')
    await put(path.join(a.root, 'outside.pdf'), 'outside library bytes')
    const copies = await copiesOnDisk(a)
    assert.deepEqual([...copies.keys()].sort(), [...expected.keys()])
    for (const [relative, body] of expected)
      assertBytes(copies.get(relative)!.bytes, Buffer.from(body), relative)
  }))
