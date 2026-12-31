import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { verifyDeletion } from './delete-confirmation'
import { click, ready } from './ui'
import type { installExampleIpcProbe } from './example-ipc'

export async function verifyExampleCards(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  probe: ReturnType<typeof installExampleIpcProbe>['control']
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const close = async () => {
    await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))")
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
  }
  const type = async (selector: string, value: string) =>
    js(
      `(() => { const el=document.querySelector(${JSON.stringify(selector)}); const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
    )
  const openCard = async () => {
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-save-examples]')).at(-1).click()"
    )
    await ready(
      window,
      "!!document.querySelector('[data-example-card][data-example-phase=pending] [data-example-confirm]:not(:disabled)')"
    )
  }
  const wordId = (await js('window.words.list()')).words.find(
    (word: { headword: string }) => word.headword === '食べる'
  ).entryId
  assert.equal((await js(`window.words.detail('${wordId}')`)).word.examples.length, 0)
  await openCard()
  assert.equal(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-regenerate]')).every(button => button.disabled)"
    ),
    true,
    'pending confirmation drafts cannot be orphaned by regenerating their answer'
  )
  for (const index of [0, 1, 2]) await click(window, `[data-example-item-selected="${index}"]`)
  assert.equal(
    await js("document.querySelector('[data-example-confirm]').disabled"),
    true,
    'an empty selection cannot save'
  )
  for (const index of [0, 1, 2]) await click(window, `[data-example-item-selected="${index}"]`)
  assert.equal(
    (await js(`window.words.detail('${wordId}')`)).word.examples.length,
    0,
    'opening a card must not write'
  )
  await type('[data-example-item-ja="1"]', '一緒にお昼を食べませんか。')
  await click(window, '[data-example-item-selected="2"]')
  await click(window, '[data-example-item-keep-reading="0"]')
  await click(window, '[data-example-item-keep-zh="1"]')
  await close()
  assert.equal(await js("document.querySelector('[data-example-pending-count]').textContent"), '1')
  await click(window, '#assistant-trigger')
  assert.equal(
    await js('document.querySelector(\'[data-example-item-ja="1"]\').value'),
    '一緒にお昼を食べませんか。'
  )
  assert.equal(
    await js(
      "document.querySelector('[data-example-item-selected=\"2\"]').getAttribute('aria-checked')"
    ),
    'false'
  )

  for (const locale of ['zh-CN', 'en', 'ja']) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option="${locale}"]`)
    for (const theme of ['light', 'dark']) {
      await click(window, '[data-settings-theme]')
      await click(window, `[data-theme-option="${theme}"]`)
      await js("document.querySelector('[data-example-card]').scrollIntoView({block:'start'})")
      await capture(`example-card-${locale}-${theme}.png`)
    }
  }
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')

  // Lose a committed reply, retain the draft, then retry the exact request.
  probe.delayMs = 700
  probe.loseNextReply = true
  await click(window, '[data-example-confirm]')
  await ready(
    window,
    "document.querySelector('[data-example-card]')?.dataset.examplePhase === 'saving'"
  )
  assert.equal(await js("document.querySelector('[data-example-confirm]').disabled"), true)
  await capture('example-card-saving.png')
  await ready(
    window,
    "document.querySelector('[data-example-card]')?.dataset.examplePhase === 'failed'"
  )
  await capture('example-card-failed.png')
  const afterFailure = await js(`window.words.detail('${wordId}')`)
  assert.equal(afterFailure.word.examples.length, 2)
  await close()
  await click(window, '#assistant-trigger')
  await click(window, '[data-example-confirm]')
  await ready(
    window,
    "document.querySelector('[data-example-card]')?.dataset.examplePhase === 'saved'"
  )
  assert.equal(probe.requests[probe.requests.length - 1], probe.requests[probe.requests.length - 2])
  const detail = await js(`window.words.detail('${wordId}')`)
  assert.equal(detail.word.examples.length, 2)
  assert.equal(
    detail.word.examples.find((item: { ja: string }) => item.ja.startsWith('毎朝')).reading,
    null
  )
  const edited = detail.word.examples.find((item: { edited: boolean }) => item.edited)
  assert.equal(edited.ja, '一緒にお昼を食べませんか。')
  assert.equal(edited.zh, null)
  await capture('example-card-saved.png')
  probe.delayMs = 0
  await click(window, '[data-example-view]')
  await ready(window, "document.querySelectorAll('[data-word-example]').length === 2")
  // 0116: the right panel is closed only by hand; it stays beside the word.
  assert.equal(
    await window.webContents.executeJavaScript("!!document.querySelector('#assistant-panel')"),
    true
  )
  await click(window, '[data-assistant-close]')
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await capture('word-examples.png')
  await click(window, '[data-word-examples] [data-speak-button]')
  await ready(window, "!!document.querySelector('[data-word-examples] [data-speak-source]')")
  const example = detail.word.examples.find((item: { edited: boolean }) => !item.edited)
  const removed = example.id
  await verifyDeletion(
    window,
    `[data-word-example-delete="${removed}"]`,
    {
      title: `删除例句「${example.ja}」？`,
      description: '删除后无法恢复，同步时其他设备上的这条例句也会被删除。',
      action: '删除例句'
    },
    'words:delete-example',
    '[data-word-examples]'
  )
  await ready(window, "document.querySelectorAll('[data-word-example]').length === 1")
  assert.equal(
    (await js(`window.words.detail('${wordId}')`)).word.examples.some(
      (item: { id: string }) => item.id === removed
    ),
    false
  )

  // A new card detects exact existing Japanese and may be discarded without writes.
  await click(window, '#assistant-trigger')
  await openCard()
  const pending = await js(
    "Array.from(document.querySelectorAll('[data-example-card]')).at(-1).dataset.exampleCard"
  )
  const selector = `[data-example-card="${pending}"]`
  await type(`${selector} [data-example-item-ja="1"]`, edited.ja)
  await ready(window, `!!document.querySelector('${selector} [data-example-existing]')`)
  assert.equal(
    await js(
      `document.querySelector('${selector} [data-example-item-selected="1"]').getAttribute('aria-checked')`
    ),
    'false'
  )
  await click(window, `${selector} [data-example-discard]`)
  await ready(window, `document.querySelector('${selector}')?.dataset.examplePhase === 'discarded'`)
  assert.equal((await js(`window.words.detail('${wordId}')`)).word.examples.length, 1)

  // Retarget to an unsaved JMdict word; no entry is created until confirmation.
  await openCard()
  const next = await js(
    "Array.from(document.querySelectorAll('[data-example-card]')).at(-1).dataset.exampleCard"
  )
  const cardSelector = `[data-example-card="${next}"]`
  await click(window, `${cardSelector} [data-example-target-picker]`)
  await type('[data-example-target-search]', 'テレビ')
  await ready(window, "!!document.querySelector('[data-example-target-dictionary]')")
  await click(window, '[data-example-target-dictionary]')
  await ready(
    window,
    `!!document.querySelector('${cardSelector} [data-example-add-word]') && !document.querySelector('${cardSelector} [data-example-confirm]').disabled`
  )
  assert.equal(
    (await js('window.words.list()')).words.some(
      (word: { headword: string }) => word.headword === 'テレビ'
    ),
    false
  )
  await capture('example-card-change-target.png')
  await click(window, `${cardSelector} [data-example-confirm]`)
  await ready(window, `document.querySelector('${cardSelector}')?.dataset.examplePhase === 'saved'`)
  assert.equal(
    (await js('window.words.list()')).words.some(
      (word: { headword: string }) => word.headword === 'テレビ'
    ),
    true
  )
  // Without an attached application word, a target must be chosen explicitly.
  const savesBefore = probe.requests.length
  await click(window, '[data-assistant-new]')
  await type('[data-assistant-input]', '生成例句：食べる')
  await click(window, '[data-assistant-send]')
  await ready(window, "document.querySelectorAll('[data-example-id]').length === 3")
  await click(window, '[data-assistant-save-examples]')
  await ready(window, "!!document.querySelector('[data-example-card]')")
  assert.equal(await js("document.querySelector('[data-example-confirm]').disabled"), true)
  await capture('example-card-requires-target.png')
  await click(window, '[data-example-target-picker]')
  await type('[data-example-target-search]', '食べる')
  await ready(window, "!!document.querySelector('[data-example-target-word]')")
  await click(window, '[data-example-target-word]')
  await ready(window, "!document.querySelector('[data-example-confirm]').disabled")
  await click(window, '[data-example-discard]')
  assert.equal(probe.requests.length, savesBefore, 'target selection and discard must not save')
}
