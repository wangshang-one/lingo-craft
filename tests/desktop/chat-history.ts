import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { verifyDeletion } from './delete-confirmation'
import { click, ready } from './ui'

// 0110: saved assistant conversations, with the fake ChatGPT account. Runs after
// the assistant and web search checks, so their conversations are already saved.
export async function verifyChatHistory(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>
): Promise<Record<string, unknown>> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const result: Record<string, unknown> = {}
  const closePanel = async () => {
    await js(
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
    )
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
  }

  await js("window.ai.setMode('chatgpt')")
  const before = await js('window.chats.list()')
  assert.ok(before.ok && before.chats.length >= 2, 'earlier turns were saved')
  result.saved = before.chats.length
  // Nothing in the saved file but the conversations themselves.
  const sample = await js(`window.chats.open(${JSON.stringify(before.chats[0].id)})`)
  assert.ok(sample.ok)
  assert.doesNotMatch(JSON.stringify(sample.chat), /desk-access|sk-test|AIza/, 'no credentials')

  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-history-toggle]')")
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, "document.querySelectorAll('[data-assistant-history-item]').length >= 2")
  await capture('assistant-history.png')

  // Reopen the searched conversation and continue it.
  const searched = before.chats.find((chat: { title: string }) =>
    chat.title.startsWith('给食べる找真实新闻里的例句')
  )
  assert.ok(searched, 'the web search conversation is listed')
  await click(
    window,
    `[data-assistant-history-item="${searched.id}"] [data-assistant-history-open]`
  )
  await ready(window, "!document.querySelector('[data-assistant-history]')")
  await ready(window, "!!document.querySelector('[data-assistant-citation]')")
  await click(
    window,
    '[data-assistant-message=assistant]:last-of-type [data-assistant-source-toggle]'
  )
  await ready(window, "!!document.querySelector('[data-assistant-web-sources]')")
  result.restoredMessages = await js("document.querySelectorAll('[data-assistant-message]').length")
  await js(
    `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'接着上次的话题'); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
  )
  await click(window, '[data-assistant-send]')
  await ready(
    window,
    "['done','error'].includes(Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState)"
  )
  const deadline = Date.now() + 5000
  let after = await js('window.chats.list()')
  while (after.chats[0]?.messages !== searched.messages + 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    after = await js('window.chats.list()')
  }
  assert.equal(after.chats[0].id, searched.id, 'continued conversation moves to the top')
  assert.equal(after.chats[0].messages, searched.messages + 2)

  // Delete one from the list (not the one open, not the 10-day-old one kept for
  // the retention check below).
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, "!!document.querySelector('[data-assistant-history-item]')")
  const count = await js("document.querySelectorAll('[data-assistant-history-item]').length")
  const victim = after.chats.find(
    (chat: { id: string }) => chat.id !== searched.id && chat.id !== 'seeded-old'
  )
  assert.ok(victim)
  await verifyDeletion(
    window,
    `[data-assistant-history-item="${victim.id}"] [data-assistant-history-delete]`,
    {
      title: `删除对话《${victim.title}》？`,
      description: '将永久删除本机上的这段对话及其附件，不会同步到其他设备。',
      action: '删除对话'
    },
    'chats:remove',
    '[data-assistant-history]',
    true,
    '[data-chat-deletion-failed]'
  )
  assert.ok(
    !(await js('window.chats.list()')).chats.some((chat: { id: string }) => chat.id === victim.id)
  )
  await ready(
    window,
    `document.querySelectorAll('[data-assistant-history-item]').length === ${count - 1}`
  )
  await verifyDeletion(
    window,
    '[data-assistant-history-clear]',
    {
      title: '清空全部对话？',
      description: `将删除这台电脑上保存的 ${count - 1} 段对话，不能恢复。已存到笔记或例句的内容不受影响。`,
      action: '清空全部'
    },
    'chats:clear',
    '[data-assistant-history]',
    false,
    '[data-chat-deletion-failed]'
  )
  // The page left the open chat at the yes, also when the deletion is refused
  // (one-folder-app.md, 16.2); it is still stored and listed.
  assert.equal(await js("!!document.querySelector('[data-assistant-history-current]')"), false)
  // Another window removed it while this list was still showing it.
  assert.ok((await js(`window.chats.remove(${JSON.stringify(searched.id)})`)).ok)
  await click(
    window,
    `[data-assistant-history-item="${searched.id}"] [data-assistant-history-delete]`
  )
  await ready(window, "!!document.querySelector('[data-delete-confirm]')")
  await click(window, '[data-delete-confirm]')
  await ready(window, "!document.querySelector('[data-delete-confirm]')")
  await ready(
    window,
    `document.querySelectorAll('[data-assistant-history-item]').length === ${count - 2}`
  )
  assert.equal(await js("!!document.querySelector('[data-assistant-history] [role=alert]')"), false)
  await click(window, '[data-assistant-history-back]')
  await ready(window, "!!document.querySelector('[data-assistant-input]')")
  assert.equal(await js("document.querySelectorAll('[data-assistant-message]').length"), 0)
  await closePanel()

  // A11: a conversation saved while two proposed word saves were dispatched and
  // never answered: one for 食べる (in the word list since step 1), one that
  // never reached the library. Reopening looks both up, read only, and stores
  // the receipts. Nothing is written to the library here.
  const status = await js('window.notes.status()')
  assert.ok(status.available)
  assert.equal((await js('window.words.savedSources([1358280])')).length, 1)
  const proposal = { kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }
  const dispatched = (sourceId: number | null) => ({
    state: 'dispatched',
    libraryId: status.libraryId,
    writes: [{ kind: 'word-save', requestId: crypto.randomUUID(), sourceId }]
  })
  const stored = await js(
    `window.chats.save(${JSON.stringify({
      id: 'reconcile-a11',
      items: [
        { role: 'user', content: '把食べる加入生词本', purpose: 'chat', state: 'done' },
        {
          role: 'assistant',
          content: '已提交。',
          purpose: 'chat',
          state: 'done',
          proposals: [proposal, proposal],
          proposalStatuses: ['outcome_unknown', 'outcome_unknown'],
          proposalDispatches: [dispatched(1358280), dispatched(null)]
        }
      ]
    })})`
  )
  assert.equal(stored.ok, true)
  const wordsBefore = await js('window.words.list()')
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-history-toggle]')")
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, `!!document.querySelector('[data-assistant-history-item="reconcile-a11"]')`)
  await click(window, '[data-assistant-history-item="reconcile-a11"] [data-assistant-history-open]')
  await ready(window, "!document.querySelector('[data-assistant-history]')")
  const reconcileDeadline = Date.now() + 5000
  let reopened = await js("window.chats.open('reconcile-a11')")
  while (
    reopened.chat?.items[1]?.proposalStatuses?.[0] !== 'completed' &&
    Date.now() < reconcileDeadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    reopened = await js("window.chats.open('reconcile-a11')")
  }
  result.reconciled = reopened.chat.items[1].proposalStatuses
  assert.deepEqual(result.reconciled, ['completed', 'failed'])
  assert.equal(reopened.chat.items[1].proposalDispatches, undefined, 'records are cleared')
  // The lookups only read: the word list is as it was.
  assert.deepEqual(await js('window.words.list()'), wordsBefore)
  await closePanel()

  // Spec A14 (0133): a full conversation keeps its newest rounds and says so,
  // also after reopening; D11: it opens at the newest message.
  const full = await js(
    `window.chats.save({ id: 'full-a14', items: Array.from({ length: 203 }, (_, n) => [
      { role: 'user', content: '第 ' + n + ' 个问题', purpose: 'chat', state: 'done' },
      { role: 'assistant', content: '第 ' + n + ' 个回答\\n\\n' + '较长的内容。'.repeat(20), purpose: 'chat', state: 'done' }
    ]).flat() })`
  )
  assert.deepEqual(full, { ok: true, removed: 0, omitted: true, dropped: [0, 1, 2, 3, 4, 5] })
  // Every older round holds a write in flight: nothing can be left out, so
  // the conversation is full and nothing is stored (the records stay intact).
  result.fullRecords = await js(
    `window.chats.save({ id: 'full-records', items: Array.from({ length: 201 }, (_, n) => [
      { role: 'user', content: 'q' + n, purpose: 'chat', state: 'done' },
      { role: 'assistant', content: 'a' + n, purpose: 'chat', state: 'done',
        proposals: [{ kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }],
        proposalStatuses: ['outcome_unknown'],
        proposalDispatches: [{ state: 'dispatched', libraryId: 'library-1',
          writes: [{ kind: 'word-save', requestId: 'request-' + String(n).padStart(4, '0'), sourceId: 1358280 }] }] }
    ]).flat() })`
  )
  assert.deepEqual(result.fullRecords, { ok: false, code: 'full' })
  assert.equal(
    (await js('window.chats.list()')).chats.some(
      (chat: { id: string }) => chat.id === 'full-records'
    ),
    false
  )
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-history-toggle]')")
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, `!!document.querySelector('[data-assistant-history-item="full-a14"]')`)
  await click(window, '[data-assistant-history-item="full-a14"] [data-assistant-history-open]')
  await ready(window, "!!document.querySelector('[data-assistant-history-omitted]')")
  result.omitted = await js(
    "document.querySelector('[data-assistant-history-omitted]').textContent"
  )
  assert.equal(result.omitted, '较早的消息已省略。')
  const atNewest = () =>
    ready(
      window,
      "(() => { const list = document.querySelector('[data-assistant-messages]'); return !!list && list.scrollHeight > list.clientHeight && list.scrollHeight - list.scrollTop - list.clientHeight < 2 })()"
    )
  await atNewest()
  assert.equal(
    await js(
      "document.querySelector('[data-assistant-message=user]').textContent.includes('第 3 个问题')"
    ),
    true
  )
  // Scrolled up, then to the history list and back: the newest message again.
  await js("document.querySelector('[data-assistant-messages]').scrollTop = 0")
  await js("document.querySelector('[data-assistant-messages]').dispatchEvent(new Event('scroll'))")
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, "!!document.querySelector('[data-assistant-history]')")
  await click(window, '[data-assistant-history-back]')
  await ready(window, "!document.querySelector('[data-assistant-history]')")
  await atNewest()
  await capture('assistant-history-omitted.png')
  await click(window, '[data-assistant-new]')
  await closePanel()

  // Spec B1 (0133): kept until the user chooses a period.
  assert.deepEqual(await js('window.chats.settings()'), { ok: true, retention: null })

  // Settings → AI services: retention and clearing.
  await click(window, '[data-settings-ai]')
  await click(window, '[data-chat-manage-history]')
  await ready(window, "!!document.querySelector('[data-chat-retention]')")
  // A shorter period that would delete the 10-day-old conversation asks first.
  await click(window, '[data-chat-retention]')
  await ready(window, `!!document.querySelector('[data-chat-retention-option="7"]')`)
  await click(window, `[data-chat-retention-option="7"]`)
  await ready(window, "!!document.querySelector('[data-chat-retention-confirm]')")
  result.confirm = await js("document.querySelector('[data-chat-retention-confirm]').innerText")
  assert.match(String(result.confirm), /1 段对话/)
  assert.ok(
    (await js('window.chats.list()')).chats.some(
      (chat: { id: string }) => chat.id === 'seeded-old'
    ),
    'nothing deleted before confirming'
  )
  await click(window, '[data-chat-retention-confirm-apply]')
  await ready(
    window,
    "(document.querySelector('[data-chat-history-note]')?.textContent ?? '').includes('删除了 1 段')"
  )
  assert.ok(
    !(await js('window.chats.list()')).chats.some(
      (chat: { id: string }) => chat.id === 'seeded-old'
    )
  )
  // The dialog is gone and the page takes clicks again (nothing left blocking it).
  await ready(window, "!document.querySelector('[data-chat-retention-confirm]')")
  await new Promise((resolve) => setTimeout(resolve, 300))
  result.bodyPointer = await js('getComputedStyle(document.body).pointerEvents')
  assert.notEqual(result.bodyPointer, 'none', 'the page must take clicks after the dialog')
  await click(window, '[data-chat-retention]')
  await ready(window, `!!document.querySelector('[data-chat-retention-option="forever"]')`)
  await click(window, `[data-chat-retention-option="forever"]`)
  // Wait for the setting itself (a note from the step before is still shown).
  await ready(window, 'window.chats.settings().then((r) => r.ok && r.retention === null)')
  assert.match(
    String(await js("document.querySelector('[data-chat-history-note]').textContent")),
    /已更改保留时间/
  )
  await js(
    "document.querySelector('[data-chat-history-settings]').scrollIntoView({ block: 'center' })"
  )
  await capture('chat-history-settings.png')
  await window.webContents.insertCSS(
    '*,*::before,*::after { transition-duration:0s!important;animation-duration:0s!important }'
  )
  await js("document.documentElement.classList.add('dark')")
  await capture('chat-history-settings-dark.png')
  await js("document.documentElement.classList.remove('dark')")
  await click(window, '[data-chat-history-clear]')
  await ready(window, "!!document.querySelector('[data-chat-history-clear-confirm]')")
  await ready(window, "!document.querySelector('[data-chat-history-clear-confirm]')?.disabled")
  await click(window, '[data-chat-history-clear-confirm]')
  await ready(
    window,
    "(document.querySelector('[data-chat-history-note]')?.textContent ?? '').includes('清空')"
  )
  const cleared = await js('window.chats.list()')
  assert.deepEqual(cleared, { ok: true, chats: [] })
  // The conversation that was open is cleared too: asking again starts a new
  // one, and nothing said before the clear comes back.
  await ready(
    window,
    "(() => { const el = document.querySelector('#assistant-trigger'); if (!el) return false; const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })()"
  )
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-input]')")
  assert.equal(await js("document.querySelectorAll('[data-assistant-message]').length"), 0)
  await js(
    `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'清空之后的新问题'); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
  )
  // Clearing saved history again must preserve this unsaved draft.
  await closePanel()
  await click(window, '[data-chat-history-clear]')
  await ready(
    window,
    "document.querySelector('[data-chat-history-clear-confirm]')?.disabled === false"
  )
  await click(window, '[data-chat-history-clear-confirm]')
  await ready(window, "!document.querySelector('[data-chat-history-clear-confirm]')")
  await ready(
    window,
    "(() => { const el = document.querySelector('#assistant-trigger'); if (!el) return false; const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })()"
  )
  await click(window, '#assistant-trigger')
  await ready(
    window,
    "document.querySelector('[data-assistant-input]')?.value === '清空之后的新问题'"
  )
  await click(window, '[data-assistant-send]')
  await ready(
    window,
    "['done','error'].includes(Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState)"
  )
  const until = Date.now() + 5000
  let fresh = await js('window.chats.list()')
  while (!fresh.chats.length && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    fresh = await js('window.chats.list()')
  }
  assert.equal(fresh.chats.length, 1)
  assert.equal(fresh.chats[0].title, '清空之后的新问题')
  assert.equal(fresh.chats[0].messages, 2, 'nothing from before the clear')
  await closePanel()
  // Back to the default for the rest of the run.
  assert.deepEqual(await js('window.chats.setRetention(30, [])'), {
    ok: true,
    removed: 0,
    removedIds: []
  })
  await js("window.ai.setMode('api')")
  return result
}
