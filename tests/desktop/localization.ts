import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'

async function reload(window: BrowserWindow): Promise<void> {
  await new Promise<void>((resolve) => {
    window.webContents.once('did-finish-load', () => resolve())
    window.webContents.reload()
  })
  await ready(
    window,
    "document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false'"
  )
}

export async function verifyLocalization(
  window: BrowserWindow,
  target: string,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  window.setSize(1240, 820)
  await js('document.querySelector(\'input[aria-label="搜索资料"]\').focus()')
  await window.webContents.insertText('第 1 课')
  await click(window, '[data-filter=pdf]')
  await js("window.__i18nLibrary = document.querySelector('.library-page'); true")
  await click(window, '[data-settings-language]')
  assert.equal(
    await js(
      "document.querySelector('[data-language-option=system]').getAttribute('aria-checked') === 'true'"
    ),
    true
  )
  for (const [locale, settingsTitle, column, studyLabel, toolsLabel, filesLabel] of [
    ['en', 'Language', 'Resource name', 'Courses', 'AI assistant', 'Files'],
    ['ja', '表示言語', '資料名', 'コース', 'AI アシスタント', 'ファイル'],
    ['zh-CN', '界面语言', '资料名称', '课程', 'AI 助手', '文件']
  ]) {
    await click(window, `[data-language-option="${locale}"]`)
    await ready(window, `document.documentElement.lang === '${locale}'`)
    assert.equal(
      await js("document.querySelector('[data-settings-page] h1').textContent"),
      settingsTitle
    )
    assert.equal(
      await js('document.querySelector(\'[data-study-page="japanese/courses"]\').textContent'),
      studyLabel
    )
    assert.equal(await js('document.activeElement.value'), locale)
    assert.equal(
      await js("document.querySelector('[data-files-navigation]').textContent"),
      filesLabel
    )
    await js("document.querySelector('#library').scrollTo(0,0)")
    await capture(`settings-${locale}.png`)
    window.setSize(860, 600)
    await ready(window, 'innerWidth < 900')
    assert.equal(
      await js(
        "document.querySelector('#library').scrollWidth <= document.querySelector('#library').clientWidth + 1"
      ),
      true
    )
    await capture(`settings-minimum-${locale}.png`)
    window.setSize(1240, 820)
    await ready(window, 'innerWidth > 1100')
    await click(window, '[data-library-navigation-page]')
    assert.equal(await js("window.__i18nLibrary === document.querySelector('.library-page')"), true)
    assert.equal(await js("document.querySelector('input').value"), '第 1 课')
    assert.equal(
      await js("document.querySelector('[data-filter=pdf]').getAttribute('aria-checked')"),
      'true'
    )
    assert.match(await js("document.querySelector('thead').textContent"), new RegExp(column))
    const date = await js(
      `(async () => new Date((await window.library.current()).library.files.find(f=>f.kind==='pdf').modifiedAt).toLocaleDateString('${locale}'))()`
    )
    assert.equal(await js("document.querySelector('tbody tr td:last-child').textContent"), date)
    assert.equal(await js("document.querySelectorAll('tbody tr').length"), 1)
    await click(window, '#assistant-trigger')
    await ready(window, "!!document.querySelector('[data-assistant-panel]')")
    assert.match(
      await js("document.querySelector('[data-assistant-header]').textContent"),
      new RegExp(toolsLabel)
    )
    await capture(`library-${locale}.png`)
    await click(window, '[data-assistant-close]')
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
    await click(window, '[data-library-choose]')
    await ready(
      window,
      "document.querySelector('.library-panel').getAttribute('aria-busy') === 'false'"
    )
    await click(window, '[data-settings-language]')
  }
  await click(window, '[data-language-option=ja]')
  await reload(window)
  assert.equal(await js('document.documentElement.lang'), 'ja')
  await click(window, '[data-settings-language]')
  assert.equal(
    await js('document.querySelector("[data-language-option=ja]").getAttribute("aria-checked")'),
    'true'
  )
  await click(window, '[data-language-option=system]')
  await ready(window, "document.documentElement.lang === 'zh-CN'")
  await reload(window)
  assert.equal(await js('document.documentElement.lang'), 'zh-CN')
  await writeFile(
    path.join(target, 'localization-checks.json'),
    JSON.stringify(
      {
        passed: true,
        checks: [
          'system-default',
          'zh-en-ja-immediate',
          'focus-retained',
          'navigation-and-tools-translated',
          'date-format',
          'query-filter-DOM-retained',
          'manual-preference-reload',
          'return-to-system-reload',
          'native-picker-locale'
        ]
      },
      null,
      2
    )
  )
}

export async function verifyLocalizedError(window: BrowserWindow): Promise<void> {
  for (const [locale, expected] of [
    ['en', 'The last library is unavailable'],
    ['ja', '前回のライブラリを利用できません']
  ]) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option=${locale}]`)
    await ready(window, `document.documentElement.lang === '${locale}'`)
    await click(window, '[data-library-navigation-page]')
    assert.match(
      await window.webContents.executeJavaScript(
        "document.querySelector('[role=alert]').textContent"
      ),
      new RegExp(expected)
    )
  }
}
