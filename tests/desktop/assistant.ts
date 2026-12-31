import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'
import type { createFakeOpenAi } from './fake-openai'
import { verifyExampleCards } from './example-cards'
import { verifyNoteCards } from './note-cards'
import { verifyChangeCards } from './change-cards'
import type { installExampleIpcProbe } from './example-ipc'

export async function verifyAssistant(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  fake: ReturnType<typeof createFakeOpenAi>,
  selectPdfText: (word: string) => Promise<unknown>,
  exampleProbe: ReturnType<typeof installExampleIpcProbe>['control']
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const close = async () => {
    await js(
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
    )
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
  }
  const type = async (selector: string, value: string) => {
    await js(
      `(() => { const el=document.querySelector(${JSON.stringify(selector)}); const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
    )
  }
  const latestDone = () =>
    ready(
      window,
      "Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState === 'done'"
    )
  await js("window.ai.setMode('chatgpt')")
  // 0116: the top-right button and the round button open the same assistant.
  await click(window, '#assistant-trigger')
  await ready(
    window,
    "!!document.querySelector('[data-assistant-panel]') && !document.querySelector('#assistant-trigger')"
  )
  // In the right panel the panel's own button (on its left) closes it.
  await click(window, '[data-assistant-close]')
  await ready(window, "!!document.querySelector('#assistant-trigger')")
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-model]')")
  await ready(window, "!!document.querySelector('[data-assistant-disclosure]')")
  await type('[data-assistant-input]', '先读外发说明')
  const beforeDisclosure = fake.requests.length
  await js(
    "document.querySelector('[data-assistant-input]').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
  )
  assert.equal(fake.requests.length, beforeDisclosure)
  assert.equal(await js("document.querySelector('[data-assistant-input]').value"), '先读外发说明')
  await type('[data-assistant-input]', '')
  await click(window, '[data-assistant-acknowledge]')
  assert.deepEqual(
    await js(`(() => {
      const button = document.querySelector('[data-assistant-account]')
      return { icon: !!button.querySelector('.lucide-circle-user-round'),
        arrow: !!button.querySelector('.lucide-chevron-down'), text: button.textContent.trim(),
        hasTitle: !!button.title }
    })()`),
    { icon: true, arrow: true, text: '', hasTitle: true }
  )
  await click(window, '[data-assistant-account]')
  await ready(window, "document.querySelectorAll('[data-assistant-account-option]').length === 2")
  await capture('ai-assistant-account-picker-clean.png')
  await click(window, '[data-assistant-account-option="1"]')
  await ready(window, "!document.querySelector('[data-assistant-account-menu]')")
  // The ChatGPT account's model and effort are managed in the assistant's menu.
  await ready(
    window,
    "!!document.querySelector('[data-assistant-model]') && !document.querySelector('[data-assistant-model]').disabled"
  )
  const expectModelLogo = async (asset: string) => {
    await ready(
      window,
      `(() => {
        const trigger = document.querySelector('[data-assistant-model]')
        const logo = trigger?.querySelector('img')
        return logo?.naturalWidth > 0 && new URL(logo.src).pathname.split('/').at(-1).startsWith('${asset}-') &&
          !!trigger.querySelector('.lucide-chevron-down') && trigger.textContent.trim() === ''
      })()`
    )
  }
  await expectModelLogo('openai')
  await click(window, '[data-assistant-model]')
  await ready(window, "!!document.querySelector('[data-assistant-effort=high]')")
  assert.deepEqual(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-model-option]')).map((row) => [row.dataset.assistantModelOption, row.getAttribute('aria-checked'), row.textContent.includes('（默认）')])"
    ),
    [
      ['gpt-desk', 'true', true],
      ['gpt-desk-mini', 'false', false]
    ]
  )
  assert.deepEqual(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-effort]')).map((row) => [row.dataset.assistantEffort, row.getAttribute('aria-checked'), row.textContent.includes('（默认）')])"
    ),
    [
      ['low', 'false', false],
      ['medium', 'true', true],
      ['high', 'false', false]
    ]
  )
  assert.equal(
    await js("document.querySelector('[data-assistant-model]').title"),
    'GPT Desk · 中等'
  )
  await capture('assistant-model-menu.png')
  await click(window, '[data-assistant-effort=high]')
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await ready(
    window,
    "document.querySelector('[data-assistant-model]').title === 'GPT Desk · 深入'"
  )
  const chosen = (await js('window.ai.status()')).chatgpt
  assert.deepEqual([chosen.model, chosen.effort], ['gpt-desk', 'high'])
  // Reopening with the same account must keep the label throughout a slow catalog refresh.
  await ready(window, "!document.querySelector('[data-assistant-model]').disabled")
  await click(window, '[data-assistant-close]')
  await ready(window, "!!document.querySelector('#assistant-trigger')")
  const modelReads = () =>
    fake.calls.filter((url) => url === 'https://api.openai.com/v1/models').length
  // A fresh renderer has no in-memory catalog. Keep the official name until the service replies.
  await window.loadURL(window.webContents.getURL())
  // Renderer navigation drops the smoke runner's animation overrides.
  await window.webContents.insertCSS(
    '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; caret-color: transparent !important; }'
  )
  await ready(window, "!!document.querySelector('#assistant-trigger')")
  let finishColdRead!: () => void
  fake.catalogs.openAiWait = new Promise<void>((resolve) => (finishColdRead = resolve))
  try {
    await click(window, '#assistant-trigger')
    await ready(
      window,
      "document.querySelector('[data-assistant-model]')?.getAttribute('aria-busy') === 'true' && document.querySelector('[data-assistant-model]').title === 'GPT Desk · 深入'"
    )
    // Spec D7: during the first catalog read the menu opens, Refresh models
    // says it is refreshing, and both it and AI settings stay usable.
    assert.equal(await js("document.querySelector('[data-assistant-model]').disabled"), false)
    await click(window, '[data-assistant-model]')
    await ready(window, "!!document.querySelector('[data-assistant-refresh-models]')")
    assert.deepEqual(
      await js(
        "(() => { const item = document.querySelector('[data-assistant-refresh-models]'); const settings = Array.from(document.querySelectorAll('[data-slot=dropdown-menu-item]')).find((row) => row.textContent.trim() === 'AI 设置'); return [item.textContent.trim(), item.dataset.loading, item.hasAttribute('data-disabled'), !!settings && !settings.hasAttribute('data-disabled')] })()"
      ),
      ['正在刷新模型…', 'true', false, true]
    )
    await capture('assistant-model-menu-first-read.png')
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  } finally {
    delete fake.catalogs.openAiWait
    finishColdRead()
  }
  await ready(window, "document.querySelector('[data-assistant-model]')?.disabled === false")
  await click(window, '[data-assistant-close]')
  await click(window, '[data-settings-ai]')
  const beforeReopen = modelReads()
  let releaseCatalog!: () => void
  fake.catalogs.openAiWait = new Promise<void>((resolve) => (releaseCatalog = resolve))
  try {
    await click(window, '#assistant-trigger')
    const deadline = Date.now() + 5000
    while (modelReads() === beforeReopen && Date.now() < deadline) await delay(25)
    assert.equal(modelReads() - beforeReopen, 1, 'opening refreshes the catalog once')
    assert.equal(
      await js("document.querySelector('[data-assistant-model]').title"),
      'GPT Desk · 深入',
      'the model label stays stable while the new catalog is loading'
    )
    await click(window, '[data-settings-language]')
    await ready(window, "!document.querySelector('[data-ai-mode]')")
    await click(window, '[data-settings-ai]')
    await ready(window, "!!document.querySelector('[data-ai-chatgpt][data-ai-mode-active=true]')")
    await click(window, '[data-assistant-model]')
    await ready(window, "!!document.querySelector('[data-assistant-model-option=gpt-desk]')")
    assert.equal(
      modelReads() - beforeReopen,
      1,
      'visiting settings and opening the menu add no request'
    )
  } finally {
    delete fake.catalogs.openAiWait
    releaseCatalog()
  }
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await ready(
    window,
    "document.querySelector('[data-assistant-model]').title === 'GPT Desk · 深入'"
  )
  await click(window, '[data-assistant-model]')
  await ready(window, "!!document.querySelector('[data-assistant-effort=low]')")
  await click(window, '[data-assistant-effort=low]')
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await ready(
    window,
    "document.querySelector('[data-assistant-model]').title === 'GPT Desk · 轻量'"
  )
  const defaultEffort = (await js('window.ai.status()')).chatgpt
  assert.deepEqual([defaultEffort.model, defaultEffort.effort], ['gpt-desk', 'low'])
  await ready(
    window,
    "!!document.querySelector('[data-assistant-model]') && !document.querySelector('[data-assistant-model]').disabled"
  )
  await click(window, '[data-assistant-model]')
  await ready(window, '!!document.querySelector(\'[data-assistant-model-option="gpt-desk-mini"]\')')
  await click(window, '[data-assistant-model-option="gpt-desk-mini"]')
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  assert.equal((await js('window.ai.status()')).chatgpt.model, 'gpt-desk-mini')
  await click(window, '[data-assistant-input]')
  await window.webContents.insertText('解释食べる')
  await click(window, '[data-assistant-send]')
  await ready(window, "!!document.querySelector('[data-assistant-stop]')")
  await ready(
    window,
    "document.querySelector('[data-assistant-message=assistant]')?.textContent.includes('意思')"
  )
  await capture('assistant-streaming.png')
  await ready(
    window,
    "!!document.querySelector('[data-assistant-message=assistant][data-message-state=done]')"
  )
  assert.equal(
    await js("!!document.querySelector('[data-assistant-markdown] [data-slot=table]')"),
    true
  )
  assert.deepEqual(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-markdown] a')).map(link => link.href)"
    ),
    ['https://example.com/']
  )
  const replyFonts = await js(`(() => {
    const reply = document.querySelector('[data-assistant-markdown]')
    const family = (selector) => getComputedStyle(reply.querySelector(selector)).fontFamily
    return { heading: family('h2'), body: family('p'), code: family('code') }
  })()`)
  assert.equal(replyFonts.heading, replyFonts.body)
  assert.match(replyFonts.body, /Segoe UI.*Microsoft YaHei UI/)
  assert.match(replyFonts.code, /^Consolas/)
  assert.equal(await js("document.querySelectorAll('[data-assistant-markdown] script').length"), 0)
  // Spec D5: task list items are disabled checkboxes without bullets, named by state.
  assert.deepEqual(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-markdown] li.task-list-item')).map((item) => [getComputedStyle(item).listStyleType, item.querySelector('[data-slot=checkbox]')?.getAttribute('aria-label'), item.querySelector('[data-slot=checkbox]')?.disabled])"
    ),
    [
      ['none', '已完成的任务', true],
      ['none', '未完成的任务', true]
    ]
  )
  assert.equal(await js('window.__unsafeAssistant === undefined'), true)
  await click(window, '[data-dictionary-navigation]')
  assert.equal(await js("document.querySelectorAll('[data-assistant-message]').length"), 2)
  await capture('assistant-conversation.png')
  // Spec A13: a completed reply offers Regenerate.
  assert.deepEqual(
    await js(
      "(() => { const b = document.querySelector('[data-assistant-regenerate]'); return [b.dataset.assistantRegenerate, b.textContent.trim()] })()"
    ),
    ['regenerate', '重新生成']
  )
  await click(window, '[data-assistant-regenerate]')
  await ready(window, "!!document.querySelector('[data-assistant-stop]')")
  await ready(
    window,
    "document.querySelector('[data-assistant-message=assistant]')?.textContent.includes('意思')"
  )
  await click(window, '[data-assistant-stop]')
  await ready(window, "!!document.querySelector('[data-message-state=stopped]')")
  // Spec A13: a stopped reply offers Retry.
  await ready(
    window,
    "document.querySelector('[data-assistant-regenerate]')?.dataset.assistantRegenerate === 'retry' && document.querySelector('[data-assistant-regenerate]').textContent.trim() === '重试'"
  )
  await click(window, '[data-assistant-new]')
  assert.equal(await js("document.querySelectorAll('[data-assistant-message]').length"), 0)
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-assistant-panel]')")

  // Quick entry: dictionary meaning, then queue a second purpose while streaming.
  await type('[data-dictionary-search]', '食べる')
  await ready(window, "!!document.querySelector('[data-dictionary-ai=explain]')")
  await click(window, '[data-dictionary-ai=explain]')
  await ready(window, "!!document.querySelector('[data-assistant-stop]')")
  const calls = fake.requests.length
  await click(window, '[data-dictionary-ai=examples]')
  await ready(window, "!!document.querySelector('[data-assistant-context]')")
  assert.equal(fake.requests.length, calls, 'busy quick entry must not start another request')
  await latestDone()
  assert.ok(fake.requests.at(-1)!.body.includes('to eat'))
  await click(window, '[data-assistant-send]')
  await ready(
    window,
    "document.querySelectorAll('[data-assistant-examples] [data-example-id]').length === 3"
  )
  assert.equal(await js("document.querySelector('[data-example-id]')?.dataset.exampleId"), '1-1')
  await capture('assistant-examples.png')
  assert.match(
    await js(
      "getComputedStyle(document.querySelector('[data-assistant-examples] [lang=ja]')).fontFamily"
    ),
    /Segoe UI.*Yu Gothic UI/
  )
  await click(window, '[data-assistant-examples] [data-speak-button]')
  await ready(window, "!!document.querySelector('[data-assistant-examples] [data-speak-source]')")
  await type('[data-assistant-input]', '简单一点')
  await click(window, '[data-assistant-send]')
  await ready(window, '!!document.querySelector(\'[data-example-id="2-1"]\')')
  assert.ok(fake.requests.at(-1)!.body.includes('1-2:'), 'follow-up carries stable example IDs')
  // Spec A13: only the latest reply offers Retry or Regenerate.
  await latestDone()
  const offered: boolean[] = await js(
    "Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).map((reply) => !!reply.querySelector('[data-assistant-regenerate]'))"
  )
  assert.ok(offered.length > 1, 'several replies')
  assert.deepEqual(
    offered,
    offered.map((_, index) => index === offered.length - 1)
  )
  await verifyExampleCards(window, capture, exampleProbe)
  await close()
  await click(window, '#assistant-trigger')
  assert.equal(await js("!!document.querySelector('[data-assistant-disclosure]')"), false)

  // Six localized theme captures with a completed group, plus minimum-window Sheet.
  for (const locale of ['zh-CN', 'en', 'ja']) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option="${locale}"]`)
    await ready(window, `document.documentElement.lang === '${locale}'`)
    for (const theme of ['light', 'dark']) {
      await click(window, '[data-settings-theme]')
      await click(window, `[data-theme-option="${theme}"]`)
      await ready(
        window,
        `document.documentElement.classList.contains('dark') === ${theme === 'dark'}`
      )
      await capture(`assistant-${locale}-${theme}.png`)
    }
  }
  window.setSize(860, 620)
  await ready(
    window,
    "document.querySelector('[data-assistant-panel]')?.getAttribute('role') === 'dialog'"
  )
  await ready(
    window,
    "(() => {const r=document.querySelector('[data-assistant-send]').getBoundingClientRect();return r.bottom <= innerHeight && r.right <= innerWidth})()"
  )
  await capture('assistant-minimum.png')
  await close()
  window.setSize(1240, 820)
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')

  // Saved word and PDF carry the intended source, not an entire file.
  await click(window, '[data-study-page="japanese/vocabulary"]')
  await ready(window, '!!document.querySelector(\'[data-word="食べる"]\')')
  await click(window, '[data-word="食べる"]')
  await ready(window, "!!document.querySelector('[data-word-ai=explain]')")
  await click(window, '[data-word-ai=explain]')
  await latestDone()
  assert.ok(fake.requests.at(-1)!.body.includes('たべる'))
  await close()
  await click(window, '[data-encounter] [data-open-source]')
  await ready(window, "document.querySelector('[data-page-input]')?.value === '3'")
  await ready(
    window,
    `Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span')).some(el => el.textContent.trim() === '食べる')`
  )
  if (!(await selectPdfText('食べる')))
    throw new Error('PDF text layer was not ready for assistant selection')
  await ready(window, "!!document.querySelector('[data-selection-ai=analyze]')")
  await click(window, '[data-selection-ai=analyze]')
  await latestDone()
  const pdfRequest = fake.requests.at(-1)!.body
  assert.ok(pdfRequest.includes('课本.pdf'))
  assert.ok(pdfRequest.includes('\\"page\\":3'))
  assert.ok(pdfRequest.includes('分析句子'))
  await capture('assistant-pdf-source.png')
  await verifyNoteCards(window, capture, fake, exampleProbe)
  await verifyChangeCards(window, capture, fake)

  // Changing connection while streaming requires an explicit choice.
  await click(window, '[data-settings-ai]')
  await ready(window, "!!document.querySelector('[data-ai-chatgpt] [data-ai-current-mode]')")
  await click(window, '#assistant-trigger')
  await click(window, '[data-assistant-new]')
  await type('[data-assistant-input]', 'Connection switch while streaming')
  await ready(window, "!!document.querySelector('[data-assistant-send]:not(:disabled)')")
  const previousDelay = fake.chat.delayMs
  fake.chat.delayMs = 2500
  try {
    await click(window, '[data-assistant-send]')
    await ready(window, "!!document.querySelector('[data-assistant-stop]')")
    await click(window, '[data-ai-mode]')
    await click(window, '[data-ai-mode-option="api"]')
    await ready(window, "!!document.querySelector('[data-ai-confirm-mode-dialog]')")
    await click(window, '[data-ai-cancel-mode]')
    await ready(
      window,
      `!document.querySelector('[data-ai-confirm-mode-dialog]') &&
      document.activeElement === document.querySelector('[data-ai-mode]')`
    )
    assert.equal((await js('window.ai.status()')).mode, 'chatgpt')
    assert.equal(await js("!!document.querySelector('[data-assistant-stop]')"), true)
    await click(window, '[data-ai-mode]')
    await click(window, '[data-ai-mode-option="api"]')
    await ready(window, "!!document.querySelector('[data-ai-confirm-mode-dialog]')")
    await capture('ai-mode-switch-confirm.png')
    await click(window, '[data-ai-confirm-mode]')
    await ready(
      window,
      `!!document.querySelector('[data-ai-api] [data-ai-current-mode]') &&
      !!document.querySelector('[data-assistant-message=assistant][data-message-state=stopped]')`
    )
  } finally {
    fake.chat.delayMs = previousDelay
  }
  await click(window, '[data-assistant-close]')
  await ready(window, "!document.querySelector('[data-assistant-panel]')")

  // Every API mode goes through the real bridge, with no live provider calls.
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    const key =
      provider === 'gemini'
        ? 'AIzaDesktopTest0123456789abcdefgh'
        : provider === 'anthropic'
          ? 'sk-ant-test-01234567890123456789'
          : 'sk-test-01234567890123456789'
    await js(`window.ai.saveKey('${provider}', '${key}')`)
    await js(`window.ai.useProvider('${provider}')`)
    await js("window.ai.setMode('api')")
    await click(window, '#assistant-trigger')
    const logo = { openai: 'openai', anthropic: 'claude-color', gemini: 'gemini-color' }[provider]
    await expectModelLogo(logo)
    if (provider !== 'openai') {
      for (const [destination, asset] of [
        ['openai', 'openai'],
        [provider, logo]
      ]) {
        await click(window, '[data-assistant-api-provider]')
        const option = `[data-assistant-api-provider-option="${destination}"]:not([data-disabled])`
        await ready(window, `!!document.querySelector('${option}')`)
        await click(window, option)
        await expectModelLogo(asset)
      }
    }
    await click(window, '[data-assistant-new]')
    await type('[data-assistant-input]', '生成例句：食べる')
    await ready(window, "!!document.querySelector('[data-assistant-send]:not(:disabled)')")
    await click(window, '[data-assistant-send]')
    await ready(window, "document.querySelectorAll('[data-example-id]').length === 3")
    await capture(`assistant-${provider}.png`)
    await close()
  }
  // The Gemini transcript stays local until a user approves the next recipient.
  await js("window.ai.setMode('chatgpt')")
  await click(window, '#assistant-trigger')
  await ready(window, `!!document.querySelector('[data-assistant-account-current="1"]')`)
  const transferQuestion = 'Audit transfer: reuse Gemini conversation'
  await type('[data-assistant-input]', transferQuestion)
  await ready(window, "!!document.querySelector('[data-assistant-send]:not(:disabled)')")
  const beforeTransfer = fake.requests.length
  await click(window, '[data-assistant-send]')
  await ready(window, "!!document.querySelector('[data-assistant-history-transfer]')")
  assert.equal(fake.requests.length, beforeTransfer)
  await capture('assistant-history-transfer.png')
  await click(window, '[data-assistant-history-transfer-cancel]')
  await ready(window, "!document.querySelector('[data-assistant-history-transfer]')")
  assert.equal(await js("document.querySelector('[data-assistant-input]').value"), transferQuestion)
  assert.equal(fake.requests.length, beforeTransfer)
  await click(window, '[data-assistant-send]')
  await ready(window, "!!document.querySelector('[data-assistant-history-transfer-continue]')")
  await click(window, '[data-assistant-history-transfer-continue]')
  await ready(
    window,
    `[...document.querySelectorAll('[data-assistant-message=user]')].at(-1)?.textContent.includes(${JSON.stringify(transferQuestion)})`
  )
  await latestDone()
  assert.match(fake.requests.at(-1)!.body, /Audit transfer: reuse Gemini conversation/)
  assert.match(fake.requests.at(-1)!.body, /生成例句/)

  await click(window, '[data-assistant-account]')
  await click(window, '[data-assistant-account-option="2"]')
  await ready(window, `!!document.querySelector('[data-assistant-account-current="2"]')`)
  await type('[data-assistant-input]', 'Audit transfer: new conversation')
  await ready(window, "!!document.querySelector('[data-assistant-send]:not(:disabled)')")
  await click(window, '[data-assistant-send]')
  await ready(window, "!!document.querySelector('[data-assistant-history-transfer-new]')")
  await js(`
    document.querySelector('[data-assistant-history-transfer-continue]').click()
    document.querySelector('[data-assistant-history-transfer-new]').click()
  `)
  await ready(
    window,
    `[...document.querySelectorAll('[data-assistant-message=user]')].at(-1)?.textContent.includes('Audit transfer: new conversation')`
  )
  await latestDone()
  assert.match(fake.requests.at(-1)!.body, /Audit transfer: new conversation/)
  assert.doesNotMatch(fake.requests.at(-1)!.body, /reuse Gemini conversation/)
  await close()
  await js('window.ai.status().then(s => window.ai.selectChatgpt(s.chatgpt.registrations[0].id))')
  await js("window.ai.setMode('api')")

  // A malformed result is shown once, never automatically sent again.
  fake.chat.mode = 'malformed'
  await click(window, '#assistant-trigger')
  await click(window, '[data-assistant-new]')
  await type('[data-assistant-input]', '生成例句：食べる')
  const beforeBad = fake.requests.length
  await click(window, '[data-assistant-send]')
  await latestDone()
  assert.equal(fake.requests.length, beforeBad + 1)
  assert.match(
    await js("document.querySelector('[data-assistant-messages]').textContent"),
    /没能拆成单句/
  )
  await capture('assistant-malformed.png')
  // Spec A9 (0133): an API key's quota opens AI settings (never the ChatGPT
  // usage page); a 403 is Forbidden, not the ChatGPT plan text. The latest
  // failed reply offers Retry (A13).
  for (const [mode, text] of [
    ['quota', '已达到用量额度。请查看套餐或账单上限，或换一种连接方式。'],
    ['forbidden', '服务拒绝了这个账户、密钥或模型的访问。请检查 AI 设置。']
  ] as const) {
    fake.chat.mode = mode
    await type('[data-assistant-input]', `错误 ${mode}`)
    await click(window, '[data-assistant-send]')
    await ready(
      window,
      "Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState === 'error'"
    )
    assert.deepEqual(
      await js(
        "(() => { const reply = Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1); return [reply.querySelector('[role=alert] p')?.textContent, !!reply.querySelector('[data-assistant-error-settings]'), !!reply.querySelector('[data-assistant-manage-plan-usage]'), reply.querySelector('[data-assistant-regenerate]')?.dataset.assistantRegenerate] })()"
      ),
      [text, true, false, 'retry']
    )
    await capture(`assistant-error-${mode}.png`)
  }
  fake.chat.mode = 'normal'
  await close()
  // With another enabled service, the assistant offers its picker instead of
  // the disconnected state. Clear all fixture keys for the no-service case.
  for (const provider of ['openai', 'anthropic', 'gemini'])
    assert.deepEqual(await js(`window.ai.clearKey('${provider}')`), { ok: true })
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-disconnected]')")
  await capture('assistant-disconnected.png')
  await close()
  // A new renderer has no transcript, while the local disclosure acknowledgement remains.
  window.webContents.reload()
  await ready(window, "!!document.querySelector('#assistant-trigger')")
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-disconnected]')")
  assert.equal(await js("document.querySelectorAll('[data-assistant-message]').length"), 0)
  assert.equal(await js("!!document.querySelector('[data-assistant-disclosure]')"), false)
  await close()
}
