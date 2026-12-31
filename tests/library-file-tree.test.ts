import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFileTree, isInFolder } from '../src/renderer/src/features/library/fileTree'
import type { LibraryFile } from '../src/shared/contracts/library'

const file = (relativePath: string): LibraryFile => ({
  relativePath,
  name: relativePath.split('/').at(-1)!,
  kind: 'pdf',
  size: 1,
  modifiedAt: '2026-11-08T00:00:00Z'
})

test('file navigation groups real relative paths, keeps duplicate basenames separate and sorts folders first', () => {
  const source = [
    file('第10课.pdf'),
    file('入门/第1课/练习.pdf'),
    file('入门/第2课/练习.pdf'),
    file('第2课.pdf'),
    file('进阶/练习.pdf')
  ]
  const tree = buildFileTree(source)
  assert.deepEqual(
    tree.map((node) => node.name),
    ['进阶', '入门', '第2课.pdf', '第10课.pdf']
  )
  const beginner = tree.find((node) => node.path === '入门')!
  assert.equal(beginner.kind, 'directory')
  if (beginner.kind !== 'directory') throw new Error('Expected directory')
  assert.deepEqual(
    beginner.children.map((node) => node.path),
    ['入门/第1课', '入门/第2课']
  )
  const first = beginner.children[0]
  if (first.kind !== 'directory') throw new Error('Expected nested directory')
  assert.equal(first.children[0].path, '入门/第1课/练习.pdf')
  assert.equal(source[0].relativePath, '第10课.pdf')
  assert.deepEqual(buildFileTree([]), [])
})

test('folder scope includes descendants without confusing a shared name prefix', () => {
  assert.equal(isInFolder('入门/第1课.pdf', '入门'), true)
  assert.equal(isInFolder('入门/第一册/第1课.pdf', '入门'), true)
  assert.equal(isInFolder('入门补充/第1课.pdf', '入门'), false)
  assert.equal(isInFolder('入门.pdf', '入门'), false)
  assert.equal(isInFolder('入门.pdf', ''), true)
})
