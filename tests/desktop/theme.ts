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

export async function verifyThemes(
  window: BrowserWindow,
  target: string,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  window.webContents.debugger.attach('1.3')
  const system = async (value: 'dark' | 'light'): Promise<void> => {
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }]
    })
    await ready(
      window,
      `window.matchMedia('(prefers-color-scheme: dark)').matches === ${value === 'dark'}`
    )
  }
  const dark = async (expected: boolean): Promise<void> => {
    await ready(
      window,
      `document.documentElement.classList.contains('dark') === ${expected} && document.documentElement.style.colorScheme === '${expected ? 'dark' : 'light'}'`
    )
  }
  try {
    await system('light')
    // Isolated userData only: simulate a fresh preference, preserving the existing key's migration behavior.
    await js("localStorage.removeItem('lingo-craft.theme')")
    await reload(window)
    await dark(false)
    await click(window, '[data-settings-theme]')
    assert.equal(
      await js(
        "document.querySelector('[data-theme-option=system]').getAttribute('aria-checked') === 'true'"
      ),
      true
    )
    await click(window, '[data-library-navigation-page]')
    await js("document.querySelector('input').focus()")
    await window.webContents.insertText('第 1 课')
    await click(window, '[data-filter=pdf]')
    await js("window.__themeLibrary = document.querySelector('.library-page'); true")
    await click(window, '[data-settings-theme]')
    await system('dark')
    await dark(true)
    await capture('theme-system-dark.png')
    await click(window, '[data-theme-option=light]')
    await dark(false)
    await system('light')
    await ready(
      window,
      "document.querySelector('[data-theme-settings-page]').textContent.includes('当前系统：亮色')"
    )
    await system('dark')
    await ready(
      window,
      "document.querySelector('[data-theme-settings-page]').textContent.includes('当前系统：深色')"
    )
    await dark(false) // Explicit light stays light even when the OS becomes dark.
    assert.equal(await js('document.activeElement.value'), 'light')
    await capture('theme-light.png')
    await click(window, '[data-theme-option=dark]')
    await dark(true)
    await system('light')
    await ready(
      window,
      "document.querySelector('[data-theme-settings-page]').textContent.includes('当前系统：亮色')"
    )
    await dark(true) // Explicit dark stays dark even when the OS becomes light.
    await click(window, '[data-library-navigation-page]')
    assert.equal(
      await js("window.__themeLibrary === document.querySelector('.library-page')"),
      true
    )
    assert.equal(await js("document.querySelector('input').value"), '第 1 课')
    assert.equal(
      await js("document.querySelector('[data-filter=pdf]').getAttribute('aria-checked')"),
      'true'
    )
    await reload(window)
    await dark(true)
    await click(window, '[data-settings-theme]')
    assert.equal(
      await js(
        "document.querySelector('[data-theme-option=dark]').getAttribute('aria-checked') === 'true'"
      ),
      true
    )
    await click(window, '[data-theme-option=light]')
    await dark(false)
    assert.equal(
      await js(
        "document.querySelector('[data-theme-option=light]').getAttribute('aria-checked') === 'true'"
      ),
      true
    )
    await click(window, '[data-theme-option=dark]')
    await dark(true)
    assert.equal(
      await js(
        "document.querySelector('[data-theme-option=dark]').getAttribute('aria-checked') === 'true'"
      ),
      true
    )
    await click(window, '[data-theme-option=system]')
    await dark(false)
    await system('dark')
    await dark(true)
    await reload(window)
    await dark(true)
    await click(window, '[data-settings-theme]')
    assert.equal(
      await js(
        "document.querySelector('[data-theme-option=system]').getAttribute('aria-checked') === 'true'"
      ),
      true
    )
    for (const [locale, title, light, darkLabel] of [
      ['en', 'Theme', 'Light', 'Dark'],
      ['ja', 'テーマ', 'ライト', 'ダーク'],
      ['zh-CN', '主题', '亮色', '深色']
    ]) {
      await click(window, '[data-settings-language]')
      await click(window, `[data-language-option="${locale}"]`)
      await ready(window, `document.documentElement.lang === '${locale}'`)
      await click(window, '[data-settings-theme]')
      assert.equal(
        await js("document.querySelector('[data-theme-settings-page] h1').textContent"),
        title
      )
      const labels = await js("document.querySelector('[data-theme-settings-page]').textContent")
      assert.ok(labels.includes(light) && labels.includes(darkLabel))
      window.setSize(860, 600)
      await ready(window, 'innerWidth < 900')
      assert.equal(
        await js(
          "document.querySelector('#library').scrollWidth <= document.querySelector('#library').clientWidth + 1"
        ),
        true
      )
      await capture(`theme-minimum-${locale}.png`)
      window.setSize(1240, 820)
      await ready(window, 'innerWidth > 1100')
    }
    await system('light')
    await dark(false)
    await capture('theme-system-light.png')
    // Arrow keys move and select within the radio group (shadcn/ui RadioGroup).
    // Radix moves focus a moment after the key goes down, so hold it like a person.
    await click(window, '[data-theme-option=light]')
    window.webContents.focus()
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' })
    await dark(true)
    assert.equal(await js('document.activeElement.value'), 'dark')
    await capture('theme-keyboard-focus.png')
    await click(window, '[data-theme-option=light]')

    // Simulate unavailable preference storage only inside the isolated test renderer.
    await js(`window.__originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('lingo-craft.')) throw new DOMException('Test storage unavailable', 'QuotaExceededError');
        return window.__originalSetItem.call(this, key, value);
      }; true`)
    try {
      await click(window, '[data-theme-option=dark]')
      await dark(true)
      assert.equal(
        await js("document.querySelector('#theme-saving').getAttribute('role')"),
        'alert'
      )
      assert.match(await js("document.querySelector('#theme-saving').textContent"), /无法保存/)
      await capture('theme-save-failed.png')
      await click(window, '[data-settings-language]')
      await click(window, '[data-language-option=en]')
      await ready(window, "document.documentElement.lang === 'en'")
      assert.equal(
        await js("document.querySelector('#language-saving').getAttribute('role')"),
        'alert'
      )
      assert.match(
        await js("document.querySelector('#language-saving').textContent"),
        /could not be saved/
      )
      await capture('language-save-failed.png')
    } finally {
      await js(
        'Storage.prototype.setItem = window.__originalSetItem; delete window.__originalSetItem; true'
      )
    }
    await click(window, '[data-language-option="zh-CN"]')
    assert.equal(
      await js("document.querySelector('#language-saving').getAttribute('role')"),
      'status'
    )
    await click(window, '[data-settings-theme]')
    await click(window, '[data-theme-option=system]')
    await dark(false)
    assert.equal(await js("document.querySelector('#theme-saving').getAttribute('role')"), 'status')
    await js("document.querySelector('[data-sidebar=trigger]').focus()")
    await ready(window, "!!document.querySelector('[role=tooltip]')")
    assert.match(await js("document.querySelector('[role=tooltip]').textContent"), /Ctrl/)
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await ready(window, "!document.querySelector('[role=tooltip]')")
    await js('document.activeElement.blur()')
    await writeFile(
      path.join(target, 'theme-checks.json'),
      JSON.stringify(
        {
          passed: true,
          checks: [
            'system-default',
            'live-system-dark-light',
            'manual-overrides-system',
            'manual-reload',
            'system-reload',
            'header-toggle-sync',
            'query-filter-DOM-retained',
            'three-languages',
            'minimum-window',
            'native-radio-arrow-keys',
            'preference-save-failure-visible-and-session-applies',
            'preference-storage-recovery',
            'keyboard-tooltip-Escape'
          ]
        },
        null,
        2
      )
    )
  } finally {
    window.webContents.debugger.detach()
  }
}
