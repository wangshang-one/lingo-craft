import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replyFileExtension, replyFiles } from '../src/shared/contracts/reply-files'
import { examplePayload } from '../src/shared/contracts/example-output'
import { replyBody } from '../src/renderer/src/features/assistant/state'

test('reply files preserve the completed fence bytes and never treat nested examples as files', () => {
  const answer = [
    'Here is the export.',
    '',
    '````markdown',
    '```text filename="example.csv"',
    'not a file',
    '```',
    '````',
    '',
    '~~~text filename="词汇.csv"',
    'word,meaning',
    'Craft,工艺',
    '~~~'
  ].join('\r\n')
  assert.deepEqual(
    [...replyFiles(answer)],
    [[9, { name: '词汇.csv', content: 'word,meaning\r\nCraft,工艺\r\n' }]]
  )
  assert.equal(replyFiles(answer.slice(0, -3)).size, 0)
})

test('reply files only accept bounded text and safe basenames', () => {
  for (const name of ['../report.csv', 'CON.csv', 'data.csv.html', 'C:\\data.csv', 'report.csv.'])
    assert.equal(replyFileExtension(name), undefined, name)
  assert.equal(replyFileExtension('Results.JSON'), 'json')
  assert.equal(replyFiles(`~~~text filename="report.csv"\n${'工'.repeat(33_000)}\n~~~`).size, 0)
})

test('a Markdown file keeps a nested example JSON fence intact', () => {
  const examples = { examples: [{ ja: '猫', reading: 'ねこ', zh: '猫' }] }
  const inner = ['```json', JSON.stringify(examples), '```', ''].join('\n')
  const message = '````text filename="lesson.md"\n' + inner + '````'
  assert.equal(examplePayload(message, true), null)
  assert.equal(replyFiles(replyBody(message, examples).text).get(1)?.content, inner)
})
