import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import {
  createReader,
  parseXML,
  combinations,
  emptyModel,
  install,
  find,
  resolveSense,
  suggestSense,
  digest
} from './jmdict-model.mjs'

const root = path.resolve('.test-output', `jmdict-${Date.now()}`)
const cache = path.resolve('.test-output/jmdict-source')
await mkdir(root, { recursive: true })
const report = { checks: [], synthetic: {}, corpus: {}, source: null, error: null }
const xml = (body) =>
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE JMdict [<!ENTITY n "noun"><!ENTITY v1 "Ichidan verb">]><JMdict>${body}</JMdict>`
const entry = (seq, writing, reading, gloss) =>
  `<entry><ent_seq>${seq}</ent_seq><k_ele><keb>${writing}</keb></k_ele><r_ele><reb>${reading}</reb></r_ele><sense><pos>&n;</pos><gloss>${gloss}</gloss></sense></entry>`

async function sourceSnapshot() {
  await mkdir(cache, { recursive: true })
  const manifestFile = path.join(cache, 'source.json')
  try {
    await access(manifestFile)
  } catch {
    if (!process.argv.includes('--download'))
      throw new Error('Missing JMdict cache; run npm.cmd run test:jmdict -- --download')
    const url = 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz'
    const response = await fetch(url, { signal: AbortSignal.timeout(45000) })
    if (!response.ok) throw new Error(`source-http-${response.status}`)
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > 32 * 1024 * 1024) throw new Error('compressed-source-budget')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    if (bytes[0] !== 31 || bytes[1] !== 139) throw new Error('expected-gzip-source')
    const sha256 = digest(bytes)
    const file = `${sha256}.xml.gz`
    await writeFile(path.join(cache, file), bytes, { flag: 'wx' })
    await writeFile(
      manifestFile,
      JSON.stringify(
        {
          name: 'JMdict_e',
          scope: 'Japanese-English',
          url,
          retrievedAt: new Date().toISOString(),
          lastModified: response.headers.get('last-modified'),
          etag: response.headers.get('etag'),
          compressedBytes: length,
          sha256,
          file,
          licence: 'https://www.edrdg.org/edrdg/licence.html',
          attribution: 'JMdict, Electronic Dictionary Research and Development Group'
        },
        null,
        2
      ),
      { flag: 'wx' }
    )
  }
  const metadata = JSON.parse(await readFile(manifestFile, 'utf8'))
  assert.match(metadata.sha256, /^[a-f0-9]{64}$/)
  assert.equal(metadata.file, `${metadata.sha256}.xml.gz`)
  assert.equal(metadata.url, 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz')
  const bytes = await readFile(path.join(cache, metadata.file))
  assert.equal(bytes.length, metadata.compressedBytes)
  assert.equal(digest(bytes), metadata.sha256)
  return { metadata, bytes }
}

function syntheticChecks() {
  const repeated = parseXML('<!DOCTYPE JMdict [<!ENTITY n "noun"><!ENTITY n "noun">]><JMdict/>')
  assert.deepEqual(repeated.metadata.identicalRepeatedEntities, ['n'])
  assert.throws(
    () => parseXML('<!DOCTYPE JMdict [<!ENTITY n "noun"><!ENTITY n "different">]><JMdict/>'),
    /invalid-entity/
  )
  report.checks.push('identical-repeated-dtd-entity-tolerated-but-conflicting-definition-rejected')
  const restricted = parseXML(
    xml(
      `<entry><ent_seq>100</ent_seq><k_ele><keb>甲</keb><ke_pri>ichi1</ke_pri></k_ele><k_ele><keb>乙</keb></k_ele><r_ele><reb>こう</reb><re_restr>甲</re_restr><re_inf>&n;</re_inf></r_ele><r_ele><reb>おつ</reb><re_restr>乙</re_restr></r_ele><r_ele><reb>テスト</reb><re_nokanji/></r_ele><sense><stagk>甲</stagk><stagr>こう</stagr><pos>&n;</pos><gloss>first &amp; literal</gloss></sense><sense><stagk>乙</stagk><gloss xml:lang="eng" g_type="lit">second</gloss></sense><sense><stagr>テスト</stagr><pos>&v1;</pos><gloss>kana-only</gloss><xref>未確定・1</xref></sense><sense><stagr>テスト</stagr><gloss>inherited verb</gloss><lsource ls_type="part">sample</lsource></sense></entry>`
    )
  )
  const sample = restricted.entries[0]
  assert.deepEqual(combinations(sample), [
    { entrySeq: '100', writing: '甲', reading: 'こう', senseOrdinal: 0 },
    { entrySeq: '100', writing: '乙', reading: 'おつ', senseOrdinal: 1 },
    { entrySeq: '100', writing: null, reading: 'テスト', senseOrdinal: 2 },
    { entrySeq: '100', writing: null, reading: 'テスト', senseOrdinal: 3 }
  ])
  report.checks.push('reading-and-sense-restrictions-exclude-invalid-cartesian-pairs')
  assert.deepEqual(
    sample.senses.map((sense) => sense.effectivePOS),
    [['n'], ['n'], ['v1'], ['v1']]
  )
  assert.deepEqual(sample.senses[1].explicitPOS, [])
  assert.equal(restricted.metadata.entities.n, 'noun')
  assert.equal(sample.writings[0].priority[0], 'ichi1')
  report.checks.push('entity-codes-priority-and-effective-pos-retain-source-semantics')
  assert.equal(sample.senses[0].glosses[0].text, 'first & literal')
  assert.equal(sample.senses[0].glosses[0].language, 'eng')
  assert.equal(sample.senses[3].loanSources[0].language, 'eng')
  assert.equal(sample.senses[1].glosses[0].attrs.g_type, 'lit')
  assert.deepEqual(sample.senses[2].crossReferences, ['未確定・1'])
  report.checks.push('gloss-and-loan-default-language-attributes-and-unresolved-xref-preserved')
  const kanaOnly = parseXML(
    xml(
      '<entry><ent_seq>101</ent_seq><r_ele><reb>かな</reb></r_ele><sense><gloss>kana source</gloss></sense></entry>'
    )
  ).entries[0]
  assert.equal(combinations(kanaOnly)[0].writing, null)
  report.checks.push('entry-without-written-form-is-supported')

  const chunkEntries = []
  const chunkReader = createReader((value) => chunkEntries.push(value))
  const chunkXML = xml(entry('200', '試験', 'しけん', 'test'))
  for (const character of chunkXML) chunkReader.write(character)
  chunkReader.close()
  assert.deepEqual(chunkEntries, parseXML(chunkXML).entries)
  report.checks.push('chunked-xml-preserves-cjk-and-entity-text')
  for (const payload of [
    '<!DOCTYPE JMdict SYSTEM "https://example.invalid/external.dtd"><JMdict/>',
    '<!DOCTYPE JMdict [<!ENTITY bad SYSTEM "file:///private">]><JMdict/>',
    '<!DOCTYPE JMdict [<!ENTITY a "&a;">]><JMdict/>'
  ])
    assert.throws(() => parseXML(payload), /dtd-rejected|entity-declaration/)
  assert.throws(() => parseXML(xml(entry('201', '甲', 'こう', '&unknown;'))), /entity/i)
  report.checks.push('external-nested-and-undefined-entities-rejected-without-fetching')
  assert.throws(
    () => parseXML(xml(entry('202', '甲', 'こう', 'x') + entry('202', '乙', 'おつ', 'y'))),
    /duplicate-source-entry-id/
  )
  assert.throws(
    () =>
      parseXML(
        xml(
          entry('203', '甲', 'こう', 'x').replace(
            '<reb>こう</reb>',
            '<reb>こう</reb><re_restr>不存在</re_restr>'
          )
        )
      ),
    /unknown-writing-restriction/
  )
  assert.throws(() => parseXML('<JMdict><entry>'), /unclosed|unexpected end/i)
  const bounded = createReader(() => {}, { maxBytes: 2 })
  assert.throws(() => bounded.write('<JMdict/>'), /xml-size-budget/)
  report.checks.push('duplicate-id-invalid-restriction-malformed-and-oversized-source-rejected')

  const first = parseXML(
    xml(
      entry('300', '生', 'せい', 'synthetic alpha') + entry('301', '生', 'なま', 'synthetic beta')
    )
  ).entries
  const model = emptyModel()
  install(model, 'snapshot-a', first)
  const firstId = model.sourceIds.get('300')
  assert.notEqual(firstId, '生')
  assert.notEqual(firstId, model.sourceIds.get('301'))
  assert.equal(find(model, { writing: '生' }).state, 'ambiguous')
  assert.equal(find(model, { writing: '生', reading: 'なま' }).matches[0].entrySeq, '301')
  assert.equal(find(model, { writing: '没有匹配' }).state, 'unmatched')
  report.checks.push('same-written-form-retains-independent-source-identities-and-ambiguity')
  const before = structuredClone(model)
  install(model, 'snapshot-a', structuredClone(first))
  assert.deepEqual(model, before)
  assert.throws(() => install(model, 'snapshot-a', [sample]), /same-version-different-content/)
  assert.throws(() => install(model, 'invalid', [first[0], first[0]]), /duplicate-source-entry-id/)
  assert.deepEqual(model, before)
  report.checks.push('same-snapshot-idempotent-and-failed-staging-does-not-replace-active-package')

  const pendingId = 'existing-personal-pending-id'
  model.applicationEntries.set(pendingId, { id: pendingId, state: 'pending', writing: '生' })
  const historical = { source: 'JMdict', version: 'snapshot-a', entrySeq: '300', senseOrdinal: 0 }
  model.personal.exercises.push({
    applicationId: firstId,
    source: historical,
    answerSnapshot: 'synthetic alpha'
  })
  const updated = structuredClone(first)
  updated[0].senses.push({
    ...structuredClone(updated[0].senses[0]),
    ordinal: 1,
    glosses: [{ text: 'new sense', language: 'eng', attrs: {} }]
  })
  updated[0].senses.reverse().forEach((sense, ordinal) => {
    sense.ordinal = ordinal
  })
  install(model, 'snapshot-b', updated)
  assert.equal(model.sourceIds.get('300'), firstId)
  assert.equal(resolveSense(model, historical).glosses[0].text, 'synthetic alpha')
  assert.equal(model.personal.exercises[0].answerSnapshot, 'synthetic alpha')
  assert.deepEqual(suggestSense(resolveSense(model, historical), updated[0]), {
    state: 'candidate',
    candidates: [1]
  })
  assert.equal(model.applicationEntries.get(pendingId).state, 'pending')
  report.checks.push(
    'package-update-keeps-application-id-historical-sense-and-pending-personal-entry'
  )
  const duplicatedSense = structuredClone(updated[0])
  duplicatedSense.senses.push({ ...structuredClone(duplicatedSense.senses[1]), ordinal: 2 })
  assert.equal(suggestSense(resolveSense(model, historical), duplicatedSense).state, 'ambiguous')
  const rewrittenSense = structuredClone(updated[0])
  rewrittenSense.senses = [rewrittenSense.senses[0]]
  assert.equal(suggestSense(resolveSense(model, historical), rewrittenSense).state, 'unmatched')
  report.checks.push('sense-fingerprint-is-only-a-candidate-and-never-a-global-stable-id')
  const splitSources = parseXML(
    xml(entry('400', '生', 'せい', 'split first') + entry('401', '生', 'せい', 'split second'))
  ).entries
  install(model, 'snapshot-c', splitSources)
  assert.equal(model.sourceIds.get('300'), firstId)
  assert.ok(model.applicationEntries.has(firstId))
  assert.equal(find(model, { writing: '生', reading: 'せい' }).state, 'ambiguous')
  assert.equal(resolveSense(model, historical).glosses[0].text, 'synthetic alpha')
  assert.equal(resolveSense(model, { ...historical, version: 'missing-snapshot' }), null)
  report.checks.push('removed-or-split-source-keeps-old-identities-and-never-remaps-by-headword')
  const fresh = emptyModel()
  install(fresh, 'snapshot-a', first)
  assert.deepEqual(fresh.personal, { favorites: [], encounters: [], exercises: [], answers: [] })
  report.checks.push('base-package-initialization-does-not-create-personal-learning-records')
  report.synthetic = {
    entries: first.length,
    applicationIdentityIndependent: true,
    senseLocatorIsVersionScoped: true
  }
}

async function corpusChecks() {
  const { metadata, bytes } = await sourceSnapshot()
  report.source = {
    ...metadata,
    converterVersion: 'jmdict-probe-1',
    schemaVersion: 1,
    indexVersion: 1
  }
  const statistics = {
    entries: 0,
    writings: 0,
    readings: 0,
    senses: 0,
    restrictedReadings: 0,
    noKanjiReadings: 0,
    restrictedSenses: 0,
    inheritedPOS: 0,
    sensesWithExplicitPOS: 0,
    sensesWithoutPOS: 0,
    glossLanguages: {},
    possiblePairs: 0
  }
  const selected = []
  const reader = createReader((value) => {
    statistics.entries++
    statistics.writings += value.writings.length
    statistics.readings += value.readings.length
    statistics.senses += value.senses.length
    statistics.restrictedReadings += value.readings.filter(
      (reading) => reading.restrict.length
    ).length
    statistics.noKanjiReadings += value.readings.filter((reading) => reading.noKanji).length
    statistics.restrictedSenses += value.senses.filter(
      (sense) => sense.writingRestriction.length || sense.readingRestriction.length
    ).length
    statistics.inheritedPOS += value.senses.filter(
      (sense) => !sense.explicitPOS.length && sense.effectivePOS.length
    ).length
    statistics.sensesWithExplicitPOS += value.senses.filter(
      (sense) => sense.explicitPOS.length
    ).length
    statistics.sensesWithoutPOS += value.senses.filter((sense) => !sense.explicitPOS.length).length
    for (const sense of value.senses)
      for (const gloss of sense.glosses)
        statistics.glossLanguages[gloss.language] =
          (statistics.glossLanguages[gloss.language] || 0) + 1
    statistics.possiblePairs += combinations(value).length
    if (
      selected.length < 3 &&
      (value.readings.some((reading) => reading.restrict.length) ||
        value.senses.some((sense) => sense.writingRestriction.length))
    )
      selected.push({
        seq: value.seq,
        writingCount: value.writings.length,
        readingCount: value.readings.length,
        senseCount: value.senses.length
      })
  })
  const xmlHash = createHash('sha256')
  const gunzip = Readable.from([bytes]).pipe(createGunzip()).setEncoding('utf8')
  const started = performance.now()
  try {
    for await (const chunk of gunzip) {
      reader.write(chunk)
      xmlHash.update(chunk)
    }
    const parsed = reader.close()
    report.corpus = { ...statistics, sourceCreated: parsed.created }
    assert.ok(statistics.entries > 100000, 'Expected full JMdict English snapshot')
    assert.equal(statistics.entries, parsed.entries)
    assert.ok(parsed.created)
    assert.ok(Object.keys(parsed.entities).length > 100)
    assert.ok(statistics.restrictedReadings > 0 && statistics.restrictedSenses > 0)
    assert.equal(statistics.sensesWithExplicitPOS + statistics.sensesWithoutPOS, statistics.senses)
    assert.ok(statistics.sensesWithExplicitPOS > 0)
    assert.ok(statistics.inheritedPOS <= statistics.sensesWithoutPOS)
    assert.ok(statistics.glossLanguages.eng > 0)
    report.corpus = {
      ...statistics,
      sourceCreated: parsed.created,
      xmlBytes: parsed.bytes,
      entityDefinitions: Object.keys(parsed.entities).length,
      elapsedMs: performance.now() - started,
      selected,
      parserVersion: 'sax@1.6.1',
      xmlSha256: xmlHash.digest('hex'),
      identicalRepeatedEntities: parsed.identicalRepeatedEntities || []
    }
  } finally {
    gunzip.destroy()
  }
  report.checks.push('official-gzip-sha256-and-full-streaming-xml-corpus-validated')
  report.checks.push('official-corpus-reading-sense-restrictions-and-pos-distribution-observed')
}

try {
  syntheticChecks()
  await corpusChecks()
  await writeFile(path.join(root, 'checks.json'), JSON.stringify(report, null, 2))
  console.log(`JMdict: ${report.checks.length} checks; ${report.corpus.entries} official entries`)
  console.log(`Evidence: ${root}`)
} catch (error) {
  report.error = error.stack
  await writeFile(path.join(root, 'checks.json'), JSON.stringify(report, null, 2))
  throw error
}
