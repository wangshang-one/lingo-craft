// Candidate diagnostics only. All files/processes are isolated under .test-output.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { adler32, makeDictionary, textEntries, resourceEntries } from './mdict-fixtures.mjs'

const self = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(self), '..')
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const onPath = (command) =>
  (process.env.PATH || '')
    .split(path.delimiter)
    .some((directory) =>
      fs.existsSync(path.join(directory, process.platform === 'win32' ? `${command}.exe` : command))
    )
const cases = [
  'v2-utf8-zlib',
  'v2-utf16-zlib',
  'v2-utf8-uncompressed',
  'v1-utf8-uncompressed',
  'v1-utf16-uncompressed',
  'mdd-v2-zlib',
  'mdd-v1-uncompressed',
  'duplicates-and-source-positions',
  'raw-html-and-links',
  'header-case-and-strip-flags',
  'record-crosses-block',
  'wire-checksum-corruption',
  'truncated-constructor-cleanup',
  'protected-header-refusal',
  'explicit-close-releases-file',
  'synthetic-10000-entries'
]

async function runCase(name, directory) {
  const checks = []
  const findings = []
  const files = []
  const openFiles = new Set()
  const originalOpen = fs.openSync
  const originalClose = fs.closeSync
  // Observe the candidate's handle lifecycle in this disposable process only.
  fs.openSync = function (filename, ...args) {
    const fd = originalOpen.call(this, filename, ...args)
    if (
      typeof filename === 'string' &&
      filename.startsWith(directory) &&
      /\.(mdx|mdd)$/.test(filename)
    )
      openFiles.add(fd)
    return fd
  }
  fs.closeSync = function (fd) {
    const result = originalClose.call(this, fd)
    openFiles.delete(fd)
    return result
  }
  syncBuiltinESMExports()
  const { MDX, MDD } = await import('js-mdict')
  const make = (label, entries = textEntries, options = {}) => {
    const fixture = makeDictionary(entries, options)
    const filename = path.join(directory, `${label}.${options.resource ? 'mdd' : 'mdx'}`)
    fs.writeFileSync(filename, fixture.bytes)
    fs.writeFileSync(
      `${filename}.expected.json`,
      JSON.stringify(
        {
          fixtureVersion: 1,
          options,
          sourceSha256: hash(fixture.bytes),
          entries: fixture.entries.map((entry, ordinal) => ({
            ordinal,
            key: entry.key,
            recordBase64: entry.bytes.toString('base64')
          }))
        },
        null,
        2
      )
    )
    files.push({
      name: path.basename(filename),
      generatedBytes: fixture.bytes.length,
      generatedSha256: hash(fixture.bytes),
      entries: fixture.entries.length,
      keyBlocks: fixture.keyBlocks,
      recordBlocks: fixture.recordBlocks,
      options
    })
    return { ...fixture, filename }
  }
  const withReader = (fixture, work, options) => {
    const Reader = fixture.filename.endsWith('.mdd') ? MDD : MDX
    const reader = new Reader(fixture.filename, options)
    try {
      return work(reader)
    } finally {
      // The candidate exposes scanner.close(), with no high-level dispose contract.
      reader.scanner.close()
    }
  }
  try {
    assert.equal(adler32(Buffer.from('Wikipedia')), 0x11e60398)
    if (/^(v[12]-|mdd-)/.test(name)) {
      const resource = name.startsWith('mdd-')
      const options = {
        version: name.includes('v1') ? '1.2' : '2.0',
        encoding: name.includes('utf16') ? 'UTF-16' : 'UTF-8',
        compression: name.endsWith('-uncompressed') ? 'none' : 'zlib',
        resource
      }
      const fixture = make(name, resource ? resourceEntries : textEntries, options)
      withReader(fixture, (reader) => {
        assert.equal(reader.keywordList.length, fixture.entries.length)
        assert.equal(reader.meta.version, Number(options.version))
        for (const entry of fixture.entries) {
          if (resource) {
            const value = reader.locate(entry.key).definition
            assert.notEqual(value, null)
            assert.deepEqual(Buffer.from(value, 'base64'), entry.body)
          } else {
            const actual = reader.lookupAll(entry.key).map((row) => row.definition)
            const expected = fixture.entries
              .filter((row) => row.key === entry.key)
              .map((row) => row.body + '\0')
            assert.deepEqual(actual, expected)
          }
        }
        assert.equal(
          resource ? reader.locate('missing').definition : reader.lookup('missing').definition,
          null
        )
        if (resource)
          assert.deepEqual(
            Buffer.from(reader.locate('images/petal.png').definition, 'base64'),
            resourceEntries[0].body
          )
        checks.push('all-source-text-or-binary-payloads-and-missing-results-match')
      })
    } else if (name === 'duplicates-and-source-positions') {
      const fixture = make(name, textEntries, { keyBlockSize: 1, recordBlockSize: 2 })
      withReader(fixture, (reader) => {
        const matches = reader.lookupAll('bank')
        assert.equal(matches.length, 2)
        assert.notEqual(matches[0].definition, matches[1].definition)
        const positions = reader.keywordList.filter((entry) => entry.keyText === 'bank')
        assert.equal(new Set(positions.map((entry) => entry.recordStartOffset)).size, 2)
        assert.notEqual(positions[0].keyBlockIdx, positions[1].keyBlockIdx)
        checks.push('duplicates-across-key-blocks-remain-distinct-within-source')
      })
    } else if (name === 'raw-html-and-links') {
      withReader(make(name), (reader) => {
        assert.equal(reader.lookup('redirect').definition, '@@@LINK=apple\0')
        assert.equal(reader.lookup('語').definition, textEntries.at(-1).body + '\0')
        checks.push('html-css-script-and-redirect-return-raw-without-rendering-or-resolution')
      })
    } else if (name === 'header-case-and-strip-flags') {
      const fixture = make(name, [{ key: 'Apple-Pie', body: 'example' }], {
        caseSensitive: 'No',
        stripKey: 'Yes'
      })
      withReader(
        fixture,
        (reader) => {
          assert.equal(reader.lookup('Apple-Pie').definition, 'example\0')
          const actual = {
            lower: reader.lookup('apple-pie').definition,
            stripped: reader.lookup('ApplePie').definition
          }
          assert.deepEqual(actual, { lower: null, stripped: null })
          findings.push({ kind: 'header-normalization-not-applied', actual })
        },
        { isCaseSensitive: false, isStripKey: true }
      )
    } else if (name === 'record-crosses-block') {
      const fixture = make(
        name,
        [{ key: 'long', body: '<p>A record crossing a block boundary.</p>' }],
        {
          splitRecordAt: 12
        }
      )
      withReader(fixture, (reader) => {
        const actual = reader.lookup('long').definition
        assert.equal(actual, '<p>A record ')
        assert.notEqual(actual, fixture.entries[0].body + '\0')
        findings.push({ kind: 'record-silently-truncated-at-block-boundary', actual })
      })
    } else if (name === 'wire-checksum-corruption') {
      const original = make('checksums')
      for (const [section, offset] of Object.entries(original.checksums)) {
        const bytes = Buffer.from(original.bytes)
        bytes[offset] ^= 1
        const filename = path.join(directory, `bad-checksum-${section}.mdx`)
        fs.writeFileSync(filename, bytes)
        withReader({ filename }, (reader) => {
          assert.equal(reader.lookup('apple').definition, textEntries[0].body + '\0')
        })
      }
      findings.push({
        kind: 'wire-checksum-mismatch-accepted',
        sections: Object.keys(original.checksums)
      })
    } else if (name === 'truncated-constructor-cleanup') {
      const fixture = make(name)
      fs.writeFileSync(fixture.filename, fixture.bytes.subarray(0, 12))
      assert.throws(() => new MDX(fixture.filename))
      assert.equal(openFiles.size, 1)
      findings.push({ kind: 'failed-constructor-leaves-open-scanner', handles: openFiles.size })
    } else if (name === 'protected-header-refusal') {
      const fixture = make(name, textEntries, { encrypted: '1' })
      assert.throws(() => new MDX(fixture.filename), /identification|encrypted/)
      assert.equal(openFiles.size, 1)
      checks.push('protected-header-refused-without-passcode')
      findings.push({
        kind: 'protected-header-refusal-leaves-open-scanner',
        handles: openFiles.size
      })
    } else if (name === 'explicit-close-releases-file') {
      const fixture = make(name)
      withReader(fixture, (reader) => assert.equal(reader.keywordList.length, textEntries.length))
      assert.equal(openFiles.size, 0)
      const moved = `${fixture.filename}.closed`
      fs.renameSync(fixture.filename, moved)
      fs.renameSync(moved, fixture.filename)
      checks.push('explicit-scanner-close-releases-observed-handle')
    } else if (name === 'synthetic-10000-entries') {
      const entries = Array.from({ length: 10000 }, (_, index) => ({
        key: `term-${String(index).padStart(5, '0')}`,
        body: `<p>Original synthetic definition ${index}.</p>`
      }))
      const fixture = make(name, entries, { keyBlockSize: 256, recordBlockSize: 128 })
      const started = performance.now()
      const reader = new MDX(fixture.filename)
      const opened = performance.now()
      try {
        for (let index = 0; index < entries.length; index++)
          assert.equal(reader.lookup(entries[index].key).definition, entries[index].body + '\0')
        checks.push('all-10000-synthetic-definitions-match')
        return {
          checks,
          findings,
          files,
          measurement: {
            entries: entries.length,
            openMs: opened - started,
            verifiedLookupMs: performance.now() - opened,
            maxRSSKiB: process.resourceUsage().maxRSS,
            note: 'One Node process, generated input, assertions included; no Rust or UI comparison.'
          }
        }
      } finally {
        reader.scanner.close()
      }
    } else throw new Error(`unknown case ${name}`)
    return { checks, findings, files }
  } finally {
    // Diagnostic cleanup, including handles the candidate leaked on constructor failure.
    for (const fd of openFiles) originalClose(fd)
    fs.openSync = originalOpen
    fs.closeSync = originalClose
    syncBuiltinESMExports()
  }
}

if (process.argv[2] === '--case') {
  const [, , , name, directory] = process.argv
  const resultFile = path.join(directory, 'result.json')
  try {
    const result = await runCase(name, directory)
    fs.writeFileSync(resultFile, JSON.stringify({ name, ...result }, null, 2))
  } catch (error) {
    fs.writeFileSync(resultFile, JSON.stringify({ name, error: error.stack }, null, 2))
    process.exitCode = 1
  }
} else {
  const directory = path.join(root, '.test-output', `mdict-${Date.now()}`)
  fs.mkdirSync(directory, { recursive: true })
  const report = {
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    parser: JSON.parse(
      fs.readFileSync(path.join(root, 'node_modules/js-mdict/package.json'), 'utf8')
    ),
    fixture: { version: 1, author: 'Lingo Craft synthetic test content', commercialData: false },
    rust: {
      executed: false,
      reason: 'This suite exercises js-mdict only; Rust execution and comparison are pending.',
      cargoOnPath: onPath('cargo'),
      rustcOnPath: onPath('rustc'),
      candidate: 'mdictlib@0.2.8',
      license: 'MIT',
      rustVersion: '1.97',
      reviewedAt: '2026-11-10',
      crateChecksum: '057225d3100242fb962d93c8c4a4967b07a8bc1903f33850792edf9c95eedf65',
      source: 'https://crates.io/api/v1/crates/mdictlib/0.2.8'
    },
    results: []
  }
  try {
    assert.equal(report.parser.version, '7.0.0')
    for (const name of cases) {
      const target = path.join(directory, name)
      fs.mkdirSync(target)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const child = spawnSync(
        process.execPath,
        ['--max-old-space-size=192', self, '--case', name, target],
        {
          cwd: root,
          env,
          timeout: 15000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8'
        }
      )
      const resultFile = path.join(target, 'result.json')
      const result = fs.existsSync(resultFile)
        ? JSON.parse(fs.readFileSync(resultFile, 'utf8'))
        : { name, error: child.error?.message || child.stderr || `exit ${child.status}` }
      result.artifacts = fs
        .readdirSync(target)
        .filter((filename) => /\.(mdx|mdd)$/.test(filename))
        .sort()
        .map((filename) => {
          const bytes = fs.readFileSync(path.join(target, filename))
          return { name: filename, bytes: bytes.length, sha256: hash(bytes) }
        })
      report.results.push(result)
      assert.equal(child.status, 0, `${name}: ${result.error || child.stderr}`)
      assert.equal(result.error, undefined)
      console.log(`${name}: ${result.checks.length} checks, ${result.findings.length} findings`)
    }
    assert.equal(report.results.length, cases.length)
  } catch (error) {
    report.error = error.stack
    process.exitCode = 1
  } finally {
    report.summary = {
      cases: report.results.length,
      checks: report.results.reduce((sum, result) => sum + (result.checks?.length || 0), 0),
      findings: report.results.flatMap((result) => result.findings || [])
    }
    fs.writeFileSync(path.join(directory, 'checks.json'), JSON.stringify(report, null, 2))
    console.log(
      JSON.stringify({ evidence: path.relative(root, directory), ...report.summary }, null, 2)
    )
    if (report.error) console.error(report.error)
  }
}
