// Dictionary lookup on the base language pack (0084). The pack (JMdict, English
// glosses) is downloaded from the official EDRDG address on request, converted on
// this computer into a read-only lookup file, and is not synced.

export const dictionaryChannels = {
  status: 'dictionary:status',
  install: 'dictionary:install',
  lookup: 'dictionary:lookup',
  analyze: 'dictionary:analyze',
  imported: 'dictionary:imported',
  proposeImport: 'dictionary:propose-import',
  confirmImport: 'dictionary:confirm-import',
  change: 'dictionary:change',
  purge: 'dictionary:purge',
  style: 'dictionary:style',
  styleVersion: 'dictionary:style-version',
  saveStyle: 'dictionary:save-style',
  previewEntry: 'dictionary:preview-entry',
  importCss: 'dictionary:import-css'
} as const

// Imported MDict dictionaries (0085). Their files are copied into the source
// folder (Lingo Craft/<library>/dictionaries/<dictionary>/), so a cloud drive brings them to the other
// computers; the record that names them syncs. Entry HTML is shown in an isolated
// frame and may load only that dictionary's own files:
// `lingo-asset://dict/<dictionaryId>/<path>`.
export const dictionaryResourceBase = (dictionaryId: string) =>
  `lingo-asset://dict/${encodeURIComponent(dictionaryId)}/`

export interface ImportedDictionary {
  readonly id: string
  readonly title: string
  readonly files: readonly {
    readonly name: string
    readonly role: 'mdx' | 'mdd' | 'css'
    readonly size: number
  }[]
  // False while the cloud drive has not brought all files to this computer yet,
  // or when no source folder is chosen.
  readonly available: boolean
  // D2 (0108): looked up only when enabled and not in the recycle bin.
  readonly enabled: boolean
  // When it was moved to the recycle bin; null when it is not there.
  readonly trashedAt: string | null
  // Revision of the saved display style; null when none (0108).
  readonly styleRevision: string | null
}

export type ImportedDictionaries =
  // In lookup order (0108); dictionaries in the recycle bin (trashedAt set) are in
  // the same list, in the same order.
  | { readonly ok: true; readonly dictionaries: readonly ImportedDictionary[] }
  | { readonly ok: false; readonly code: 'database_unavailable' }

export type DictionaryImportProblem =
  | 'database_unavailable'
  | 'no_library'
  | 'not_mdx'
  | 'protected'
  | 'unsupported'
  | 'unreadable'
  | 'record_newer'
  | 'duplicate'
  // The same main file is a dictionary in the recycle bin (0108).
  | 'in_trash'
  // MAX 200 dictionaries, recycle bin included (0108).
  | 'too_many'
  | 'expired'
  | 'copy_failed'

export type DictionaryImportProposal =
  | {
      readonly ok: true
      // Refers to the chosen files on the host; the page never sees their paths.
      readonly token: string
      readonly title: string
      readonly description: string
      readonly entries: number
      readonly mdx: { readonly name: string; readonly size: number }
      // Same-folder files that may belong to it; `usable` false when unreadable.
      readonly companions: readonly {
        readonly name: string
        readonly role: 'mdd' | 'css'
        readonly size: number
        readonly usable: boolean
      }[]
    }
  | { readonly ok: false; readonly code: DictionaryImportProblem | 'cancelled' }

export type DictionaryImportResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: DictionaryImportProblem }

// Organizing imported dictionaries (0108). A change that would not alter anything
// is accepted and writes nothing.
export type DictionaryChangeRequest =
  | { readonly kind: 'rename'; readonly id: string; readonly title: string }
  | { readonly kind: 'enable'; readonly id: string; readonly enabled: boolean }
  | { readonly kind: 'move'; readonly id: string; readonly direction: 'up' | 'down' }
  | { readonly kind: 'trash'; readonly id: string }
  | { readonly kind: 'restore'; readonly id: string }

export type DictionaryChangeResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code:
        | 'database_unavailable'
        | 'record_newer'
        | 'invalid_request'
        | 'not_found'
        // Enabling or moving needs it out of the recycle bin first.
        | 'in_trash'
        | 'failed'
    }

// Permanent deletion from the recycle bin (0108). `filesKept`: files of this
// dictionary that could not be removed now (they stay in the source folder).
export type DictionaryPurgeResult =
  | { readonly ok: true; readonly filesKept: number }
  | {
      readonly ok: false
      readonly code:
        | 'database_unavailable'
        | 'record_newer'
        | 'invalid_request'
        | 'not_found'
        | 'not_in_trash'
        | 'no_library'
        | 'failed'
    }

// How one imported dictionary's entries are shown (0058, 0108). Only the listed
// values are accepted; null means "leave as the dictionary has it".
//   original: the dictionary's own CSS, white page; everything else is kept but unused.
//   adjusted: the dictionary's CSS plus the adjustments below.
//   custom:   adjusted, plus the user's CSS; the dictionary's CSS can be left out.
export type DictionaryStyleMode = 'original' | 'adjusted' | 'custom'

export interface DictionaryStyle {
  readonly mode: DictionaryStyleMode
  readonly fontFamily: 'dictionary' | 'sans' | 'serif'
  // Whole entry scaled, in percent (also scales sizes the dictionary fixes in px).
  readonly fontScale: number
  readonly lineHeight: number | null
  // Widest the entry text may be, in CSS px.
  readonly contentWidth: number | null
  // Space above and below paragraphs, in em.
  readonly paragraphSpacing: number | null
  // Tallest an image may be, in CSS px.
  readonly imageMaxHeight: number | null
  // 'theme': follows the app; in dark mode colours are inverted (images kept).
  readonly colors: 'light' | 'theme'
  // User CSS, at most DICTIONARY_CSS_LIMIT bytes (UTF-8). Used in custom mode.
  readonly css: string
  // Custom mode: the dictionary's own CSS files are not loaded.
  readonly replaceOriginal: boolean
}

export const DICTIONARY_CSS_LIMIT = 64 * 1024

export const DICTIONARY_STYLE_CHOICES = {
  fontScale: [80, 90, 100, 110, 125, 150, 175, 200],
  lineHeight: [1.3, 1.5, 1.7, 2],
  contentWidth: [480, 640, 800, 960],
  paragraphSpacing: [0, 0.5, 1, 1.5],
  imageMaxHeight: [120, 240, 400, 600]
} as const

export const DEFAULT_DICTIONARY_STYLE: DictionaryStyle = {
  mode: 'original',
  fontFamily: 'dictionary',
  fontScale: 100,
  lineHeight: null,
  contentWidth: null,
  paragraphSpacing: null,
  imageMaxHeight: null,
  colors: 'light',
  css: '',
  replaceOriginal: false
}

export type DictionaryStyleProblem =
  | 'database_unavailable'
  | 'record_newer'
  | 'invalid_request'
  | 'not_found'
  // Saved elsewhere (another window or computer) since the editor loaded it.
  | 'changed'
  | 'failed'

export type DictionaryStyleState =
  | {
      readonly ok: true
      readonly style: DictionaryStyle
      // Revision of the saved style; null when never saved (the default applies).
      readonly revision: string | null
      // Earlier saves on this computer, newest first (at most 20).
      readonly versions: readonly { readonly revision: string; readonly savedAt: string }[]
    }
  | { readonly ok: false; readonly code: DictionaryStyleProblem }

export type DictionaryStyleSaveResult =
  | { readonly ok: true; readonly revision: string }
  | { readonly ok: false; readonly code: DictionaryStyleProblem }

export type DictionaryStyleVersion =
  | { readonly ok: true; readonly style: DictionaryStyle }
  | { readonly ok: false; readonly code: DictionaryStyleProblem }

// One entry for the style preview: the word asked for, else the first entry.
export type DictionaryPreviewEntry =
  | {
      readonly ok: true
      readonly entry: DictionaryHtmlEntry | null
      readonly styles: readonly string[]
    }
  | { readonly ok: false; readonly code: 'database_unavailable' | 'not_found' | 'unavailable' }

// The page gets the text of a CSS file the user picked, never its path.
export type DictionaryCssImport =
  | { readonly ok: true; readonly css: string; readonly name: string }
  | { readonly ok: false; readonly code: 'cancelled' | 'too_large' | 'unreadable' }

export interface DictionaryHtmlEntry {
  readonly key: string
  readonly html: string
}

export interface DictionaryHits {
  readonly id: string
  readonly title: string
  readonly entries: readonly DictionaryHtmlEntry[]
  // CSS files of the package, by name (loaded from the dictionary's address).
  readonly styles: readonly string[]
  // The saved display style (0108); null shows the dictionary as it is.
  readonly style: DictionaryStyle | null
  readonly problem?: string
}

export interface DictionaryPackInfo {
  readonly name: 'JMdict'
  // Creation date written in the source file (YYYY-MM-DD), if present.
  readonly created: string | null
  readonly entries: number
  readonly installedAt: string
  // SHA-256 of the downloaded file; identifies the exact source version.
  readonly sourceDigest: string
}

export type DictionaryTaskStage = 'download' | 'build' | 'activate'

export interface DictionaryTask {
  readonly id: string
  readonly state: 'running' | 'succeeded' | 'failed'
  readonly stage: DictionaryTaskStage
  // Bytes downloaded so far / expected, and entries converted so far.
  readonly progress: {
    readonly bytes?: number
    readonly totalBytes?: number
    readonly entries?: number
  }
  readonly error?: 'network' | 'too_large' | 'invalid_source' | 'storage' | 'interrupted'
  // True when the installed pack already matched the downloaded file.
  readonly unchanged?: boolean
}

export interface DictionaryStatus {
  // Installing needs the local database (task record); lookups do not.
  readonly canInstall: boolean
  readonly pack: DictionaryPackInfo | null
  readonly task: DictionaryTask | null
}

export interface DictionaryLabel {
  readonly code: string
  readonly label: string
}

export interface DictionarySense {
  readonly pos: readonly DictionaryLabel[]
  readonly misc: readonly DictionaryLabel[]
  readonly field: readonly DictionaryLabel[]
  readonly dialect: readonly DictionaryLabel[]
  readonly glosses: readonly string[]
  readonly info: readonly string[]
  // Applies only to these written forms / readings when not empty.
  readonly onlyFor: readonly string[]
  readonly crossReferences: readonly string[]
  readonly antonyms: readonly string[]
  readonly examples: readonly { readonly japanese: string; readonly english: string }[]
}

export interface DictionaryEntry {
  // JMdict entry number, meaningful only together with the pack version.
  readonly sourceId: number
  readonly common: boolean
  readonly writings: readonly {
    readonly text: string
    readonly common: boolean
    readonly info: readonly DictionaryLabel[]
  }[]
  readonly readings: readonly {
    readonly text: string
    readonly common: boolean
    readonly info: readonly DictionaryLabel[]
    // Written forms this reading belongs to; empty means all of them.
    readonly onlyFor: readonly string[]
    readonly noKanji: boolean
  }[]
  readonly senses: readonly DictionarySense[]
}

export type DictionaryLookupResult =
  | {
      readonly ok: true
      readonly query: string
      // Exact matches first, then entries starting with the query. Empty when the
      // base pack is not installed.
      readonly entries: readonly DictionaryEntry[]
      readonly more: boolean
      readonly packInstalled: boolean
      // Imported dictionaries that have entries for the query or its base-pack forms.
      readonly dictionaries: readonly DictionaryHits[]
      readonly forms?: readonly { readonly text: string; readonly kind: 'original' | 'base' }[]
      readonly analysisUnavailable?: boolean
      readonly englishIndexAvailable?: boolean
      readonly matches?: readonly {
        readonly sourceId: number
        readonly form: string
        readonly kind: 'exact' | 'base' | 'prefix' | 'gloss'
      }[]
    }
  | { readonly ok: false; readonly code: 'not_installed' | 'invalid_query' | 'failed' }

export interface DictionaryApi {
  analyze(text: string): Promise<JapaneseAnalysis>
  status(): Promise<DictionaryStatus>
  install(): Promise<DictionaryStatus>
  lookup(query: string): Promise<DictionaryLookupResult>
  imported(): Promise<ImportedDictionaries>
  proposeImport(): Promise<DictionaryImportProposal>
  // `include`: names of the offered companion files to import with the MDX.
  confirmImport(token: string, include: readonly string[]): Promise<DictionaryImportResult>
  change(request: DictionaryChangeRequest): Promise<DictionaryChangeResult>
  purge(id: string): Promise<DictionaryPurgeResult>
  // Display style (0108).
  style(id: string): Promise<DictionaryStyleState>
  styleVersion(id: string, revision: string): Promise<DictionaryStyleVersion>
  // `expectedRevision`: the revision the editor loaded (null when none was saved).
  saveStyle(
    id: string,
    style: DictionaryStyle,
    expectedRevision: string | null
  ): Promise<DictionaryStyleSaveResult>
  previewEntry(id: string, word: string): Promise<DictionaryPreviewEntry>
  importCss(): Promise<DictionaryCssImport>
}

// Original UTF-16 offsets, never normalized offsets. Learning units can group
// adjacent morphemes, while keeping their original text and dictionary form.
export interface JapaneseToken {
  readonly text: string
  readonly base: string
  readonly reading: string | null
  readonly pos: string
  readonly start: number
  readonly end: number
  readonly known: boolean
  readonly forms: readonly string[]
}
export type JapaneseAnalysis =
  | { readonly ok: true; readonly text: string; readonly tokens: readonly JapaneseToken[] }
  | { readonly ok: false; readonly code: 'invalid_text' | 'unavailable' | 'busy' }
export interface DictionaryReadingContext {
  readonly text: string
  readonly excerpt?: import('./words').ExcerptInput
  readonly sourceName?: string
}
export type OpenDictionary = (context: DictionaryReadingContext) => void
