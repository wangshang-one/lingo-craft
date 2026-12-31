/// <reference path="./sax.d.ts" />
import sax from 'sax'

// Streaming JMdict XML reader (0084), ported from the 2026-11-10 source-model
// experiment (tests/jmdict-model.mjs). It never fetches DTDs: only bounded literal
// internal entities are accepted, and entity codes (e.g. "v1") are kept apart from
// their labels. Every entry is checked before it is handed on.

export interface JmdictWriting {
  readonly text: string
  readonly info: readonly string[]
  readonly priority: readonly string[]
}
export interface JmdictReading {
  readonly text: string
  readonly noKanji: boolean
  readonly restrict: readonly string[]
  readonly info: readonly string[]
  readonly priority: readonly string[]
}
export interface JmdictExample {
  readonly text: string
  readonly sentences: readonly { readonly language: string; readonly text: string }[]
}
export interface JmdictSense {
  readonly writingRestriction: readonly string[]
  readonly readingRestriction: readonly string[]
  // Part of speech; a sense without its own inherits the previous one (JMdict rule).
  readonly pos: readonly string[]
  readonly field: readonly string[]
  readonly misc: readonly string[]
  readonly dialect: readonly string[]
  readonly info: readonly string[]
  readonly crossReferences: readonly string[]
  readonly antonyms: readonly string[]
  readonly loanSources: readonly { readonly text: string; readonly language: string }[]
  readonly glosses: readonly {
    readonly text: string
    readonly language: string
    readonly type?: string
  }[]
  readonly examples: readonly JmdictExample[]
}
export interface JmdictEntry {
  readonly seq: number
  readonly writings: readonly JmdictWriting[]
  readonly readings: readonly JmdictReading[]
  readonly senses: readonly JmdictSense[]
}
export interface JmdictMetadata {
  readonly entities: Readonly<Record<string, string>>
  readonly created: string | null
  readonly entries: number
  readonly chars: number
}

interface Node {
  readonly name: string
  readonly attrs: Record<string, string>
  text: string
  readonly children: Node[]
}

export const JMDICT_LIMITS = {
  // The 2026-11 English subset is about 63 MB (fewer characters) of XML.
  xmlChars: 512 * 1024 * 1024,
  entryChars: 1024 * 1024,
  depth: 32,
  doctypeChars: 128 * 1024,
  entities: 1000,
  entityLabel: 512
} as const

const ALLOWED: Record<string, readonly string[]> = {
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
  ],
  example: ['ex_srce', 'ex_text', 'ex_sent']
}

const children = (node: Node, name: string) => node.children.filter((child) => child.name === name)
const values = (node: Node, name: string) => children(node, name).map((child) => child.text.trim())
function one(node: Node, name: string): string {
  const found = values(node, name)
  if (found.length !== 1 || !found[0]) throw new Error(`expected-one-${name}`)
  return found[0]
}
function checkChildren(node: Node): void {
  const allowed = ALLOWED[node.name]
  if (allowed)
    for (const child of node.children)
      if (!allowed.includes(child.name))
        throw new Error(`unsupported-${node.name}-field:${child.name}`)
}

export function normalizeEntry(raw: Node): JmdictEntry {
  checkChildren(raw)
  const seqText = one(raw, 'ent_seq')
  const seq = Number(seqText)
  if (!/^\d{1,10}$/.test(seqText) || !Number.isSafeInteger(seq))
    throw new Error('invalid-source-entry-id')
  const writings = children(raw, 'k_ele').map((node) => {
    checkChildren(node)
    return {
      text: one(node, 'keb'),
      info: values(node, 'ke_inf'),
      priority: values(node, 'ke_pri')
    }
  })
  const readings = children(raw, 'r_ele').map((node) => {
    checkChildren(node)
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
  let previousPos: string[] = []
  const senses = children(raw, 'sense').map((node): JmdictSense => {
    checkChildren(node)
    const explicit = values(node, 'pos')
    if (explicit.length) previousPos = explicit
    const sense: JmdictSense = {
      writingRestriction: values(node, 'stagk'),
      readingRestriction: values(node, 'stagr'),
      pos: [...previousPos],
      field: values(node, 'field'),
      misc: values(node, 'misc'),
      dialect: values(node, 'dial'),
      info: values(node, 's_inf'),
      crossReferences: values(node, 'xref'),
      antonyms: values(node, 'ant'),
      loanSources: children(node, 'lsource').map((child) => ({
        text: child.text.trim(),
        language: child.attrs['xml:lang'] || 'eng'
      })),
      glosses: children(node, 'gloss').map((child) => ({
        text: child.text.trim(),
        language: child.attrs['xml:lang'] || 'eng',
        ...(child.attrs.g_type ? { type: child.attrs.g_type } : {})
      })),
      examples: children(node, 'example').map((example) => {
        checkChildren(example)
        return {
          text: values(example, 'ex_text')[0] ?? '',
          sentences: children(example, 'ex_sent').map((sentence) => ({
            language: sentence.attrs['xml:lang'] || 'jpn',
            text: sentence.text.trim()
          }))
        }
      })
    }
    if (sense.writingRestriction.some((text) => !writings.some((writing) => writing.text === text)))
      throw new Error('unknown-sense-writing')
    if (sense.readingRestriction.some((text) => !readings.some((reading) => reading.text === text)))
      throw new Error('unknown-sense-reading')
    return sense
  })
  if (!senses.length) throw new Error('missing-sense')
  return { seq, writings, readings, senses }
}

// Feed the XML text in chunks; `onEntry` receives each checked entry in order.
export function createJmdictReader(onEntry: (entry: JmdictEntry) => void) {
  const parser = sax.parser(true, { strictEntities: true })
  const entities: Record<string, string> = {}
  const metadata = { created: null as string | null, entries: 0, chars: 0 }
  const seen = new Set<number>()
  const stack: Node[] = []
  let rootSeen = false
  let entryChars = 0
  parser.onerror = (error) => {
    throw error
  }
  parser.ondoctype = (declaration) => {
    if (declaration.length > JMDICT_LIMITS.doctypeChars) throw new Error('doctype-budget')
    const clean = declaration.replace(/<!--[\s\S]*?-->/g, '')
    if (
      !/^\s*JMdict(?:\s|\[|$)/.test(clean) ||
      /\b(?:SYSTEM|PUBLIC)\b|<!ENTITY\s+%|<!\[/.test(clean)
    )
      throw new Error('external-or-parameter-dtd-rejected')
    const declarations = [...clean.matchAll(/<!ENTITY\s+([A-Za-z][\w.-]*)\s+"([^"<&%]*)"\s*>/g)]
    if (
      declarations.length !== (clean.match(/<!ENTITY\b/g) ?? []).length ||
      declarations.length > JMDICT_LIMITS.entities
    )
      throw new Error('unsupported-entity-declaration')
    for (const [, code, label] of declarations) {
      if (
        label.length > JMDICT_LIMITS.entityLabel ||
        (Object.hasOwn(entities, code) && entities[code] !== label) ||
        ['amp', 'lt', 'gt', 'quot', 'apos', '__proto__', 'constructor', 'prototype'].includes(code)
      )
        throw new Error('invalid-entity')
      entities[code] = label
      // The entity expands to its code; labels are looked up separately.
      parser.ENTITIES[code] = code
    }
  }
  parser.oncomment = (comment) => {
    const date = comment.match(/JMdict created:\s*(\d{4}-\d{2}-\d{2})/)
    if (date) metadata.created = date[1]
  }
  parser.onopentag = (tag) => {
    if (tag.name === 'JMdict' && !rootSeen) {
      rootSeen = true
      return
    }
    if (!rootSeen) throw new Error('expected-jmdict-root')
    if (!stack.length && tag.name !== 'entry') throw new Error('unexpected-root-child')
    if (stack.length >= JMDICT_LIMITS.depth) throw new Error('xml-depth-budget')
    const attrs: Record<string, string> = {}
    for (const [key, value] of Object.entries(tag.attributes)) attrs[key] = String(value)
    const node: Node = { name: tag.name, attrs, text: '', children: [] }
    if (!stack.length) entryChars = 0
    else stack[stack.length - 1].children.push(node)
    stack.push(node)
  }
  const text = (value: string) => {
    entryChars += value.length
    if (entryChars > JMDICT_LIMITS.entryChars) throw new Error('entry-budget')
    if (stack.length) stack[stack.length - 1].text += value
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
    write(chunk: string): void {
      metadata.chars += chunk.length
      if (metadata.chars > JMDICT_LIMITS.xmlChars) throw new Error('xml-size-budget')
      parser.write(chunk)
    },
    close(): JmdictMetadata {
      parser.close()
      if (!rootSeen || stack.length) throw new Error('incomplete-document')
      return { ...metadata, entities: { ...entities } }
    }
  }
}
