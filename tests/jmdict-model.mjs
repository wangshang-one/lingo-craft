// Isolated source-model experiment. Never imported by src or used as a product schema.
import sax from 'sax'
import { createHash, randomUUID } from 'node:crypto'

export const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex')
const children = (node, name) => node.children.filter((child) => child.name === name)
const values = (node, name) => children(node, name).map((child) => child.text.trim())
const one = (node, name) => {
  const found = values(node, name)
  if (found.length !== 1 || !found[0]) throw new Error(`expected-one-${name}`)
  return found[0]
}
const allowed = {
  entry: ['ent_seq', 'k_ele', 'r_ele', 'sense'],
  k_ele: ['keb', 'ke_inf', 'ke_pri'],
  r_ele: ['reb', 're_nokanji', 're_restr', 're_inf', 're_pri'],
  sense: [
    'stagk',
    'stagr',
    'pos',
    'xref',
    'ant',
    'field',
    'misc',
    's_inf',
    'lsource',
    'dial',
    'gloss',
    'example'
  ]
}
function validateChildren(node) {
  if (allowed[node.name])
    for (const child of node.children)
      if (!allowed[node.name].includes(child.name))
        throw new Error(`unsupported-${node.name}-field:${child.name}`)
}
export function normalizeEntry(raw) {
  validateChildren(raw)
  const seq = one(raw, 'ent_seq')
  if (!/^\d+$/.test(seq)) throw new Error('invalid-source-entry-id')
  const writings = children(raw, 'k_ele').map((node) => {
    validateChildren(node)
    return {
      text: one(node, 'keb'),
      info: values(node, 'ke_inf'),
      priority: values(node, 'ke_pri')
    }
  })
  const readings = children(raw, 'r_ele').map((node) => {
    validateChildren(node)
    return {
      text: one(node, 'reb'),
      noKanji: children(node, 're_nokanji').length > 0,
      restrict: values(node, 're_restr'),
      info: values(node, 're_inf'),
      priority: values(node, 're_pri')
    }
  })
  if (!readings.length) throw new Error('missing-reading')
  for (const reading of readings) {
    if (reading.noKanji && reading.restrict.length)
      throw new Error('conflicting-reading-restriction')
    if (reading.restrict.some((text) => !writings.some((writing) => writing.text === text)))
      throw new Error('unknown-writing-restriction')
  }
  let precedingPOS = []
  const senses = children(raw, 'sense').map((node, ordinal) => {
    validateChildren(node)
    const explicitPOS = values(node, 'pos')
    if (explicitPOS.length) precedingPOS = explicitPOS
    const sense = {
      ordinal,
      writingRestriction: values(node, 'stagk'),
      readingRestriction: values(node, 'stagr'),
      explicitPOS,
      effectivePOS: [...precedingPOS],
      field: values(node, 'field'),
      misc: values(node, 'misc'),
      dialect: values(node, 'dial'),
      info: values(node, 's_inf'),
      crossReferences: values(node, 'xref'),
      antonyms: values(node, 'ant'),
      loanSources: children(node, 'lsource').map((child) => ({
        text: child.text,
        language: child.attrs['xml:lang'] || 'eng',
        attrs: child.attrs
      })),
      glosses: children(node, 'gloss').map((child) => ({
        text: child.text,
        language: child.attrs['xml:lang'] || 'eng',
        attrs: child.attrs
      })),
      examples: children(node, 'example')
    }
    if (sense.writingRestriction.some((text) => !writings.some((writing) => writing.text === text)))
      throw new Error('unknown-sense-writing')
    if (sense.readingRestriction.some((text) => !readings.some((reading) => reading.text === text)))
      throw new Error('unknown-sense-reading')
    return sense
  })
  if (!senses.length) throw new Error('missing-sense')
  return { seq, writings, readings, senses, raw }
}

export function createReader(onEntry, { maxBytes = 256 * 1024 * 1024 } = {}) {
  // The parser never resolves DTD URLs. Only bounded literal internal entities
  // are accepted; entity codes and their display labels remain distinct.
  const parser = sax.parser(true, { strictEntities: true })
  const metadata = { entities: {}, created: null, entries: 0, bytes: 0 }
  const seen = new Set()
  const stack = []
  let rootSeen = false
  let entrySize = 0
  parser.onerror = (error) => {
    throw error
  }
  parser.ondoctype = (declaration) => {
    if (declaration.length > 128 * 1024) throw new Error('doctype-budget')
    const clean = declaration.replace(/<!--[\s\S]*?-->/g, '')
    if (
      !/^\s*JMdict(?:\s|\[|$)/.test(clean) ||
      /\b(?:SYSTEM|PUBLIC)\b|<!ENTITY\s+%|<!\[/.test(clean)
    )
      throw new Error('external-or-parameter-dtd-rejected')
    const declarations = [...clean.matchAll(/<!ENTITY\s+([A-Za-z][\w.-]*)\s+"([^"<&%]*)"\s*>/g)]
    if (
      declarations.length !== (clean.match(/<!ENTITY\b/g) || []).length ||
      declarations.length > 1000
    )
      throw new Error('unsupported-entity-declaration')
    for (const [, code, label] of declarations) {
      if (
        label.length > 512 ||
        (Object.hasOwn(metadata.entities, code) && metadata.entities[code] !== label) ||
        ['amp', 'lt', 'gt', 'quot', 'apos', '__proto__', 'constructor', 'prototype'].includes(code)
      )
        throw new Error('invalid-entity')
      if (Object.hasOwn(metadata.entities, code)) {
        metadata.identicalRepeatedEntities ||= []
        metadata.identicalRepeatedEntities.push(code)
      }
      metadata.entities[code] = label
      parser.ENTITIES[code] = code
    }
  }
  parser.oncomment = (comment) => {
    const date = comment.match(/JMdict created:\s*(\d{4}-\d{2}-\d{2})/)
    if (date) metadata.created = date[1]
  }
  parser.onopentag = (node) => {
    if (node.name === 'JMdict' && !rootSeen) {
      rootSeen = true
      return
    }
    if (!rootSeen) throw new Error('expected-jmdict-root')
    if (!stack.length && node.name !== 'entry') throw new Error('unexpected-root-child')
    if (stack.length >= 32) throw new Error('xml-depth-budget')
    const value = { name: node.name, attrs: { ...node.attributes }, text: '', children: [] }
    if (!stack.length) entrySize = 0
    else stack.at(-1).children.push(value)
    stack.push(value)
  }
  const text = (value) => {
    entrySize += value.length
    if (entrySize > 1024 * 1024) throw new Error('entry-budget')
    if (stack.length) stack.at(-1).text += value
    else if (value.trim()) throw new Error('text-outside-entry')
  }
  parser.ontext = text
  parser.oncdata = text
  parser.onclosetag = (name) => {
    if (name === 'JMdict') return
    const node = stack.pop()
    if (!node || node.name !== name) throw new Error('unbalanced-entry')
    if (name === 'entry') {
      const entry = normalizeEntry(node)
      if (seen.has(entry.seq)) throw new Error('duplicate-source-entry-id')
      seen.add(entry.seq)
      metadata.entries++
      onEntry(entry)
    }
  }
  return {
    metadata,
    write(chunk) {
      metadata.bytes += Buffer.byteLength(chunk)
      if (metadata.bytes > maxBytes) throw new Error('xml-size-budget')
      parser.write(chunk)
    },
    close() {
      parser.close()
      if (!rootSeen || stack.length) throw new Error('incomplete-document')
      return metadata
    }
  }
}

export function parseXML(xml) {
  const entries = []
  const reader = createReader((entry) => entries.push(entry))
  reader.write(xml)
  return { entries, metadata: reader.close() }
}

export function combinations(entry) {
  const result = []
  for (const reading of entry.readings) {
    const writings =
      reading.noKanji || !entry.writings.length
        ? [null]
        : entry.writings
            .filter(
              (writing) => !reading.restrict.length || reading.restrict.includes(writing.text)
            )
            .map((writing) => writing.text)
    for (const writing of writings) {
      for (const sense of entry.senses) {
        if (sense.writingRestriction.length && !sense.writingRestriction.includes(writing)) continue
        if (sense.readingRestriction.length && !sense.readingRestriction.includes(reading.text))
          continue
        result.push({
          entrySeq: entry.seq,
          writing,
          reading: reading.text,
          senseOrdinal: sense.ordinal
        })
      }
    }
  }
  return result
}

// Transaction-like staged in-memory model only; not a new database or importer.
export const emptyModel = () => ({
  activeVersion: null,
  versions: new Map(),
  sourceIds: new Map(),
  applicationEntries: new Map(),
  personal: { favorites: [], encounters: [], exercises: [], answers: [] }
})
export function install(model, version, entries) {
  const hash = digest(entries)
  if (model.versions.has(version)) {
    if (model.versions.get(version).hash !== hash) throw new Error('same-version-different-content')
    return
  }
  const staging = new Map()
  for (const entry of entries) {
    if (staging.has(entry.seq)) throw new Error('duplicate-source-entry-id')
    staging.set(entry.seq, structuredClone(entry))
  }
  const next = structuredClone(model)
  next.versions.set(version, { hash, entries: staging })
  for (const entry of staging.values()) {
    if (!next.sourceIds.has(entry.seq)) {
      const id = randomUUID()
      next.sourceIds.set(entry.seq, id)
      next.applicationEntries.set(id, { id, state: 'source-mapped' })
    }
  }
  next.activeVersion = version
  Object.assign(model, next)
}
export function find(model, { writing, reading }) {
  const matches = []
  for (const entry of model.versions.get(model.activeVersion).entries.values()) {
    const forms = combinations(entry).filter(
      (pair) => (!writing || pair.writing === writing) && (!reading || pair.reading === reading)
    )
    if (forms.length)
      matches.push({ applicationId: model.sourceIds.get(entry.seq), entrySeq: entry.seq, forms })
  }
  return {
    state: matches.length === 0 ? 'unmatched' : matches.length === 1 ? 'single-entry' : 'ambiguous',
    matches
  }
}
export function resolveSense(model, reference) {
  if (reference.source !== 'JMdict') throw new Error('unsupported-source')
  const entry = model.versions.get(reference.version)?.entries.get(reference.entrySeq)
  return entry?.senses[reference.senseOrdinal] || null
}
export function suggestSense(oldSense, newEntry) {
  const fingerprint = ({ ordinal, ...content }) => digest(content)
  const candidates = newEntry.senses
    .filter((sense) => fingerprint(sense) === fingerprint(oldSense))
    .map((sense) => sense.ordinal)
  return {
    state: candidates.length === 1 ? 'candidate' : candidates.length ? 'ambiguous' : 'unmatched',
    candidates
  }
}
