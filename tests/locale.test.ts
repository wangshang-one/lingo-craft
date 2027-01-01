import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isLanguagePreference,
  resolveSystemLocale,
  translate
} from '../src/renderer/src/i18n/locale'
import { messages } from '../src/renderer/src/i18n/messages'

test('system language resolution respects preference order, regional variants and English fallback', () => {
  assert.equal(resolveSystemLocale(['zh-TW', 'en-US']), 'zh-CN')
  assert.equal(resolveSystemLocale(['JA_jp']), 'ja')
  assert.equal(resolveSystemLocale(['fr-FR', 'ja-JP', 'en-US']), 'ja')
  assert.equal(resolveSystemLocale(['en-GB', 'ja-JP']), 'en')
  assert.equal(resolveSystemLocale(['de-DE']), 'en')
  assert.equal(resolveSystemLocale([]), 'en')
  for (const value of ['system', 'zh-CN', 'en', 'ja'])
    assert.equal(isLanguagePreference(value), true)
  for (const value of [null, undefined, 'zh', 'de', '', {}, 2])
    assert.equal(isLanguagePreference(value), false)
})

test('all UI messages have three complete translations with matching parameters', () => {
  for (const [key, translations] of Object.entries(messages)) {
    assert.equal(translations.length, 3, key)
    const parameters = (text: string): string[] =>
      Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]).sort()
    for (const translated of translations) {
      assert.ok(translated.trim(), key)
      assert.deepEqual(parameters(translated), parameters(translations[0]), key)
    }
  }
  assert.equal(translate('en', 'showingItems', { shown: 2, total: 9 }), 'Resources shown: 2 / 9')
  assert.equal(
    translate('ja', 'materialSelection', { count: 2, size: '日本語/{sample}' }),
    '2 件選択中、合計 日本語/{sample}'
  )
})
