import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  attachmentName,
  attachmentType,
  chatRequest,
  checkAttachment,
  claudeContent,
  createAttachmentHolder,
  prepareChat,
  validChatRequest
} from '../src/main/modules/ai'
import { createAttachmentHost } from '../src/main/ai/attachments'
import { AI_ATTACHMENT_LIMITS, type AiAttachment } from '../src/shared/contracts/ai'

// 0117: files for the assistant (images and PDFs).

const MB = 1024 * 1024
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9])
const WEBP = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8 ')])
const PDF = new Uint8Array(Buffer.from('%PDF-1.7\n%test'))
const sized = (head: Uint8Array, size: number) => {
  const bytes = new Uint8Array(size)
  bytes.set(head)
  return bytes
}
let counter = 0
const newId = () => `file-${++counter}`

test('a file is what its first bytes say, never its name', () => {
  assert.equal(attachmentType(PNG), 'image/png')
  assert.equal(attachmentType(JPEG), 'image/jpeg')
  assert.equal(attachmentType(WEBP), 'image/webp')
  assert.equal(attachmentType(PDF), 'application/pdf')
  assert.equal(attachmentType(new Uint8Array(Buffer.from('MZ\x90 not an image'))), null)
  assert.equal(attachmentType(new Uint8Array(Buffer.from('RIFFxxxxWAVE'))), null)
  assert.equal(attachmentType(new Uint8Array()), null)
})

test('size limits: images 3.75 MB (5 MB once encoded, as Claude counts), PDFs 20 MB', () => {
  assert.deepEqual(checkAttachment(new Uint8Array()), { kind: 'rejected', code: 'unreadable' })
  const largest = sized(PNG, 3.75 * MB)
  assert.deepEqual(checkAttachment(largest), { kind: 'ok', type: 'image/png' })
  assert.ok(Buffer.from(largest).toString('base64').length <= 5 * MB)
  assert.deepEqual(checkAttachment(sized(PNG, 3.75 * MB + 1)), {
    kind: 'rejected',
    code: 'too_large'
  })
  assert.deepEqual(checkAttachment(sized(PDF, 20 * MB)), { kind: 'ok', type: 'application/pdf' })
  assert.deepEqual(checkAttachment(sized(PDF, 20 * MB + 1)), {
    kind: 'rejected',
    code: 'too_large'
  })
  assert.deepEqual(checkAttachment(new Uint8Array([1, 2, 3])), {
    kind: 'rejected',
    code: 'unsupported'
  })
})

test('names: the last part of a path, no control characters, at most 120 characters', () => {
  assert.equal(attachmentName('C:\\Users\\me\\Desktop\\課本.pdf'), '課本.pdf')
  assert.equal(attachmentName('/home/me/a\u0000b\u001f.png'), 'ab.png')
  assert.equal(attachmentName(''), 'file')
  assert.equal(Array.from(attachmentName('あ'.repeat(500))).length, 120)
})

// One folder (0136), decision 16.1: "Nothing goes because no list has it, because an answer has ended or
// because room is needed: when there is no room, the new file is refused." 16.2: "its commit lets go only
// of the contents that it was given." 16.3: a question has its files "also beyond the room for new files".
test('the holder takes files up to its limit and refuses the next one; it lets go of those that are named, and of what a save was given', () => {
  const holder = createAttachmentHolder(newId, 50)
  const first = holder.add('a.png', sized(PNG, 20))
  const second = holder.add('b.pdf', sized(PDF, 20))
  assert.equal(first.kind, 'added')
  assert.equal(second.kind, 'added')
  // Over the limit: refused, nothing changes.
  assert.deepEqual(holder.add('c.png', sized(PNG, 20)), { kind: 'rejected', code: 'full' })
  assert.equal(holder.total(), 40)
  const firstId = first.kind === 'added' ? first.attachment.id : ''
  const secondId = second.kind === 'added' ? second.attachment.id : ''
  holder.release([firstId])
  assert.equal(holder.get(firstId), null)
  assert.ok(holder.get(secondId), 'what is not named stays')
  // What a question takes from the store has its place also when there is no room.
  const stored = (id: string) => ({
    ...{ id, name: `${id}.png`, type: 'image/png' as const, size: 20 },
    bytes: sized(PNG, 20)
  })
  holder.hold([stored('t1'), stored('t2')])
  assert.equal(holder.total(), 60)
  assert.deepEqual(holder.add('d.png', PNG), { kind: 'rejected', code: 'full' })
  assert.ok(['t1', 't2', secondId].every((id) => holder.get(id)))
  // Two saves have been given t1. Between them a question took it: the first commit is not for it.
  const given = holder.get('t1')!
  holder.hold([given])
  const again = holder.get('t1')!
  holder.saved([given])
  assert.ok(holder.get('t1'), 'taken since, for a question that is not saved')
  holder.saved([again])
  assert.equal(holder.get('t1'), null)
  assert.ok(holder.get('t2') && holder.get(secondId), 'only what it was given')
})

const file = (id: string, size = 10, type: AiAttachment['type'] = 'image/png'): AiAttachment => ({
  id,
  name: `${id}.png`,
  type,
  size
})
const request = (turns: unknown[]) => ({ turnId: 'turn-1', purpose: 'chat', turns })

test('a request may carry at most 5 files per question and 20 MB in all, on questions only', () => {
  const ask = (attachments: AiAttachment[]) => ({ role: 'user', content: '看图', attachments })
  assert.equal(validChatRequest(request([ask([file('a'), file('b')])])), true)
  assert.equal(
    validChatRequest(request([ask(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => file(id)))])),
    false
  )
  assert.equal(
    validChatRequest(
      request([
        ask([file('a', 15 * MB, 'application/pdf')]),
        { role: 'assistant', content: '好' },
        ask([file('b', 5 * MB + 1, 'application/pdf')])
      ])
    ),
    false,
    'over 20 MB together'
  )
  assert.equal(
    validChatRequest(request([{ role: 'assistant', content: 'x', attachments: [file('a')] }])),
    false
  )
  assert.equal(validChatRequest(request([ask([{ ...file('a'), missing: true }])])), false)
  assert.equal(
    validChatRequest(request([ask([{ ...file('a'), type: 'text/html' } as never])])),
    false
  )
  assert.equal(validChatRequest(request([ask([{ ...file('a'), id: '../x' }])])), false)
  assert.equal(validChatRequest(request([ask([file('a', 4 * MB)])])), false, 'image over 3.75 MB')
})

test('each service gets the files in its own form; turns without files stay plain text', () => {
  const files = new Map([
    ['img', { name: 'p.png', type: 'image/png' as const, data: 'UE5H' }],
    ['doc', { name: '課本.pdf', type: 'application/pdf' as const, data: 'JVBERg==' }]
  ])
  const prepared = prepareChat(
    request([
      { role: 'user', content: '第一问', attachments: [file('img')] },
      { role: 'assistant', content: '答' },
      {
        role: 'user',
        content: '第二问',
        attachments: [file('doc', 10, 'application/pdf')]
      }
    ]) as never,
    files
  )
  assert.equal(prepared.turns[0].files?.[0].name, 'p.png')
  assert.equal(prepared.turns[1].files, undefined)
  const input = { model: 'gpt-x', effort: null, instructions: 'i', turns: prepared.turns }

  const openai = JSON.parse(chatRequest('openai', 'key', input).body!)
  assert.deepEqual(openai.input[0].content, [
    { type: 'input_text', text: '第一问' },
    { type: 'input_image', image_url: 'data:image/png;base64,UE5H' }
  ])
  assert.equal(openai.input[1].content, '答')
  assert.deepEqual(openai.input[2].content[1], {
    type: 'input_file',
    filename: '課本.pdf',
    file_data: 'data:application/pdf;base64,JVBERg=='
  })
  // The ChatGPT plan route uses the same form.
  const plan = JSON.parse(chatRequest('chatgpt', 'token', input).body!)
  assert.deepEqual(plan.input[0].content, openai.input[0].content)

  const gemini = JSON.parse(chatRequest('gemini', 'key', input).body!)
  assert.deepEqual(gemini.contents[0].parts, [
    { inlineData: { mimeType: 'image/png', data: 'UE5H' } },
    { text: '第一问' }
  ])
  assert.deepEqual(gemini.contents[1].parts, [{ text: '答' }])

  assert.deepEqual(claudeContent('看', [...files.values()]), [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } },
    {
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' },
      title: '課本.pdf'
    },
    { type: 'text', text: '看' }
  ])
  assert.equal(claudeContent('只有文字', []), '只有文字')
})

test('the host reads chosen files, refuses big ones unread, and names what it refused', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-attach-'))
  try {
    const png = path.join(root, 'shot.png')
    const pdf = path.join(root, 'book.pdf')
    const text = path.join(root, 'notes.txt')
    const big = path.join(root, 'big.pdf')
    await writeFile(png, PNG)
    await writeFile(pdf, PDF)
    await writeFile(text, 'plain text')
    await writeFile(big, sized(PDF, AI_ATTACHMENT_LIMITS.pdfBytes + 1))
    const host = createAttachmentHost({
      pick: async () => [png, pdf, text, big, path.join(root, 'gone.png')],
      newId
    })
    const result = await host.pick()
    assert.ok(result.ok)
    assert.deepEqual(
      result.added.map((item) => [item.name, item.type, item.size]),
      [
        ['shot.png', 'image/png', PNG.length],
        ['book.pdf', 'application/pdf', PDF.length]
      ]
    )
    assert.deepEqual(result.rejected, [
      { name: 'notes.txt', code: 'unsupported' },
      { name: 'big.pdf', code: 'too_large' },
      { name: 'gone.png', code: 'unreadable' }
    ])
    // Ready to send, by ID; a file let go is reported as gone.
    const ids = result.added.map((item) => item.id)
    const ready = await host.files(ids)
    assert.ok(ready.ok)
    assert.equal(ready.files.get(ids[0])?.data, Buffer.from(PNG).toString('base64'))
    host.release([ids[0]])
    assert.deepEqual(await host.files(ids), { ok: false, missing: [ids[0]] })
    // Dropped or pasted bytes are checked the same way.
    const pasted = host.add('C:\\tmp\\clip.png', PNG)
    assert.ok(pasted.ok && pasted.added[0].name === 'clip.png')
    const wrong = host.add('x.png', new Uint8Array(Buffer.from('GIF89a')))
    assert.ok(wrong.ok && wrong.rejected[0].code === 'unsupported')
    // A failing dialog is a plain failure.
    const broken = createAttachmentHost({
      pick: async () => {
        throw new Error('dialog')
      }
    })
    assert.deepEqual(await broken.pick(), { ok: false, code: 'failed' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// "When one cannot be had, nothing is sent, that is told, and the file is shown as missing." (16.3)
test('what the store has is checked when it is read: a content that is no image and no PDF cannot be had', async () => {
  const stored = (id: string, bytes: Uint8Array) => ({
    ...{ id, name: `${id}.png`, type: 'image/png' as const, size: bytes.length },
    bytes
  })
  const all = [stored('good', PNG), stored('bad', new Uint8Array([1, 2, 3]))]
  const host = createAttachmentHost({
    pick: async () => [],
    stored: async (ids) => all.filter(({ id }) => ids.includes(id))
  })
  assert.deepEqual(await host.files(['good', 'bad']), { ok: false, missing: ['bad'] })
  assert.deepEqual(await host.take(['good', 'bad']), {
    ...{ ok: false, code: 'attachment_missing' },
    missing: ['bad']
  })
  assert.equal(host.held('good'), null, 'all or none: nothing is held for it')
  assert.deepEqual(await host.take(['good']), { ok: true })
  assert.ok(host.held('good'))
})

test('review: the real size of what a request sends is counted; picks read at most five and none without room', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-attach-'))
  try {
    const host = createAttachmentHost({ pick: async () => [], newId })
    // Each PDF under its own limit, together over the 20 MB a request may carry,
    // whatever sizes a page claims.
    const first = host.add('a.pdf', sized(PDF, 12 * MB))
    const second = host.add('b.pdf', sized(PDF, 12 * MB))
    assert.ok(first.ok && second.ok)
    const ids = [first.added[0].id, second.added[0].id]
    // None of them is missing.
    assert.deepEqual(await host.files(ids), { ok: false, missing: [] })
    const one = await host.files([ids[0]])
    assert.ok(one.ok && one.files.size === 1)

    const paths: string[] = []
    for (const name of ['1', '2', '3', '4', '5', '6', '7']) {
      const file = path.join(root, `${name}.png`)
      await writeFile(file, PNG)
      paths.push(file)
    }
    const many = createAttachmentHost({ pick: async () => paths, newId })
    const picked = await many.pick()
    assert.ok(picked.ok)
    assert.equal(picked.added.length, 5)
    assert.deepEqual(
      picked.rejected.map((item) => [item.name, item.code]),
      [
        ['6.png', 'too_many'],
        ['7.png', 'too_many']
      ]
    )
    // No room left: a chosen file is refused (checked from its size before reading).
    const big = path.join(root, 'big.pdf')
    await writeFile(big, sized(PDF, 19 * MB))
    const crowded = createAttachmentHost({ pick: async () => [big], newId })
    for (const name of ['x', 'y', 'z'])
      assert.ok(crowded.add(`${name}.pdf`, sized(PDF, 18 * MB)).ok)
    const refused = await crowded.pick()
    assert.ok(refused.ok)
    assert.deepEqual(refused.rejected, [{ name: 'big.pdf', code: 'full' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('review: files stay in place when tool rounds follow the question', () => {
  const files = new Map([['img', { name: 'p.png', type: 'image/png' as const, data: 'UE5H' }]])
  const prepared = prepareChat(
    request([{ role: 'user', content: '看图', attachments: [file('img')] }]) as never,
    files
  )
  const body = JSON.parse(
    chatRequest('openai', 'key', {
      model: 'gpt-x',
      effort: null,
      instructions: 'i',
      turns: prepared.turns,
      exchanges: [
        {
          output: [{ type: 'function_call', call_id: 'c1', name: 'list_words', arguments: '{}' }],
          calls: [{ id: 'c1', name: 'list_words', arguments: {} }],
          results: ['[]']
        }
      ]
    } as never).body!
  )
  assert.deepEqual(body.input[0].content[1], {
    type: 'input_image',
    image_url: 'data:image/png;base64,UE5H'
  })
  assert.equal(body.input.at(-1).type, 'function_call_output')
})
