import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'
import type { createFakeOpenAi } from './fake-openai'
import type { installExampleIpcProbe } from './example-ipc'

export async function verifyNoteCards(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  fake: ReturnType<typeof createFakeOpenAi>,
  probe: ReturnType<typeof installExampleIpcProbe>['control']
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const close = async () => {
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
  }
  const type = async (selector: string, value: string) => {
    await js(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
    )
  }
  const openCard = async () => {
    await js("Array.from(document.querySelectorAll('[data-assistant-save-note]')).at(-1).click()")
    await ready(window, "!!document.querySelector('[data-note-card]')")
  }
  const choose = async (id: string) => {
    await click(window, '[data-note-card-target]')
    await ready(
      window,
      `!!document.querySelector('[data-slot=select-item][data-value="${id}"]') || Array.from(document.querySelectorAll('[data-slot=select-item]')).some(el=>el.textContent.includes('A3 食べる'))`
    )
    await js(
      "Array.from(document.querySelectorAll('[data-slot=select-item]')).find(el=>el.textContent.includes('A3 食べる')).click()"
    )
    await ready(
      window,
      "!document.querySelector('[data-slot=select-content]') && !document.querySelector('[data-note-card]').textContent.includes('正在读取')"
    )
  }
  const before = await js('window.notes.list()')
  assert.equal(before.notes.length, 0)
  await openCard()
  await type('[data-note-card-title]', 'A3 食べる')
  await click(window, '[data-note-card-section] [role=checkbox]')
  assert.equal(await js("document.querySelector('[data-note-card-confirm]').disabled"), true)
  await click(window, '[data-note-card-section] [role=checkbox]')
  await type(
    '[data-note-card-section] textarea',
    '# 意思\n\n确认后的正文。\n\n## 用法\n\n- 食べる\n- 食べます\n\n| 词 | 意思 |\n|---|---|\n|パン|面包|'
  )
  await close()
  await click(window, '#assistant-trigger')
  assert.match(
    await js("document.querySelector('[data-note-card-section] textarea').value"),
    /确认后的正文/
  )
  assert.equal((await js('window.notes.list()')).notes.length, 0)
  for (const locale of ['zh-CN', 'en', 'ja']) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option="${locale}"]`)
    for (const theme of ['light', 'dark']) {
      await click(window, '[data-settings-theme]')
      await click(window, `[data-theme-option="${theme}"]`)
      await js("document.querySelector('[data-note-card]').scrollIntoView({block:'start'})")
      await capture(`note-card-${locale}-${theme}.png`)
    }
  }
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')
  probe.notes.delayMs = 500
  probe.notes.loseNextReply = true
  await click(window, '[data-note-card-confirm]')
  await ready(
    window,
    "document.querySelector('[data-note-card]')?.dataset.noteCardPhase==='saving'"
  )
  // Locked, not disabled: its text can be copied (0136, decision 11).
  assert.equal(
    await js("document.querySelector('[data-note-card-section] textarea').readOnly"),
    true
  )
  await ready(window, "!!document.querySelector('[data-note-card-failed]')")
  assert.equal((await js('window.notes.list()')).notes.length, 1)
  await capture('note-card-failed.png')
  await click(window, '[data-note-card-confirm]')
  await ready(window, "!!document.querySelector('[data-note-card-saved]')")
  assert.equal(probe.notes.requests.at(-1), probe.notes.requests.at(-2))
  probe.notes.delayMs = 0
  const noteId = (await js('window.notes.list()')).notes[0].noteId as string
  const original = await js(`window.notes.read('${noteId}')`)
  assert.ok(original.note.bodyJson.includes('sourceReference'))
  assert.ok(original.note.bodyJson.includes('gpt-desk-mini'))
  assert.ok(original.note.bodyJson.includes('确认后的正文'))
  await click(window, '[data-note-card-view]')
  await ready(window, "!!document.querySelector('[data-note-editor] [data-note-source]')")
  // 0116: the right panel is closed only by hand; it stays beside the note.
  assert.equal(
    await window.webContents.executeJavaScript("!!document.querySelector('#assistant-panel')"),
    true
  )
  await click(window, '[data-assistant-close]')
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await capture('assistant-saved-note.png')
  await click(window, '[data-note-source]')
  await ready(window, "document.querySelector('[data-page-input]')?.value==='3'")
  await capture('note-back-to-pdf.png')
  await click(window, '#assistant-trigger')
  await openCard()
  await choose(noteId)
  // The actual page editor blocks append, including while its last save settles.
  await click(window, '[data-notes-navigation]')
  await ready(window, `!!document.querySelector('[data-note-id="${noteId}"]')`)
  await click(window, `[data-note-id="${noteId}"]`)
  await ready(window, "!!document.querySelector('[data-note-card-editing]')")
  assert.equal(await js("document.querySelector('[data-note-card-confirm]').disabled"), true)
  await capture('note-card-editing.png')
  probe.notes.delayMs = 500
  await type('[data-note-editor] input', 'A3 食べる 离页保存')
  await click(window, '[data-settings-theme]')
  await ready(window, "!document.querySelector('[data-note-card-editing]')")
  await ready(window, "document.querySelector('[data-note-card-confirm]')?.disabled===false")
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await js(`window.notes.read('${noteId}')`)).note.title === 'A3 食べる 离页保存') break
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  probe.notes.delayMs = 0
  assert.equal(await js("!!document.querySelector('[data-note-card-editing]')"), false)
  // Modify only the title after the card read its target: aggregate revision still conflicts.
  const live = await js(`window.notes.read('${noteId}')`)
  const changed = await js(
    `window.notes.save({contractVersion:1,libraryId:${JSON.stringify(live.note.libraryId)},requestId:crypto.randomUUID(),useCase:'notes.update',useCaseVersion:1,input:{contractVersion:1,libraryId:${JSON.stringify(live.note.libraryId)},noteId:'${noteId}',changes:{title:{expectedRevision:'${live.note.titleRevision}',value:'A3 食べる 更新'}}}})`
  )
  assert.equal(changed.kind, 'committed')
  await click(window, '[data-note-card-confirm]')
  await ready(window, "!!document.querySelector('[data-note-card-changed]')")
  await capture('note-card-conflict.png')
  await click(window, '[data-note-card-reload]')
  await ready(
    window,
    "document.querySelector('[data-note-card]')?.dataset.noteCardPhase==='pending' && !document.querySelector('[data-note-card-confirm]').disabled"
  )
  await click(window, '[data-note-card-confirm]')
  await ready(window, "document.querySelectorAll('[data-note-card-saved]').length===2")
  const appended = await js(`window.notes.read('${noteId}')`)
  const oldBlocks = JSON.parse(original.note.bodyJson).document.content
  assert.deepEqual(
    JSON.parse(appended.note.bodyJson).document.content.slice(0, oldBlocks.length),
    oldBlocks
  )
  assert.equal((await js('window.notes.list()')).notes.length, 1)
  await close()
  const wordId = (await js('window.words.list()')).words.find(
    (word: { headword: string }) => word.headword === '食べる'
  ).entryId
  for (const provider of ['chatgpt', 'openai', 'anthropic', 'gemini'] as const) {
    if (provider === 'chatgpt') await js("window.ai.setMode('chatgpt')")
    else {
      const key =
        provider === 'gemini'
          ? 'AIzaDesktopTest0123456789abcdefgh'
          : provider === 'anthropic'
            ? 'sk-ant-test-01234567890123456789'
            : 'sk-test-01234567890123456789'
      await js(`window.ai.saveKey('${provider}','${key}')`)
      await js(`window.ai.useProvider('${provider}')`)
      await js("window.ai.setMode('api')")
    }
    await click(window, '#assistant-trigger')
    await click(window, '[data-assistant-new]')
    fake.chat.toolSteps = [
      { calls: [{ name: 'search_words', args: { query: '食べる' } }] },
      { calls: [{ name: 'get_word', args: { entryId: wordId } }] },
      { calls: [{ name: 'search_notes', args: { query: 'A3' } }] },
      { calls: [{ name: 'read_note', args: { noteId } }] },
      { text: '读取后的回答。' }
    ]
    const requestCount = fake.requests.length
    await type('[data-assistant-input]', '查阅我的生词和笔记')
    await click(window, '[data-assistant-send]')
    await ready(
      window,
      "document.querySelector('[data-assistant-message=assistant]')?.dataset.messageState==='done'"
    )
    assert.equal(fake.requests.length, requestCount + 5)
    await click(
      window,
      '[data-assistant-message=assistant]:last-of-type [data-assistant-source-toggle]'
    )
    assert.match(
      await js("document.querySelector('[data-assistant-consulted]').textContent"),
      /食べる.*A3/
    )
    await capture(`assistant-tools-${provider}.png`)
    const revisionBefore = (await js(`window.notes.read('${noteId}')`)).note.revision
    fake.chat.toolSteps = [
      {
        calls: [
          {
            name: 'propose_note',
            args: { title: '提案', text: '## 生成的提案\n\n必须由用户确认。', noteId }
          }
        ]
      },
      { text: '笔记提案等待确认。' }
    ]
    await type('[data-assistant-input]', '把这段解释存进笔记')
    await click(window, '[data-assistant-send]')
    await ready(window, "!!document.querySelector('[data-note-card]')")
    assert.equal((await js(`window.notes.read('${noteId}')`)).note.revision, revisionBefore)
    await capture(`assistant-propose-note-${provider}.png`)
    await click(window, '[data-note-card-discard]')
    await ready(window, "!!document.querySelector('[data-assistant-send]')")
    fake.chat.toolSteps = [
      {
        calls: [
          {
            name: 'propose_save_examples',
            args: {
              entryId: wordId,
              examples: [{ ja: '提案だけです。', reading: 'ていあんだけです。', zh: '只是提案。' }],
              note: ''
            }
          }
        ]
      },
      { text: '例句提案等待确认。' }
    ]
    await type('[data-assistant-input]', '把选中的例句存起来')
    await click(window, '[data-assistant-send]')
    await ready(window, "!!document.querySelector('[data-example-card]')")
    assert.equal(
      await js('document.querySelector(\'[data-example-item-ja="0"]\').value'),
      '提案だけです。'
    )
    await click(window, '[data-example-discard]')
    await ready(window, "!!document.querySelector('[data-assistant-send]')")
    assert.equal((await js(`window.notes.read('${noteId}')`)).note.revision, revisionBefore)
    await close()
  }
  await click(window, '#assistant-trigger')
  await click(window, '[data-assistant-new]')
  const writesBefore = probe.notes.requests.length
  fake.chat.toolSteps = [
    {
      calls: [
        { name: 'propose_note', args: { title: '第一篇', text: '甲', noteId: null } },
        { name: 'propose_note', args: { title: '第二篇', text: '乙', noteId: null } }
      ]
    }
  ]
  await type('[data-assistant-input]', '分别提出两张保存卡片')
  await click(window, '[data-assistant-send]')
  await ready(window, "document.querySelectorAll('[data-note-card]').length===2")
  await close()
  assert.equal(await js("document.querySelector('[data-example-pending-count]').textContent"), '2')
  await click(window, '#assistant-trigger')
  await click(window, '[data-note-card-discard]')
  await ready(window, "document.querySelectorAll('[data-note-card]').length===1")
  await click(window, '[data-note-card-discard]')
  await ready(window, "document.querySelectorAll('[data-note-card]').length===0")
  assert.equal(probe.notes.requests.length, writesBefore)
  await close()
  await js("window.ai.setMode('chatgpt')")
}
