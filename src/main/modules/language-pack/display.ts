import type { DictionaryEntry, DictionaryLabel } from '../../../shared/contracts/dictionary'
import type { JmdictEntry } from './jmdict'
import { isCommon } from './search'

// Turns a stored JMdict entry into the shape the dictionary page shows (0084).
// Entity codes (e.g. "v1") get their JMdict label; unknown codes keep the code.
export function toDictionaryEntry(
  entry: JmdictEntry,
  labels: Readonly<Record<string, string>>
): DictionaryEntry {
  const label = (code: string): DictionaryLabel => ({
    code,
    label: Object.hasOwn(labels, code) ? labels[code] : code
  })
  const writings = entry.writings.map((writing) => ({
    text: writing.text,
    common: isCommon(writing.priority),
    info: writing.info.map(label)
  }))
  const readings = entry.readings.map((reading) => ({
    text: reading.text,
    common: isCommon(reading.priority),
    info: reading.info.map(label),
    onlyFor: reading.restrict,
    noKanji: reading.noKanji
  }))
  return {
    sourceId: entry.seq,
    common: writings.some((item) => item.common) || readings.some((item) => item.common),
    writings,
    readings,
    senses: entry.senses.map((sense) => ({
      pos: sense.pos.map(label),
      misc: sense.misc.map(label),
      field: sense.field.map(label),
      dialect: sense.dialect.map(label),
      glosses: sense.glosses.filter((gloss) => gloss.language === 'eng').map((gloss) => gloss.text),
      info: sense.info,
      onlyFor: [...sense.writingRestriction, ...sense.readingRestriction],
      crossReferences: sense.crossReferences,
      antonyms: sense.antonyms,
      examples: sense.examples
        .map((example) => ({
          japanese: example.sentences.find((item) => item.language === 'jpn')?.text ?? '',
          english: example.sentences.find((item) => item.language === 'eng')?.text ?? ''
        }))
        .filter((example) => example.japanese)
    }))
  }
}
