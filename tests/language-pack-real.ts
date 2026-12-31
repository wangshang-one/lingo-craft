import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { foldKey } from '../src/main/modules/language-pack'
import { buildPackFile, openPackFile } from '../src/main/language-pack/pack-file'

// 0084: builds the lookup file from the real official JMdict snapshot cached by
// `npm.cmd run test:jmdict -- --download`, and measures it. Not part of `npm test`
// (needs the downloaded file and takes several seconds). Output goes to .test-output.

const cache = path.resolve('.test-output/jmdict-source')
const outDir = path.resolve('.test-output', `language-pack-${Date.now()}`)

async function main(): Promise<void> {
  const manifest = JSON.parse(await readFile(path.join(cache, 'source.json'), 'utf8'))
  const source = path.join(cache, manifest.file)
  await mkdir(outDir, { recursive: true })
  const output = path.join(outDir, 'jmdict.sqlite')
  const started = performance.now()
  const built = await buildPackFile(source, output, { sourceDigest: manifest.sha256 ?? 'unknown' })
  const buildMs = Math.round(performance.now() - started)
  const size = (await stat(output)).size
  const pack = openPackFile(output)
  const report: Record<string, unknown> = {
    source: { file: manifest.file, retrievedAt: manifest.retrievedAt, created: built.created },
    entries: built.entries,
    buildMs,
    packBytes: size,
    lookups: [] as unknown[]
  }
  try {
    assert.ok(built.entries > 200_000, `entries ${built.entries}`)
    const expectations: [string, (words: string[]) => boolean][] = [
      ['食べる', (w) => w[0] === '食べる'],
      ['たべる', (w) => w[0] === '食べる'],
      ['タベル', (w) => w[0] === '食べる'],
      ['日本', (w) => w[0] === '日本'],
      ['にほん', (w) => w.includes('日本')],
      ['テレビ', (w) => w[0] === 'テレビ'],
      ['ありがとう', (w) => w[0] === '有難う'],
      ['あ', () => true],
      ['日', () => true],
      ['勉強', (w) => w[0] === '勉強']
    ]
    for (const [query, check] of expectations) {
      const begin = performance.now()
      const result = pack.lookup(foldKey(query), 40)
      const ms = Math.round((performance.now() - begin) * 100) / 100
      const words = result.entries.map((entry) => entry.writings[0]?.text ?? entry.readings[0].text)
      ;(report.lookups as unknown[]).push({
        query,
        ms,
        count: result.entries.length,
        more: result.more,
        first: words.slice(0, 5)
      })
      assert.ok(check(words), `${query}: ${words.slice(0, 5).join(', ')}`)
      assert.ok(ms < 200, `${query} took ${ms} ms`)
    }
    const eat = pack.lookup(foldKey('食べる'), 40).entries[0]
    report.sample = {
      writings: eat.writings.map((w) => w.text),
      readings: eat.readings.map((r) => r.text),
      firstSense: eat.senses[0]
    }
  } finally {
    pack.close()
  }
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  console.log(`Language pack real-data check passed: ${outDir}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
