import type { AiConsultedSource, AiReaderPage } from '../../shared/contracts/ai'
import type { WordsApi } from '../../shared/contracts/words'
import type { NotesApi } from '../../shared/contracts/notes'
import type { DictionaryApi } from '../../shared/contracts/dictionary'
import type { ReviewApi } from '../../shared/contracts/review'
import type { LibraryApi } from '../../shared/contracts/library'
import { noteMarkdown } from '../modules/notes'
import { defaultNoteBudgets } from '../use-cases/note-operations'
import { htmlText, type ReadToolRequest } from '../modules/ai'

export interface LibraryToolResult {
  data: unknown
  sources: readonly AiConsultedSource[]
}
// `page`: the reader page sent with this question, if any (0118).
export type LibraryReader = (
  request: ReadToolRequest,
  page?: AiReaderPage
) => Promise<LibraryToolResult>

// 0118: the saved words answered "again" most often (read only).
export interface WeakWords {
  readonly saved: number
  readonly answered: number
  readonly words: readonly {
    readonly entryId: string
    readonly headword: string
    readonly reading: string
    readonly answers: number
    readonly again: number
    readonly lastReview: string
  }[]
  readonly truncated: boolean
}

const NOTE_TEXT_LIMIT = 20_000
const WEAK_LIMIT = 30
const characters = (text: string, limit: number) => Array.from(text).slice(0, limit).join('')

// Every tool only reads, through the modules' public interfaces: nothing here
// changes data, use times or holds (0106).
export function createLibraryTools(deps: {
  words: Pick<WordsApi, 'list' | 'detail'> & Partial<Pick<WordsApi, 'excerpts'>>
  notes: Pick<NotesApi, 'list' | 'read'>
  dictionary?: Pick<DictionaryApi, 'lookup' | 'analyze'>
  review?: Pick<ReviewApi, 'queue' | 'stats'> & { weak(limit: number): Promise<WeakWords | null> }
  library?: Pick<LibraryApi, 'current'>
}): LibraryReader {
  const unavailable = { data: { error: 'unavailable' }, sources: [] }
  return async (request, page) => {
    if (request.name === 'search_words') {
      const result = await deps.words.list(request.query)
      if (!result.ok) return { data: { error: result.code }, sources: [] }
      const matches = result.words.slice(0, 20)
      return {
        data: {
          words: matches.map((word) => ({
            entryId: word.entryId,
            headword: word.headword,
            reading: word.reading,
            meaning: word.gloss?.slice(0, 1000) ?? null
          })),
          truncated: result.words.length > 20
        },
        sources: matches.map((word) => ({ kind: 'word', id: word.entryId, title: word.headword }))
      }
    }
    if (request.name === 'get_word') {
      const result = await deps.words.detail(request.entryId)
      if (!result.ok || !result.word.saved) return { data: { error: 'not_found' }, sources: [] }
      const word = result.word
      return {
        data: {
          entryId: word.entryId,
          headword: word.headword,
          reading: word.reading,
          meanings:
            word.dictionary?.senses
              .slice(0, 10)
              .map((sense) => sense.glosses.slice(0, 10).map((text) => text.slice(0, 500))) ?? [],
          examples: word.examples.slice(0, 20).map((item) => ({
            exampleId: item.id,
            ja: item.ja,
            reading: item.reading,
            zh: item.zh
          })),
          truncated: word.examples.length > 20
        },
        sources: [{ kind: 'word', id: word.entryId, title: word.headword }]
      }
    }
    if (request.name === 'search_notes') {
      const result = await deps.notes.list(request.query)
      if (result.kind !== 'found') return { data: { error: result.reason }, sources: [] }
      const notes = result.notes.slice(0, 20)
      return {
        data: {
          notes: notes.map((note) => ({ noteId: note.noteId, title: note.title.slice(0, 200) })),
          truncated: result.truncated || result.notes.length > 20
        },
        sources: notes.map((note) => ({
          kind: 'note',
          id: note.noteId,
          title: note.title.slice(0, 200)
        }))
      }
    }
    if (request.name === 'read_note') {
      const result = await deps.notes.read(request.noteId)
      if (result.kind !== 'found') return { data: { error: 'not_found' }, sources: [] }
      // 0118: Markdown, so a rewrite can keep headings, lists, emphasis and tables.
      const markdown = noteMarkdown(result.note.bodyJson, defaultNoteBudgets.body)
      const truncated = !!markdown && Array.from(markdown.text).length > NOTE_TEXT_LIMIT
      return {
        data:
          markdown === null
            ? { error: 'unsupported_format' }
            : {
                noteId: result.note.noteId,
                title: result.note.title.slice(0, 200),
                markdown: characters(markdown.text, NOTE_TEXT_LIMIT),
                truncated,
                // False when the note has content Markdown cannot carry back
                // (files, note links, sources, web links, underline…) or was cut.
                rewritable: !markdown.lossy && !truncated
              },
        sources:
          markdown === null
            ? []
            : [{ kind: 'note', id: result.note.noteId, title: result.note.title.slice(0, 200) }]
      }
    }
    if (request.name === 'lookup_dictionary') {
      if (!deps.dictionary) return unavailable
      const result = await deps.dictionary.lookup(request.query)
      if (!result.ok) return { data: { error: 'lookup_failed' }, sources: [] }
      const label = characters(request.query, 100)
      const source = [{ kind: 'dictionary' as const, id: label, title: label }]
      return {
        data: {
          query: result.query,
          baseInstalled: result.packInstalled,
          forms: result.forms?.map((form) => form.text) ?? [],
          jmdict: result.entries.slice(0, 5).map((entry) => ({
            writings: entry.writings.slice(0, 5).map((item) => item.text),
            readings: entry.readings.slice(0, 5).map((item) => item.text),
            common: entry.common,
            senses: entry.senses.slice(0, 8).map((sense) => ({
              pos: sense.pos.slice(0, 4).map((label) => label.label),
              glosses: sense.glosses.slice(0, 8).map((text) => text.slice(0, 300))
            }))
          })),
          moreJmdict: result.more || result.entries.length > 5,
          imported: result.dictionaries.slice(0, 5).map((hits) => ({
            dictionary: hits.title.slice(0, 200),
            entries: hits.entries.slice(0, 3).map((entry) => {
              const plain = htmlText(entry.html, 2000)
              return { key: entry.key.slice(0, 200), text: plain.text, truncated: plain.truncated }
            })
          }))
        },
        sources: source
      }
    }
    if (request.name === 'analyze_japanese') {
      if (!deps.dictionary) return unavailable
      const result = await deps.dictionary.analyze(request.text)
      if (!result.ok) return { data: { error: result.code }, sources: [] }
      return {
        data: {
          tokens: result.tokens.slice(0, 400).map((token) => ({
            text: token.text,
            base: token.base,
            reading: token.reading,
            pos: token.pos
          })),
          truncated: result.tokens.length > 400
        },
        sources: [{ kind: 'analysis', id: 'analysis', title: characters(request.text, 30) }]
      }
    }
    if (request.name === 'review_overview') {
      if (!deps.review) return unavailable
      const [queue, stats, weak] = await Promise.all([
        deps.review.queue(),
        deps.review.stats(),
        deps.review.weak(WEAK_LIMIT)
      ])
      if (!queue.ok || !stats.ok || !weak) return { data: { error: 'unavailable' }, sources: [] }
      return {
        data: {
          savedWords: weak.saved,
          everAnswered: weak.answered,
          dueNow: queue.counts.due,
          newAvailable: queue.counts.newAvailable,
          reviewedToday: queue.counts.reviewedToday,
          newToday: queue.counts.newToday,
          newPerDay: queue.counts.newLimit,
          nextDue: queue.nextDue,
          lastSevenDays: stats.stats.days,
          todayRatings: {
            again: stats.stats.ratings[1],
            hard: stats.stats.ratings[2],
            good: stats.stats.ratings[3],
            easy: stats.stats.ratings[4]
          },
          mostForgotten: weak.words,
          moreForgotten: weak.truncated
        },
        sources: [{ kind: 'review', id: 'review', title: '' }]
      }
    }
    if (request.name === 'list_excerpts') {
      if (!deps.words.excerpts) return unavailable
      const result = await deps.words.excerpts()
      if (!result.ok) return { data: { error: result.code }, sources: [] }
      const query = request.query.trim()
      const found = result.excerpts
        .filter((item) => !query || item.text.includes(query))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      return {
        data: {
          excerpts: found.slice(0, 30).map((item) => ({
            text: characters(item.text, 1000),
            file: item.resourceName,
            page: 'page' in item.anchor ? item.anchor.page : null,
            createdAt: item.createdAt
          })),
          truncated: found.length > 30
        },
        sources: [{ kind: 'excerpts', id: 'excerpts', title: query }]
      }
    }
    if (request.name === 'list_library_files') {
      if (!deps.library) return unavailable
      const result = await deps.library.current()
      if (!result.ok || !result.library) return { data: { error: 'no_library' }, sources: [] }
      const query = request.query.trim().toLowerCase()
      const files = result.library.files.filter(
        (file) => !query || file.relativePath.toLowerCase().includes(query)
      )
      return {
        data: {
          files: files.slice(0, 100).map((file) => ({
            name: file.name,
            kind: file.kind,
            path: file.relativePath
          })),
          truncated: files.length > 100 || result.library.truncated
        },
        sources: [{ kind: 'library', id: 'library', title: result.library.name.slice(0, 200) }]
      }
    }
    if (!page) return { data: { error: 'no_page_open' }, sources: [] }
    return {
      data: {
        file: page.sourceName,
        page: page.page,
        ...(page.pageCount === undefined ? {} : { pageCount: page.pageCount }),
        text: page.text,
        empty: !page.text.trim()
      },
      sources: [
        {
          kind: 'page',
          id: `${page.assetId ?? 'page'}-${page.page}`,
          title: `${characters(page.sourceName, 200)} p.${page.page}`,
          ...(page.assetId ? { pdfLocation: { assetId: page.assetId, page: page.page } } : {})
        }
      ]
    }
  }
}
