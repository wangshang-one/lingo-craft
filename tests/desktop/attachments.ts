import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'
import type { createFakeOpenAi } from './fake-openai'

// 0117: files for the assistant, through the real page: the "+" menu's file
// dialog (a test stand-in), a pasted screenshot, a dropped PDF, what each
// request carries, and a conversation reopened from history. Fake service only.
export async function verifyAttachments(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  fake: ReturnType<typeof createFakeOpenAi>,
  files: { png: string; pdf: string; text: string },
  picker: { next: string[] }
): Promise<Record<string, unknown>> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const result: Record<string, unknown> = {}
  const draftAttachments = '[data-assistant-draft-attachments]'
  const waitDrafts = (count: number) =>
    ready(window, `!!document.querySelector('[data-assistant-draft-attachments="${count}"]')`)
  const openDrafts = () => click(window, draftAttachments)
  const closeDrafts = async () => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await ready(window, "!document.querySelector('[data-assistant-files]')")
  }
  const chips = (scope: string) =>
    js(`document.querySelectorAll(${JSON.stringify(`${scope} [data-assistant-file]`)}).length`)
  const lastDone = () =>
    ready(
      window,
      "['done','error'].includes(Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState)"
    )
  const typeQuestion = (question: string) =>
    js(
      `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(question)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
    )
  const ask = async (question: string) => {
    await typeQuestion(question)
    const before = fake.requests.length
    await click(window, '[data-assistant-send]')
    await lastDone()
    assert.ok(fake.requests.length > before, 'a request was sent')
  }
  // The parts of every question in the last request: ['text', 'image', 'file'].
  const sentParts = (): string[][] => {
    const body = JSON.parse(fake.requests.at(-1)!.body) as {
      input: { role: string; content: unknown }[]
    }
    return body.input
      .filter((item) => item.role === 'user')
      .map((item) =>
        Array.isArray(item.content)
          ? item.content.map((part: { type: string }) => part.type.replace('input_', ''))
          : ['text']
      )
  }

  await js("window.ai.setMode('chatgpt')")
  if (!(await js("!!document.querySelector('[data-assistant-panel]')")))
    await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-plus]')")
  await click(window, '[data-assistant-new]')

  // 1. "+" → Upload files: an image and a PDF are attached; a text file is refused.
  picker.next = [files.png, files.pdf, files.text]
  await click(window, '[data-assistant-plus]')
  await ready(window, "!!document.querySelector('[data-assistant-attach]')")
  // No explanation in the menu or on hover (the user asked for neither).
  const item = await js(
    "(() => { const r = document.querySelector('[data-assistant-attach]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()"
  )
  window.webContents.sendInputEvent({ type: 'mouseMove', ...item })
  await new Promise((resolve) => setTimeout(resolve, 2300))
  assert.equal(await js("!!document.querySelector('[data-slot=tooltip-content]')"), false)
  await click(window, '[data-assistant-attach]')
  await waitDrafts(2)
  assert.equal(await chips('[data-assistant-files]'), 0)
  assert.equal(
    await js("document.querySelector('[data-assistant-draft-attachments]').textContent.trim()"),
    ''
  )
  await openDrafts()
  await ready(
    window,
    "document.querySelectorAll('[data-assistant-files] [data-assistant-file]').length === 2"
  )
  result.refused = await js("document.querySelector('[data-assistant-notice]')?.textContent ?? ''")
  assert.match(String(result.refused), /notes\.txt.*只支持/)
  await capture('assistant-files-pending.png')
  await closeDrafts()

  // 2. Sent with the question: the image and the PDF in the service's own form.
  await ask('这两份文件讲什么')
  assert.deepEqual(sentParts(), [['text', 'image', 'file']])
  assert.equal(await chips('[data-assistant-sent-files]'), 2)
  assert.equal(
    await js(`!!document.querySelector('${draftAttachments}')`),
    false,
    'the input box is empty again'
  )
  // A follow-up sends the earlier files again (the service keeps nothing).
  await ask('第二页说了什么')
  assert.deepEqual(sentParts(), [['text', 'image', 'file'], ['text']])
  await capture('assistant-files-sent.png')

  // 3. A pasted screenshot and a dropped PDF; one removed again before sending.
  await js(`(async () => {
    const bytes = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4])
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'clip.png', { type: 'image/png' }))
    document.querySelector('[data-assistant-input]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })()`)
  await waitDrafts(1)
  await js(`(async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 dropped')
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'dropped.pdf', { type: 'application/pdf' }))
    const box = document.querySelector('[data-assistant-composer]')
    box.dispatchEvent(new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true }))
    box.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  })()`)
  await waitDrafts(2)
  await openDrafts()
  await ready(
    window,
    "document.querySelectorAll('[data-assistant-files] [data-assistant-file]').length === 2"
  )
  assert.equal(await js("!!document.querySelector('[data-assistant-drop]')"), false)
  const pasted = await js(
    "document.querySelector('[data-assistant-files] [data-assistant-file]').dataset.assistantFile"
  )
  await click(window, `[data-assistant-file-remove="${pasted}"]`)
  await ready(
    window,
    "document.querySelectorAll('[data-assistant-files] [data-assistant-file]').length === 1"
  )
  assert.ok(await js("document.activeElement.matches('[data-assistant-file-remove]')"))
  assert.match(await js("document.activeElement.getAttribute('aria-label')"), /dropped\.pdf/)
  await closeDrafts()
  // Files alone may be sent; the question asks to look at them.
  await click(window, '[data-assistant-send]')
  await lastDone()
  assert.match(
    await js(
      "Array.from(document.querySelectorAll('[data-assistant-message=user]')).at(-1).textContent"
    ),
    /请看附件/
  )
  assert.deepEqual(sentParts(), [['text', 'image', 'file'], ['text'], ['text', 'file']])

  // 4. Reopened from history: the files come back and are sent again.
  await click(window, '[data-assistant-new]')
  await click(window, '[data-assistant-history-toggle]')
  await ready(window, "!!document.querySelector('[data-assistant-history-open]')")
  await click(window, '[data-assistant-history-open]')
  await ready(
    window,
    "document.querySelectorAll('[data-assistant-sent-files] [data-assistant-file]').length === 3"
  )
  assert.equal(
    await js("document.querySelectorAll('[data-assistant-file][data-missing]').length"),
    0
  )
  await ask('再总结一下')
  assert.deepEqual(sentParts(), [['text', 'image', 'file'], ['text'], ['text', 'file'], ['text']])
  result.reopened = sentParts()
  await capture('assistant-files-reopened.png')
  await click(window, '[data-assistant-account]')
  await click(window, '[data-assistant-account-option="2"]')
  await ready(window, `!!document.querySelector('[data-assistant-account-current="2"]')`)
  const newQuestion = 'Attachment boundary check'
  await typeQuestion(newQuestion)
  await ready(window, "!!document.querySelector('[data-assistant-send]:not(:disabled)')")
  const beforeTransfer = fake.requests.length
  await click(window, '[data-assistant-send]')
  // Clicked only once the dialog is in place: the button is what a click at its
  // centre reaches (a click while it still moves lands on the overlay).
  await ready(
    window,
    "(() => { const b = document.querySelector('[data-assistant-history-transfer-new]'); if (!b) return false; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-assistant-history-transfer-new]') === b })()"
  )
  assert.equal(fake.requests.length, beforeTransfer, 'the reopened conversation stays local')
  await click(window, '[data-assistant-history-transfer-new]')
  await ready(
    window,
    `[...document.querySelectorAll('[data-assistant-message=user]')].at(-1)?.textContent.includes(${JSON.stringify(newQuestion)})`
  )
  await lastDone()
  assert.deepEqual(sentParts(), [['text']], 'a new chat leaves the old attachments behind')
  await click(window, '[data-assistant-account]')
  await click(window, '[data-assistant-account-option="1"]')
  await ready(window, `!!document.querySelector('[data-assistant-account-current="1"]')`)
  await click(window, '[data-assistant-new]')
  // Leave the page as it was found: the assistant closed.
  await click(window, '[data-assistant-close]')
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  return result
}
