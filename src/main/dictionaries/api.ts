import { foldKey, parseQuery } from '../modules/language-pack'
import type {
  DictionaryApi,
  DictionaryLookupResult,
  JapaneseAnalysis,
  DictionaryEntry
} from '../../shared/contracts/dictionary'
import { lookupForms, validAnalysisText } from '../modules/japanese'
import type { createLanguagePackService } from '../language-pack/service'
import type { DictionaryLibrary } from './service'

// The dictionary page's one entry point (0084/0085): the base language pack and
// the imported dictionaries. Imported dictionaries are also asked for the written
// forms and readings of the base pack's exact matches, so typing たべる also finds
// an entry keyed 食べる in a Japanese–Chinese dictionary.

const MAX_FORM_ENTRIES = 3
const MAX_KEYS = 8

export function createDictionaryApi(
  pack: Pick<ReturnType<typeof createLanguagePackService>, 'status' | 'install' | 'lookup'>,
  library: Pick<
    DictionaryLibrary,
    | 'lookup'
    | 'imported'
    | 'proposeImport'
    | 'confirmImport'
    | 'change'
    | 'purge'
    | 'style'
    | 'styleVersion'
    | 'saveStyle'
    | 'previewEntry'
    | 'importCss'
  >,
  analyze: (text: string) => Promise<JapaneseAnalysis> = async () => ({
    ok: false,
    code: 'unavailable'
  })
): DictionaryApi {
  return {
    analyze: (text) =>
      validAnalysisText(text)
        ? analyze(text).catch(() => ({ ok: false, code: 'unavailable' }))
        : Promise.resolve({ ok: false, code: 'invalid_text' }),
    status: () => pack.status(),
    install: () => pack.install(),
    imported: () => library.imported(),
    proposeImport: () => library.proposeImport(),
    confirmImport: (token, include) => library.confirmImport(token, include),
    change: (request) => library.change(request),
    purge: (id) => library.purge(id),
    style: (id) => library.style(id),
    styleVersion: (id, revision) => library.styleVersion(id, revision),
    saveStyle: (id, style, expectedRevision) => library.saveStyle(id, style, expectedRevision),
    previewEntry: (id, word) => library.previewEntry(id, word),
    importCss: () => library.importCss(),
    async lookup(query): Promise<DictionaryLookupResult> {
      const folded = parseQuery(query)
      if (!folded) return { ok: false, code: 'invalid_query' }
      const base = await pack.lookup(query)
      if (!base.ok && base.code !== 'not_installed') return base
      const original = base.ok ? base.entries : []
      const matches: NonNullable<
        Extract<DictionaryLookupResult, { ok: true }>['matches']
      >[number][] = []
      const exactMatch = (entry: DictionaryEntry, form: string) =>
        [...entry.writings, ...entry.readings].some(
          (value) => foldKey(value.text) === foldKey(form)
        )
      const originals = original.filter((entry) => exactMatch(entry, folded))
      const forms: { text: string; kind: 'original' | 'base' }[] = [
        { text: query.trim(), kind: 'original' }
      ]
      let analysisUnavailable = false
      const restored: DictionaryEntry[] = []
      if (
        !originals.length &&
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(query)
      ) {
        const analysis = await analyze(query.trim()).catch((): JapaneseAnalysis => ({
          ok: false,
          code: 'unavailable'
        }))
        analysisUnavailable = !analysis.ok
        if (analysis.ok)
          for (const form of lookupForms(query.trim(), analysis.tokens)) {
            // Imported dictionaries can use the tokenizer's lemma even when the
            // optional JMdict pack is absent or has no matching entry.
            forms.push({ text: form, kind: 'base' })
            const result = await pack.lookup(form)
            if (!result.ok) continue
            const precise = result.entries.filter((entry) => exactMatch(entry, form))
            if (precise.length) {
              for (const entry of precise) {
                restored.push(entry)
                matches.push({ sourceId: entry.sourceId, form, kind: 'base' })
              }
            }
          }
      }
      const all = new Map<number, DictionaryEntry>()
      for (const entry of [...originals, ...restored, ...original])
        if (!all.has(entry.sourceId)) all.set(entry.sourceId, entry)
      const entries = [...all.values()].slice(0, 40)
      for (const entry of original)
        if (!matches.some((match) => match.sourceId === entry.sourceId))
          matches.push({
            sourceId: entry.sourceId,
            form: query.trim(),
            kind: exactMatch(entry, folded)
              ? 'exact'
              : base.ok && base.glossIds?.includes(entry.sourceId)
                ? 'gloss'
                : 'prefix'
          })
      const keys = new Set<string>([query.normalize('NFKC').trim()])
      for (const form of forms) if (keys.size < MAX_KEYS) keys.add(form.text)
      const exact = entries
        .filter((entry) => forms.some((form) => exactMatch(entry, form.text)))
        .slice(0, MAX_FORM_ENTRIES)
      for (const entry of exact)
        for (const form of [...entry.writings, ...entry.readings])
          if (keys.size < MAX_KEYS) keys.add(form.text)
      const dictionaries = await library.lookup([...keys]).catch((error: unknown) => {
        console.error('Imported dictionary lookup failed', error)
        return []
      })
      return {
        ok: true,
        query: folded,
        entries,
        forms,
        matches: matches.filter((match) =>
          entries.some((entry) => entry.sourceId === match.sourceId)
        ),
        analysisUnavailable,
        englishIndexAvailable: base.ok ? base.englishIndexAvailable : undefined,
        more: all.size > 40 || (base.ok ? base.more : false),
        packInstalled: base.ok,
        dictionaries
      }
    }
  }
}
