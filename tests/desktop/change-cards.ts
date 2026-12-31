import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, type SaveDialogOptions } from 'electron'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'
import type { createFakeOpenAi } from './fake-openai'
import type { FakeToolStep } from './fake-ai-stream'

// 0118: more read tools (with the PDF page open), change cards confirmed by hand,
// the setting that runs changes that can be undone, and undo. Fake services only.
export async function verifyChangeCards(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  fake: ReturnType<typeof createFakeOpenAi>
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const type = async (selector: string, value: string) => {
    await js(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
    )
  }
  const close = async () => {
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
  }
  const open = async () => {
    await click(window, '#assistant-trigger')
    await ready(window, "!!document.querySelector('[data-assistant-new]')")
    await click(window, '[data-assistant-new]')
  }
  const ask = async (text: string, steps: FakeToolStep[]) => {
    fake.chat.toolSteps = steps
    const previous = await js(
      "document.querySelectorAll('[data-assistant-message=assistant]').length"
    )
    await type('[data-assistant-input]', text)
    await click(window, '[data-assistant-send]')
    await ready(
      window,
      `(() => {
        const messages = document.querySelectorAll('[data-assistant-message=assistant]');
        return messages.length > ${previous} && Array.from(messages).at(-1)?.dataset.messageState === 'done';
      })()`
    )
  }
  const phase = (kind: string) =>
    js(`document.querySelector('[data-change-card="${kind}"]')?.dataset.changeCardPhase ?? null`)
  const waitPhase = (kind: string, wanted: string) =>
    ready(
      window,
      `document.querySelector('[data-change-card="${kind}"]')?.dataset.changeCardPhase===${JSON.stringify(wanted)}`
    )
  const words = async () =>
    (await js('window.words.list()')).words as { entryId: string; headword: string }[]

  await js("window.ai.setMode('chatgpt')")
  await js('window.ai.setAutoApply(false)')

  // ① The PDF page beside the assistant, the dictionary and review progress.
  await click(window, '[data-study-page="japanese/vocabulary"]')
  await ready(window, '!!document.querySelector(\'[data-word="食べる"]\')')
  await click(window, '[data-word="食べる"]')
  await ready(window, "!!document.querySelector('[data-encounter] [data-open-source]')")
  await click(window, '[data-encounter] [data-open-source]')
  await ready(window, "document.querySelector('[data-page-input]')?.value === '3'")
  await ready(
    window,
    `Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span')).some(el => el.textContent.trim() === '食べる')`
  )
  await open()
  const sentBefore = fake.requests.length
  await ask('对照这一页和 PDF 第 2 页。', [
    { calls: [{ name: 'read_current_page', args: {} }] },
    { calls: [{ name: 'read_document_page', args: { page: 2 } }] },
    { calls: [{ name: 'lookup_dictionary', args: { query: '食べる' } }] },
    { calls: [{ name: 'review_overview', args: {} }] },
    { text: '读完了。' }
  ])
  assert.equal(fake.requests.length, sentBefore + 5)
  const pageResult = fake.requests[sentBefore + 1].body
  assert.ok(pageResult.includes('课本.pdf'), 'the page result names the open PDF')
  assert.ok(pageResult.includes('食べる'), 'the page result carries the page text')
  assert.ok(fake.requests[sentBefore + 2].body.includes('Lingo page 2'))
  assert.ok(!fake.requests[sentBefore + 2].body.includes('assetId'))
  // The page goes out only when the model reads it, not with the question.
  assert.ok(!fake.requests[sentBefore].body.includes('课本.pdf'))
  await click(
    window,
    '[data-assistant-message=assistant]:last-of-type [data-assistant-source-toggle]'
  )
  assert.match(
    await js("document.querySelector('[data-assistant-consulted]').textContent"),
    /PDF 页面.*p\.3.*PDF 页面.*p\.2.*词典.*复习概况/
  )
  await capture('assistant-read-tools.png')
  await click(window, '[data-assistant-pdf-page="2"]')
  await ready(window, "document.querySelector('[data-page-input]')?.value === '2'")
  if (await js("!!document.querySelector('[data-assistant-panel]')")) await close()

  // ② Adding a word: a card, nothing written until confirmed.
  // The words scenario counts its words exactly afterwards, so this only takes
  // テレビ out of the list and puts the same dictionary entry back.
  const tv = (await words()).find((word) => word.headword === 'テレビ')
  assert.ok(tv, 'テレビ was saved earlier in this scenario')
  await open()
  await ask('把テレビ移出生词本', [
    { calls: [{ name: 'propose_remove_words', args: { entryIds: [tv.entryId] } }] }
  ])
  await waitPhase('remove-words', 'pending')
  assert.ok((await words()).some((word) => word.entryId === tv.entryId))
  await click(window, '[data-change-card-confirm]')
  await waitPhase('remove-words', 'saved')
  assert.ok(!(await words()).some((word) => word.entryId === tv.entryId))
  await ready(
    window,
    `(async () => {
    const list = await window.chats.list();
    if (!list.ok || !list.chats[0]) return false;
    const opened = await window.chats.open(list.chats[0].id);
    return opened.ok && opened.chat.items.some(item => item.proposalStatuses?.includes('completed'));
  })()`
  )
  await ask('这项操作完成了吗？附上结果文件。', [
    { text: '已处理。\n\n```text filename="词汇.csv"\nword,meaning\nCraft,工艺\n```' }
  ])
  await ready(window, '!!document.querySelector(\'[data-assistant-reply-file="词汇.csv"] button\')')
  assert.match(
    await js(
      "document.querySelector('[data-assistant-reply-file]').closest('[data-assistant-markdown]').textContent"
    ),
    /已处理/
  )
  const button = '[data-assistant-reply-file] button'
  const outputPath = path.join(app.getPath('userData'), 'assistant-reply-file-test.csv')
  const realDialog = dialog.showSaveDialog
  let dialogCalls = 0
  dialog.showSaveDialog = async (
    ownerOrOptions: BrowserWindow | SaveDialogOptions,
    settings?: SaveDialogOptions
  ) => {
    const options = settings ?? (ownerOrOptions as SaveDialogOptions)
    assert.equal(options?.defaultPath, '词汇.csv')
    assert.deepEqual(options?.filters, [{ name: 'CSV', extensions: ['csv'] }])
    dialogCalls++
    return dialogCalls === 1
      ? { canceled: true, filePath: '' }
      : { canceled: false, filePath: outputPath }
  }
  try {
    await click(window, button)
    await ready(window, `!document.querySelector('${button}').disabled`)
    assert.equal(dialogCalls, 1)
    await assert.rejects(readFile(outputPath), { code: 'ENOENT' })
    await click(window, button)
    await ready(window, `!document.querySelector('${button}').disabled`)
    assert.equal(dialogCalls, 2)
    assert.deepEqual(await readFile(outputPath), Buffer.from('word,meaning\nCraft,工艺\n'))
  } finally {
    dialog.showSaveDialog = realDialog
  }
  const history = JSON.parse(fake.requests.at(-1)!.body).input as {
    role?: string
    content?: unknown
  }[]
  assert.ok(
    history.some(
      (item) => item.role === 'assistant' && JSON.stringify(item.content).includes('应用提案回执')
    )
  )
  await close()
  await open()
  await ask('把テレビ加入生词本', [
    {
      calls: [
        {
          name: 'propose_add_words',
          args: { words: [{ headword: 'テレビ', reading: 'テレビ' }] }
        }
      ]
    }
  ])
  await waitPhase('add-words', 'pending')
  assert.ok(!(await words()).some((word) => word.headword === 'テレビ'))
  for (const theme of ['light', 'dark']) {
    await click(window, '[data-settings-theme]')
    await click(window, `[data-theme-option="${theme}"]`)
    await js("document.querySelector('[data-change-card]').scrollIntoView({block:'start'})")
    await capture(`change-card-add-words-${theme}.png`)
  }
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')
  await click(window, '[data-change-card-confirm]')
  await waitPhase('add-words', 'saved')
  // The same dictionary entry comes back (no second entry for the word).
  assert.ok((await words()).some((word) => word.entryId === tv.entryId))
  await close()

  // A note with sources cannot be rewritten: the card says why and runs nothing.
  const sourced = (await js('window.notes.list()')).notes[0].noteId as string
  const sourcedRevision = (await js(`window.notes.read('${sourced}')`)).note.revision
  await open()
  await ask('改写这篇笔记', [
    {
      calls: [
        { name: 'propose_edit_note', args: { noteId: sourced, title: null, text: '全部替换' } }
      ]
    }
  ])
  await waitPhase('edit-note', 'blocked')
  assert.equal(
    await js("document.querySelector('[data-change-card-error]').dataset.changeCardError"),
    'rich_content'
  )
  assert.equal((await js(`window.notes.read('${sourced}')`)).note.revision, sourcedRevision)
  await close()

  // A plain note is rewritten after confirming; the card shows before and after.
  const status = await js('window.notes.status()')
  const created = await js(
    `window.notes.save({contractVersion:1,libraryId:${JSON.stringify(status.libraryId)},requestId:crypto.randomUUID(),useCase:'notes.create',useCaseVersion:1,input:{contractVersion:1,libraryId:${JSON.stringify(status.libraryId)},title:'AP 改写',bodyJson:JSON.stringify({schemaVersion:1,document:{type:'doc',content:[{type:'paragraph',attrs:{blockId:crypto.randomUUID()},content:[{type:'text',text:'第一行'}]}]}})}})`
  )
  assert.equal(created.kind, 'committed')
  const plain = created.noteId as string
  const original = (await js(`window.notes.read('${plain}')`)).note.bodyJson as string
  await open()
  await ask('给这篇笔记补一行', [
    {
      calls: [
        {
          name: 'propose_edit_note',
          args: { noteId: plain, title: null, text: '第一行\n\n第二行（助手加的）' }
        }
      ]
    }
  ])
  await waitPhase('edit-note', 'pending')
  assert.match(
    await js(
      "Array.from(document.querySelectorAll('[data-diff=added]')).map(el=>el.textContent).join('|')"
    ),
    /第二行（助手加的）/
  )
  assert.equal(await js("document.querySelectorAll('[data-diff=removed]').length"), 0)
  for (const locale of ['zh-CN', 'en', 'ja']) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option="${locale}"]`)
    await js("document.querySelector('[data-change-card]').scrollIntoView({block:'start'})")
    await capture(`change-card-edit-note-${locale}.png`)
  }
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-change-card-confirm]')
  await waitPhase('edit-note', 'saved')
  assert.ok((await js(`window.notes.read('${plain}')`)).note.bodyJson.includes('第二行'))
  await close()

  // ③ The setting: changes that can be undone run at once, and undo works.
  await click(window, '[data-settings-ai]')
  await ready(window, "!!document.querySelector('[data-ai-auto-apply]')")
  await click(window, '[data-ai-auto-apply]')
  await ready(
    window,
    "document.querySelector('[data-ai-auto-apply]')?.getAttribute('aria-checked')==='true'"
  )
  assert.equal((await js('window.ai.status()')).autoApply, true)
  await js("document.querySelector('[data-ai-auto-apply]').scrollIntoView({block:'center'})")
  await capture('ai-auto-apply.png')

  await open()
  await ask('把这篇笔记放进回收站', [
    {
      calls: [
        {
          name: 'propose_trash_notes',
          args: { noteIds: [plain, '00000000-0000-4000-8000-000000000009'] }
        }
      ]
    }
  ])
  await waitPhase('trash-notes', 'saved')
  const recorded = JSON.parse(fake.requests.at(-1)!.body).input.find(
    (item: { type?: string }) => item.type === 'function_call_output'
  )
  assert.deepEqual(JSON.parse(recorded.output), { status: 'partially_completed' })
  assert.equal(
    await js("document.querySelector('[data-change-card-done]').textContent"),
    '部分完成'
  )
  assert.equal(await js("!!document.querySelector('[data-change-card-auto]')"), true)
  assert.equal((await js(`window.notes.details('${plain}')`)).deleted, true)
  await capture('change-card-auto.png')
  await click(window, '[data-change-card-undo]')
  await waitPhase('trash-notes', 'undone')
  assert.equal((await js(`window.notes.details('${plain}')`)).deleted, false)
  await close()

  // A rewrite that ran by itself is undone back to the body it replaced.
  await open()
  await ask('改写', [
    {
      calls: [
        { name: 'propose_edit_note', args: { noteId: plain, title: '新标题', text: '只剩这一行' } }
      ]
    }
  ])
  await waitPhase('edit-note', 'saved')
  const rewriteReceipt = JSON.parse(fake.requests.at(-1)!.body).input.find(
    (item: { type?: string }) => item.type === 'function_call_output'
  )
  assert.deepEqual(JSON.parse(rewriteReceipt.output), { status: 'completed' })
  const rewritten = (await js(`window.notes.read('${plain}')`)).note
  assert.equal(rewritten.title, '新标题')
  await click(window, '[data-change-card-undo]')
  await waitPhase('edit-note', 'undone')
  const restored = (await js(`window.notes.read('${plain}')`)).note
  assert.equal(restored.title, 'AP 改写')
  assert.ok(restored.bodyJson.includes('第二行'))
  assert.notEqual(restored.bodyJson, original)
  await close()

  // Removing a word runs at once; undo brings back the same entry.
  await open()
  await ask('把テレビ移出生词本', [
    { calls: [{ name: 'propose_remove_words', args: { entryIds: [tv.entryId] } }] }
  ])
  await waitPhase('remove-words', 'saved')
  assert.ok(!(await words()).some((word) => word.entryId === tv.entryId))
  await click(window, '[data-change-card-undo]')
  await waitPhase('remove-words', 'undone')
  assert.ok((await words()).some((word) => word.entryId === tv.entryId))
  await close()

  // Deleting examples cannot be undone, so it still waits for the user.
  const eat = (await words()).find((word) => word.headword === '食べる')!
  const examples = (await js(`window.words.detail('${eat.entryId}')`)).word.examples as {
    id: string
  }[]
  await open()
  await ask('删掉这些例句', [
    {
      calls: [
        {
          name: 'propose_delete_examples',
          args: { entryId: eat.entryId, exampleIds: [examples[0]?.id ?? 'missing-example'] }
        }
      ]
    }
  ])
  await ready(
    window,
    "['pending','blocked'].includes(document.querySelector('[data-change-card=\"delete-examples\"]')?.dataset.changeCardPhase)"
  )
  assert.equal(await js("!!document.querySelector('[data-change-card-auto]')"), false)
  assert.equal(
    (await js(`window.words.detail('${eat.entryId}')`)).word.examples.length,
    examples.length
  )
  await click(window, '[data-change-card-discard]')
  assert.equal(await phase('delete-examples'), null)
  await close()

  // The older cards follow the same setting: a new note is saved, then undone to the trash.
  await open()
  await ask('存成新笔记', [
    {
      calls: [
        { name: 'propose_note', args: { title: 'AP 自动', text: '自动保存的正文', noteId: null } }
      ]
    }
  ])
  await ready(window, "!!document.querySelector('[data-note-card-auto]')")
  const auto = (await js('window.notes.list()')).notes.find(
    (note: { title: string }) => note.title === 'AP 自动'
  )
  assert.ok(auto)
  await click(window, '[data-note-card-undo]')
  await ready(window, "!!document.querySelector('[data-note-card-undone]')")
  assert.equal((await js(`window.notes.details('${auto.noteId}')`)).deleted, true)
  await close()

  await js('window.ai.setAutoApply(false)')
}
