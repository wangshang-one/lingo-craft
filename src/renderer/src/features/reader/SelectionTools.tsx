import { useEffect, useState } from 'react'
import { BookmarkPlus, BookOpen, Search, Star, X } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/ui/popover'
import type { DictionaryEntry } from '../../../../shared/contracts/dictionary'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'
import type { ExcerptInput } from '../../../../shared/contracts/words'
import type { AskAssistant } from '../../../../shared/contracts/ai'
import type { OpenDictionary } from '../../../../shared/contracts/dictionary'
import type { ReadingSpeech } from './speech'

type TextAnchor = Extract<ReaderAnchor, { kind: 'pdf-text' }>

const LOOKUP_ENTRIES = 5

export interface ReaderSource {
  readonly resourceId: string
  readonly assetId: string
  readonly size: number
  readonly name?: string
}

type Lookup =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'entries'
      // Base-pack entries (empty without the pack) and imported dictionaries
      // that have the word; those are read in full on the Dictionary page.
      readonly entries: readonly DictionaryEntry[]
      readonly packDigest: string | null
      readonly imported: readonly string[]
    }
  | { readonly kind: 'no_pack' }
  | { readonly kind: 'failed' }

// Tools for a text selection in the PDF (0086): look the text up in the base pack
// and add a word together with where it was met, or keep the text as an excerpt.
export function SelectionTools({
  anchor,
  source,
  left,
  top,
  onClose,
  askAssistant,
  openDictionary,
  readingSpeech,
  lookUp = false
}: {
  anchor: TextAnchor
  source: ReaderSource
  left: number
  top: number
  onClose(): void
  askAssistant?: AskAssistant
  openDictionary?: OpenDictionary
  readingSpeech?: ReadingSpeech
  // 0116: show the lookup at once (a clicked word).
  lookUp?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const excerpt: ExcerptInput = {
    resourceId: source.resourceId,
    assetId: source.assetId,
    assetSize: source.size,
    anchor
  }

  useEffect(() => {
    if (lookUp) void find()
  }, [])

  async function find(): Promise<void> {
    setLookup({ kind: 'loading' })
    try {
      const [status, result] = await Promise.all([
        window.dictionary.status(),
        window.dictionary.lookup(anchor.text.slice(0, 64))
      ])
      const imported = result.ok
        ? result.dictionaries.filter((hits) => hits.entries.length > 0).map((hits) => hits.title)
        : []
      if (!status.pack && !imported.length) return setLookup({ kind: 'no_pack' })
      setLookup(
        result.ok
          ? {
              kind: 'entries',
              entries: result.entries.slice(0, LOOKUP_ENTRIES),
              packDigest: status.pack?.sourceDigest ?? null,
              imported
            }
          : { kind: 'failed' }
      )
    } catch {
      setLookup({ kind: 'failed' })
    }
  }

  async function act(action: () => Promise<{ ok: boolean }>, done: string): Promise<void> {
    setBusy(true)
    try {
      const result = await action()
      setNotice(
        result.ok
          ? done
          : 'code' in result && result.code === 'record_newer'
            ? t('recordNewer')
            : t('selectionFailed')
      )
    } catch {
      setNotice(t('selectionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const saveWord = (entry: DictionaryEntry, packDigest: string) =>
    act(
      () =>
        window.words.save({
          requestId: crypto.randomUUID(),
          entry: {
            language: 'ja',
            headword: entry.writings[0]?.text ?? entry.readings[0].text,
            reading: entry.readings[0].text,
            source: { kind: 'jmdict', sourceId: entry.sourceId, packDigest }
          },
          excerpt
        }),
      t('selectionWordSaved', { word: entry.writings[0]?.text ?? entry.readings[0].text })
    )

  return (
    // shadcn/ui Popover (0092) anchored where the selection ends. The reader still
    // decides when the tools close (a new selection, Escape or the close button),
    // so outside clicks and focus moves are left to it.
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span className="pointer-events-none absolute size-0" style={{ left, top }} />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={0}
        collisionPadding={8}
        className="w-80 max-w-[calc(100vw-2rem)] p-2"
        aria-label={t('selectionTools')}
        data-selection-tools
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        // Keep the selection while clicking inside the tools.
        onMouseDown={(event) => event.preventDefault()}
      >
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void find()}
            disabled={busy}
            data-selection-lookup
          >
            <Search aria-hidden="true" />
            {t('selectionLookup')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void find()}
            data-selection-add-word
          >
            <Star aria-hidden="true" />
            {t('saveWord')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(
                () => window.words.saveExcerpt(crypto.randomUUID(), excerpt),
                t('selectionExcerptSaved')
              )
            }
            data-selection-excerpt
          >
            <BookmarkPlus aria-hidden="true" />
            {t('selectionKeep')}
          </Button>
          <Button
            className="ml-auto"
            size="icon-xs"
            variant="ghost"
            aria-label={t('close')}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        {readingSpeech && (
          <div className="border-t pt-2" data-selection-speech>
            {readingSpeech({
              text: anchor.text,
              source: {
                resourceId: source.resourceId,
                assetId: source.assetId,
                assetSize: source.size,
                anchor,
                ...(source.name ? { name: source.name } : {})
              }
            })}
          </div>
        )}
        {askAssistant && (
          <div className="flex gap-1 border-t pt-1">
            {(['explain', 'analyze'] as const).map((purpose) => (
              <Button
                key={purpose}
                size="xs"
                variant="ghost"
                data-selection-ai={purpose}
                onClick={() => {
                  askAssistant(purpose, {
                    id: crypto.randomUUID(),
                    kind: 'selection',
                    text: anchor.text,
                    sourceName: source.name,
                    page: anchor.page,
                    anchor,
                    source: {
                      resourceId: source.resourceId,
                      assetId: source.assetId,
                      assetSize: source.size
                    }
                  })
                  onClose()
                }}
              >
                {t(purpose === 'explain' ? 'assistantExplain' : 'assistantAnalyze')}
              </Button>
            ))}
          </div>
        )}
        {lookup?.kind === 'loading' && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('readerLoading')}</p>
        )}
        {lookup?.kind === 'no_pack' && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('selectionNoPack')}</p>
        )}
        {lookup?.kind === 'failed' && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('dictionaryLookupFailed')}</p>
        )}
        {lookup?.kind === 'entries' && lookup.entries.length === 0 && !lookup.imported.length && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('dictionaryNoResults')}</p>
        )}
        {lookup?.kind === 'entries' && lookup.entries.length > 0 && (
          <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto" data-selection-results>
            {lookup.entries.map((entry) => (
              <li
                key={entry.sourceId}
                className="flex items-start gap-2 rounded-md px-2 py-1 hover:bg-muted/60"
              >
                <div className="min-w-0 flex-1 text-sm">
                  <span className="font-medium" lang="ja">
                    {entry.writings[0]?.text ?? entry.readings[0].text}
                  </span>
                  <span className="ml-2 text-muted-foreground" lang="ja">
                    {entry.readings[0].text}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground" lang="en">
                    {entry.senses[0]?.glosses.join('; ')}
                  </span>
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t('saveWord')}
                  disabled={busy}
                  onClick={() => lookup.packDigest && void saveWord(entry, lookup.packDigest)}
                  data-selection-save={entry.sourceId}
                >
                  <Star aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {lookup?.kind === 'entries' && lookup.imported.length > 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground" data-selection-imported>
            {t('selectionImportedHits', { names: lookup.imported.join('、') })}
          </p>
        )}
        {lookup && lookup.kind !== 'loading' && openDictionary && (
          // 0116: the whole entry, in every dictionary, on the Dictionary page.
          <Button
            size="xs"
            variant="ghost"
            className="mt-1"
            onClick={() => {
              openDictionary({ text: anchor.text, sourceName: source.name, excerpt })
              onClose()
            }}
            data-selection-full-entry
          >
            <BookOpen aria-hidden="true" />
            {t('selectionFullEntry')}
          </Button>
        )}
        {notice && (
          <p className="px-2 py-1 text-xs" role="status" data-selection-notice>
            {notice}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
