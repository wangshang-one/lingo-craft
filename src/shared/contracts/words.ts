import type { DictionaryEntry } from './dictionary'
import type { ReaderAnchor } from './reader'

// Saved words and excerpts (0086, design 0061). A language entry is the app's own
// identity for a word, mapped to its JMdict entry when there is one. Saving a
// word, keeping an excerpt and meeting a word in an excerpt are separate records.

export const wordsChannels = {
  list: 'words:list',
  save: 'words:save',
  unsave: 'words:unsave',
  restore: 'words:restore',
  detail: 'words:detail',
  saveExcerpt: 'words:save-excerpt',
  excerpts: 'words:excerpts',
  savedSources: 'words:saved-sources',
  exampleTarget: 'words:example-target',
  saveExamples: 'words:save-examples',
  deleteExample: 'words:delete-example',
  requestOutcome: 'words:request-outcome'
} as const

// Where an entry comes from. `packDigest` fixes the JMdict version it was read
// from; the JMdict number stays the same across versions.
export interface EntrySource {
  readonly kind: 'jmdict'
  readonly sourceId: number
  readonly packDigest: string
}

export interface ExcerptInput {
  readonly resourceId: string
  readonly assetId: string
  // Size of the file when the excerpt was taken: the version check (0083).
  readonly assetSize: number
  // A text selection in a PDF; the selected text is part of the anchor.
  readonly anchor: Extract<ReaderAnchor, { kind: 'pdf-text' }>
}

export interface WordSaveRequest {
  // Chosen by the page once per user action; retrying with it never duplicates.
  readonly requestId: string
  readonly entry: {
    readonly language: 'ja'
    readonly headword: string
    readonly reading: string
    // Null: not matched to the base pack yet (kept as its own entry).
    readonly source: EntrySource | null
  }
  // Where the word was met, when saved from the reader.
  readonly excerpt?: ExcerptInput
}

export type WordsProblem =
  'database_unavailable' | 'invalid_request' | 'not_found' | 'record_newer' | 'failed'

export type ExampleTarget =
  | { readonly kind: 'entry'; readonly entryId: string }
  | { readonly kind: 'dictionary'; readonly entry: WordSaveRequest['entry'] }

export interface WordExample {
  readonly id: string
  readonly entryId: string
  readonly ja: string
  readonly reading: string | null
  readonly zh: string | null
  readonly source: 'ai' | 'user'
  readonly model: string | null
  readonly edited: boolean
  readonly createdAt: string
}

export type ExampleTargetResult =
  | {
      readonly ok: true
      readonly entryId: string
      readonly headword: string
      readonly reading: string
      readonly saved: boolean
      readonly examples: readonly WordExample[]
    }
  | { readonly ok: false; readonly code: WordsProblem }

export interface ExampleSaveRequest {
  // Fixed for the lifetime of a confirmation card, including lost-reply retries.
  readonly requestId: string
  readonly target: ExampleTarget
  readonly addToWords: boolean
  readonly model: string
  readonly examples: readonly {
    readonly ja: string
    readonly reading: string | null
    readonly zh: string | null
    readonly edited: boolean
  }[]
}

export type ExampleSaveResult =
  | {
      readonly ok: true
      readonly entryId: string
      readonly exampleIds: readonly string[]
      readonly savedCount: number
      readonly duplicateCount: number
    }
  | { readonly ok: false; readonly code: WordsProblem | 'request_conflict' }

export type WordSaveResult =
  | { readonly ok: true; readonly entryId: string }
  | { readonly ok: false; readonly code: WordsProblem }

export interface SavedWord {
  readonly entryId: string
  readonly headword: string
  readonly reading: string
  readonly source: EntrySource | null
  readonly savedAt: string
  readonly encounters: number
  // First English meaning from the installed base pack, when available.
  readonly gloss: string | null
}

export interface ExcerptView {
  readonly excerptId: string
  readonly text: string
  readonly createdAt: string
  readonly anchor: ReaderAnchor
  readonly resourceId: string
  readonly assetId: string
  // From the registration, when the resource is known on this computer.
  readonly resourceName: string | null
  // False when the file's size differs from when the excerpt was taken.
  readonly sameVersion: boolean | null
}

export interface WordDetail {
  readonly entryId: string
  readonly headword: string
  readonly reading: string
  readonly source: EntrySource | null
  readonly saved: boolean
  // The base pack's entry, when installed and mapped.
  readonly dictionary: DictionaryEntry | null
  readonly encounters: readonly (ExcerptView & { readonly encounterId: string })[]
  readonly examples: readonly WordExample[]
}

export type WordsListResult =
  | { readonly ok: true; readonly words: readonly SavedWord[] }
  | { readonly ok: false; readonly code: WordsProblem }

export type WordDetailResult =
  | { readonly ok: true; readonly word: WordDetail }
  | { readonly ok: false; readonly code: WordsProblem }

export type ExcerptsResult =
  | { readonly ok: true; readonly excerpts: readonly ExcerptView[] }
  | { readonly ok: false; readonly code: WordsProblem }

export type WordsActionResult =
  { readonly ok: true } | { readonly ok: false; readonly code: WordsProblem }

// A11: an earlier write found by its fixed request ID. `unknown` when the
// library cannot tell (e.g. a dictionary word saved, then removed from the list).
export type WordsRequestLookup =
  | { readonly kind: 'save'; readonly requestId: string; readonly sourceId: number | null }
  | { readonly kind: 'examples'; readonly requestId: string }
export type WordsRequestOutcome =
  | { readonly ok: true; readonly outcome: 'applied' | 'not_applied' | 'unknown' }
  | { readonly ok: false; readonly code: WordsProblem }

export interface WordsApi {
  exampleTarget(target: ExampleTarget): Promise<ExampleTargetResult>
  saveExamples(request: ExampleSaveRequest): Promise<ExampleSaveResult>
  deleteExample(id: string): Promise<WordsActionResult>
  // A11: read only; never writes or changes what it looks up.
  requestOutcome(lookup: WordsRequestLookup): Promise<WordsRequestOutcome>
  list(query?: string): Promise<WordsListResult>
  save(request: WordSaveRequest): Promise<WordSaveResult>
  // Removes from the word list; the entry and its encounters stay.
  unsave(entryId: string): Promise<WordsActionResult>
  // 0118: puts a removed word back in the list (the same entry and its records).
  restore(entryId: string): Promise<WordsActionResult>
  detail(entryId: string): Promise<WordDetailResult>
  saveExcerpt(requestId: string, excerpt: ExcerptInput): Promise<WordsActionResult>
  excerpts(): Promise<ExcerptsResult>
  // Which of these JMdict numbers are in the word list, with their entry IDs.
  savedSources(
    sourceIds: readonly number[]
  ): Promise<readonly { readonly sourceId: number; readonly entryId: string }[]>
}
