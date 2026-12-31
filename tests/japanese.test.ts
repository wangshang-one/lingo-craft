import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { gzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { createJapaneseTokenizer } from '../src/main/japanese/tokenizer'
import { analysisUnits, lookupForms } from '../src/main/modules/japanese'
import { createDictionaryApi } from '../src/main/dictionaries/api'
import { buildPackFile, openPackFile } from '../src/main/language-pack/pack-file'
import { englishQuery } from '../src/main/modules/language-pack'
import { jmdictXml } from './jmdict-fixture'

const tokenize = createJapaneseTokenizer(
  path.join(path.dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')), 'dict')
)
test('offline tokenizer restores inflections and groups them into selectable learning units', async () => {
  for (const [text, base] of [
    ['食べた', '食べる'],
    ['食べませんでした', '食べる'],
    ['買っていました', '買う'],
    ['行った', '行く'],
    ['高くなかった', '高い'],
    ['できなかった', 'できる'],
    ['勉強した', '勉強する'],
    ['見られます', '見る']
  ]) {
    const result = await tokenize(text)
    assert.ok(result.ok)
    if (!result.ok) continue
    assert.equal(result.tokens.length, 1, text)
    assert.equal(result.tokens[0].text, text)
    assert.equal(result.tokens[0].base, base)
    assert.ok(lookupForms(text, result.tokens).includes(base))
  }
  assert.deepEqual(await tokenize(''), { ok: false, code: 'invalid_text' })
  assert.equal((await tokenize('字'.repeat(4001))).ok, false)
})
test('positions refer to original UTF-16 text, with repeated words, whitespace and supplementary characters', async () => {
  const text = '𠮷野家で食べた。 食べた。'
  const result = await tokenize(text)
  assert.ok(result.ok)
  if (!result.ok) return
  for (const token of result.tokens) assert.equal(text.slice(token.start, token.end), token.text)
  const eats = result.tokens.filter((token) => token.base === '食べる')
  assert.equal(eats.length, 2)
  assert.equal(eats[0].start, text.indexOf('食べた'))
  assert.equal(eats[1].start, text.lastIndexOf('食べた'))
  assert.equal(
    lookupForms(text, result.tokens).length,
    0,
    'a whole sentence is not treated as its first token'
  )
  assert.throws(() =>
    analysisUnits('違う', [
      {
        surface_form: '食べる',
        basic_form: '食べる',
        pos: '動詞',
        pos_detail_1: '自立',
        word_type: 'KNOWN'
      }
    ])
  )
})
test('query API puts exact dictionary forms before prefixes and passes canonical keys to MDX', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-l2-query-'))
  try {
    const source = path.join(directory, 'source.gz'),
      file = path.join(directory, 'pack.sqlite')
    await writeFile(source, gzipSync(jmdictXml()))
    await buildPackFile(source, file, { sourceDigest: 'a'.repeat(64) })
    const pack = openPackFile(file)
    const requests: string[][] = []
    const api = createDictionaryApi(
      {
        lookup: async (query) => ({
          ok: true,
          query,
          englishIndexAvailable: true,
          ...pack.lookup(query, 40)
        }),
        status: async () => ({ canInstall: false, pack: null, task: null }),
        install: async () => ({ canInstall: false, pack: null, task: null })
      },
      {
        lookup: async (keys) => {
          requests.push([...keys])
          return []
        },
        imported: async () => ({ ok: true, dictionaries: [] }),
        proposeImport: async () => ({ ok: false, code: 'cancelled' }),
        confirmImport: async () => ({ ok: false, code: 'expired' }),
        change: async () => ({ ok: false, code: 'not_found' }),
        purge: async () => ({ ok: false, code: 'not_found' }),
        style: async () => ({ ok: false, code: 'not_found' }),
        styleVersion: async () => ({ ok: false, code: 'not_found' }),
        saveStyle: async () => ({ ok: false, code: 'not_found' }),
        previewEntry: async () => ({ ok: false, code: 'not_found' }),
        importCss: async () => ({ ok: false, code: 'cancelled' })
      },
      tokenize
    )
    const result = await api.lookup('食べた')
    assert.ok(result.ok)
    if (result.ok) {
      assert.equal(result.entries[0].sourceId, 1358280)
      assert.ok(result.forms?.some((form) => form.kind === 'base' && form.text === '食べる'))
      assert.equal(result.matches?.[0].kind, 'base')
    }
    assert.ok(requests[0].includes('食べる'))
    const withoutBase = createDictionaryApi(
      {
        lookup: async () => ({ ok: false, code: 'not_installed' }),
        status: async () => ({ canInstall: false, pack: null, task: null }),
        install: async () => ({ canInstall: false, pack: null, task: null })
      },
      {
        lookup: async (keys) => {
          requests.push([...keys])
          return []
        },
        imported: async () => ({ ok: true, dictionaries: [] }),
        proposeImport: async () => ({ ok: false, code: 'cancelled' }),
        confirmImport: async () => ({ ok: false, code: 'expired' }),
        change: async () => ({ ok: false, code: 'not_found' }),
        purge: async () => ({ ok: false, code: 'not_found' }),
        style: async () => ({ ok: false, code: 'not_found' }),
        styleVersion: async () => ({ ok: false, code: 'not_found' }),
        saveStyle: async () => ({ ok: false, code: 'not_found' }),
        previewEntry: async () => ({ ok: false, code: 'not_found' }),
        importCss: async () => ({ ok: false, code: 'cancelled' })
      },
      tokenize
    )
    const importedOnly = await withoutBase.lookup('食べた')
    assert.ok(importedOnly.ok && !importedOnly.packInstalled)
    assert.ok(requests[1].includes('食べる'), 'MDX lemmas do not require optional JMdict')
    const english = await api.lookup('eat')
    assert.ok(english.ok && english.entries.some((entry) => entry.sourceId === 1358280))
    pack.close()
    const legacy = new DatabaseSync(file)
    legacy.exec(
      "DROP TABLE glosses; PRAGMA user_version = 1; UPDATE meta SET value = '1' WHERE key = 'converter'"
    )
    legacy.close()
    const old = openPackFile(file)
    assert.equal(old.englishIndexAvailable, false)
    assert.equal(old.lookup('食べる', 40).entries[0].sourceId, 1358280)
    assert.equal(old.lookup('eat', 40).entries.length, 0)
    old.close()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
test('English queries use escaped literal terms and reject FTS operators', () => {
  assert.equal(englishQuery('to eat'), '"to"* AND "eat"*')
  assert.equal(englishQuery('eat OR *'), null)
  assert.equal(englishQuery('"eat"'), null)
  assert.equal(englishQuery('食べる'), null)
})
