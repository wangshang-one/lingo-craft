import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { deletionProbe } from './example-ipc'
import { click, ready } from './ui'

export async function verifyDeletion(
  window: BrowserWindow,
  trigger: string,
  expected: { title: string; description: string; action: string },
  channel: string,
  list: string,
  finish = true,
  /** The window that tells a failure, where the list itself does not tell it. */
  failure?: string
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const dialog = '[role="alertdialog"][data-state="open"]'
  const closed = "!document.querySelector('[role=alertdialog]')"
  const action = dialog + ' [data-delete-confirm]'
  const cancel = dialog + ' [data-delete-cancel]'
  const alert = `document.querySelector('${list} [role=alert]')`
  const button = `document.querySelector(${JSON.stringify(trigger)})`
  const start = deletionProbe.requests.length
  async function ask() {
    await click(window, trigger)
    await ready(window, `document.activeElement.matches('${cancel}')`)
    const content = (slot: string) =>
      js(`document.querySelector('${dialog} [data-slot=alert-dialog-${slot}]').textContent`)
    assert.equal(await content('title'), expected.title)
    assert.ok((await content('description')).includes(expected.description))
    assert.equal(await js(`document.querySelector('${action}').textContent`), expected.action)
  }
  await ask()
  await click(window, cancel)
  await ready(window, closed)
  await ready(window, `document.activeElement === ${button}`)
  await ask()
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await ready(window, closed)
  await ready(window, `document.activeElement === ${button}`)
  assert.equal(deletionProbe.requests.length, start)
  for (const fault of ['refuse', 'reject'] as const) {
    deletionProbe.fault = fault
    await ask()
    let release!: () => void
    deletionProbe.pending = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      await click(window, action)
      await ready(window, closed)
      await ready(window, `${button}.disabled && !${alert}`)
      await ready(window, `document.querySelector('${list}').contains(document.activeElement)`)
    } finally {
      release()
      deletionProbe.pending = null
    }
    if (failure) {
      await ready(window, `!!document.querySelector('${failure}')?.textContent`)
      assert.equal(await js(`!!${alert}`), false, 'it is told once')
      await click(window, `${failure} button`)
      await ready(window, closed)
      await ready(window, `!!${button} && !${button}.disabled`)
      continue
    }
    await ready(window, `!!${alert}?.textContent && !!${button} && !${button}.disabled`)
    assert.ok(await js(`${alert}.previousElementSibling === document.activeElement`))
  }
  deletionProbe.fault = 'none'
  if (!finish) {
    assert.deepEqual(deletionProbe.requests.slice(start), [channel, channel])
    return
  }
  await ask()
  await js(
    `(() => {const button=document.querySelector('${action}'); button.click(); button.click()})()`
  )
  await ready(window, closed)
  await ready(window, `!${alert} && !${button}`)
  await ready(window, `document.querySelector('${list}').contains(document.activeElement)`)
  assert.deepEqual(deletionProbe.requests.slice(start), [channel, channel, channel])
}
