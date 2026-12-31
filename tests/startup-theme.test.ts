import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { themeStorageKey } from '../src/renderer/src/theme/preference'

test('startup theme honors saved overrides and handles system/invalid/unavailable storage', async () => {
  const script = await readFile('src/renderer/public/startup-theme.js', 'utf8')
  for (const systemDark of [false, true]) {
    for (const saved of [null, 'system', 'light', 'dark', 'invalid', 'throws']) {
      const root = {
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        classList: {
          toggle(name: string, active: boolean) {
            assert.equal(name, 'dark')
            root.dataset.dark = String(active)
          }
        }
      }
      runInNewContext(script, {
        localStorage: {
          getItem(key: string) {
            assert.equal(key, themeStorageKey)
            if (saved === 'throws') throw new Error('Storage unavailable')
            return saved
          }
        },
        matchMedia: () => ({ matches: systemDark }),
        document: { documentElement: root }
      })
      const dark = saved === 'dark' || (saved !== 'light' && systemDark)
      assert.equal(root.dataset.startupTheme, dark ? 'dark' : 'light')
      assert.equal(root.style.colorScheme, dark ? 'dark' : 'light')
      assert.equal(root.dataset.dark, String(dark))
    }
  }
})
