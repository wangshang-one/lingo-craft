import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { scanLibrary } from '../src/main/modules/library/scanner'

test('recursively lists supported files with portable paths, ignores hidden files and junctions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-scan-'))
  try {
    await mkdir(path.join(root, '日语'))
    await mkdir(path.join(root, '.private'))
    await writeFile(path.join(root, '日语', '第1课.PDF'), 'pdf')
    await writeFile(path.join(root, '日语', '01.MP3'), 'audio')
    await writeFile(path.join(root, 'notes.txt'), 'not media')
    await writeFile(path.join(root, '.private', 'hidden.pdf'), 'hidden')
    await symlink(root, path.join(root, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')
    const result = await scanLibrary(root)
    assert.deepEqual(result.files.map((file) => file.relativePath).sort(), [
      '日语/01.MP3',
      '日语/第1课.PDF'
    ])
    assert.equal(result.files.find((file) => file.kind === 'pdf')?.size, 3)
    assert.equal(result.truncated, false)
    assert.deepEqual(result.warnings, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('empty libraries, refresh after additions/removals, and scan limit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-refresh-'))
  try {
    assert.equal((await scanLibrary(root)).files.length, 0)
    await writeFile(path.join(root, 'book.pdf'), 'book')
    assert.equal((await scanLibrary(root)).files.length, 1)
    assert.equal((await scanLibrary(root, 0)).truncated, true)
    await rm(path.join(root, 'book.pdf'))
    assert.equal((await scanLibrary(root)).files.length, 0)
    await assert.rejects(scanLibrary(path.join(root, 'missing')))
    await writeFile(path.join(root, 'file.txt'), 'text')
    await assert.rejects(scanLibrary(path.join(root, 'file.txt')), /请选择文件夹/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
