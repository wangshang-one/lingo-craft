import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import type { BrowserWindow } from 'electron'
import { messages } from '../../src/renderer/src/i18n/messages'
import { click, ready } from './ui'

// The desktop selector contract. Marker-only attributes identify the button,
// menu item, status, summary, details toggle or panel named by the property.
// The preview is a dialog; its indexed rows contain their checkboxes. Library rows
// carry their asset ID and state on the same element.
// End rows mark successes and problems, the latter by ImportProblem code.
// Unfinished rows carry the copy ID and whole=true|false; the unrecorded list
// contains library-relative paths.
export const material = {
  menu: '[data-import-menu]',
  files: '[data-import-files]',
  folder: '[data-import-folder]',
  choice: '[data-import-choice]',
  choiceRow: '[data-import-choice-index]',
  all: '[data-import-select-all]',
  total: '[data-import-selection]',
  accept: '[data-import-begin]',
  truncated: '[data-import-truncated]',
  progress: '[data-import-progress]',
  cancel: '[data-import-cancel]',
  end: '[data-import-end]',
  details: '[data-import-details]',
  done: '[data-import-done]',
  problem: '[data-import-problem]',
  close: '[data-import-close-end]',
  row: '[data-library-asset]',
  state: '[data-library-state]',
  sidebar: '[data-file-asset]', // sidebar control's value also names the asset ID
  opens: '[data-open-resource]', // value: asset ID, as in the row
  unfinished: '[data-import-unfinished]',
  whole: '[data-import-whole]', // value: true or false on the unfinished row
  keep: '[data-import-keep]',
  unrecorded: '[data-import-unrecorded]',
  unrecordedList: '[data-import-unrecorded-list]'
} as const

// Selection uses {count}/{size}, progress {done}/{of}, and the summary {count}.
export const materialWords = {
  menu: 'materialImport',
  files: 'materialPickFiles',
  folder: 'materialPickFolder',
  all: 'materialSelectAll',
  total: 'materialSelection',
  accept: 'materialBegin',
  truncated: 'materialTruncated',
  progress: 'materialImportProgress',
  cancel: 'materialCancelImport',
  summary: 'importedNotice',
  details: 'materialImportDetails',
  close: 'materialCloseEnd',
  missing: 'reader_missing_file',
  wrongSize: 'reader_other_content',
  unfinished: 'materialUnfinished',
  whole: 'materialUnfinishedWhole',
  partial: 'materialUnfinishedPartial',
  keep: 'materialKeep',
  unrecorded: 'materialUnrecorded'
} as const

// One key per reason. Reusing the catalogue also verifies that a new reason
// cannot silently fall back to a message in a different language.
export const problems = {
  changed: 'materialProblemChanged',
  unreadable: 'materialProblemUnreadable',
  unsupported: 'materialProblemUnsupported',
  'no-space': 'materialProblemNoSpace',
  'path-too-long': 'materialProblemPathTooLong',
  inside: 'materialProblemInside',
  newer: 'materialProblemNewer',
  refused: 'materialProblemRefused',
  failed: 'materialProblemFailed',
  busy: 'materialProblemBusy',
  no_library: 'materialProblemNoLibrary'
} as const

export type MaterialLocale = 'zh-CN' | 'en' | 'ja'
export function message(
  key: string,
  locale: MaterialLocale,
  values: Record<string, string | number> = {}
): string {
  const catalogue: Partial<Record<string, readonly string[]>> = messages
  const text = catalogue[key]?.[['zh-CN', 'en', 'ja'].indexOf(locale)]
  assert.ok(text, 'catalogue key ' + key + ' for ' + locale)
  return text
    .replace(/\{([^}]+)\}/g, (placeholder, name: string) => String(values[name] ?? placeholder))
    .trim()
}

export const selector = (attribute: string, value: string | number) =>
  '[' + attribute + '=' + JSON.stringify(String(value)) + ']'

export async function keyboard(window: BrowserWindow, target: string, keyCode = 'Return') {
  await ready(window, `!!document.querySelector(${JSON.stringify(target)})`)
  const focused = await window.webContents.executeJavaScript(
    `(() => { const el = document.querySelector(${JSON.stringify(target)}); el.focus(); return document.activeElement === el })()`
  )
  assert.ok(focused, 'keyboard focus on ' + target)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode })
  // Chromium presses a button on the character of Enter, not on its key.
  if (keyCode === 'Return') window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode })
}

// Old smoke fixtures still keep their original files beside the library.
export function originalMaterial(profile: string, relative: string) {
  const { root } = JSON.parse(readFileSync(path.join(profile, 'folder.json'), 'utf8')) as {
    root: string
  }
  return path.join(root, relative)
}

export async function mediaOpener(window: BrowserWindow, name: string) {
  const lookup = `(async () => (await window.library.current()).library?.files.find(f => f.name === ${JSON.stringify(name)})?.assetId)`
  await ready(window, `${lookup}()`)
  const id = await window.webContents.executeJavaScript(`${lookup}()`)
  assert.equal(typeof id, 'string', name)
  const opens = selector('data-open-resource', id)
  await ready(window, `!!document.querySelector(${JSON.stringify(opens)})`)
  return opens
}

export async function chooseImportFiles(window: BrowserWindow) {
  const nav = '[data-library-navigation-page]'
  if (
    !(await window.webContents.executeJavaScript(
      `document.querySelector(${JSON.stringify(nav)})?.getAttribute('aria-current') === 'page'`
    ))
  )
    await click(window, nav)
  await ready(window, `document.querySelector(${JSON.stringify(material.menu)})?.checkVisibility()`)
  await keyboard(window, material.menu)
  await keyboard(window, material.files)
}
